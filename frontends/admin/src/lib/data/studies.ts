import "server-only";
import { cleanNote, excludeDemoVisit, exclusionProblem, isExclusionReason, type AtlasExclusion, type ExclusionInput } from "../atlas-exclusion";
import { atlasSkips, goesToAtlasByMatrix, type AtlasSkip } from "../atlas-matrix";
import { clinicalComplete, correctionReasonProblem, readCorrection } from "../clinical-sheet";
import type { AtlasRegistryLag } from "../atlas-status";
import { clearDemoAtlasRequest, isAtlasRequested, isUuid, CORRECTION_NEEDS_DATE, PENDING_DATE_TAKEN, readRefusalMessage, refusalMessage, otherPatientCodes, requestDemoAtlas, requestDemoLipidomics, takenTokens } from "../atlas-request";
import { mergeAwayProblem, mergeDemoVisits, parseDay, reasonProblem, receptionAfterShipment, setDemoVisitDay, DAY_INVALID, MERGE_TRY_AGAIN } from "../visit-fix";
import { moveDemoPatient } from "../move-patient";
import { editDemoLabel, type LabelEdit } from "../tube-label-edit";
import { isCalendarDate, RECORD_NUMBER_HIDDEN, shownPatientTerm, shownTerm } from "../atlas-file-name";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { labToday } from "../lab-time";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { assignVisits, seedDemoStudies, studyCode, type DemoStudyState, type Patient, type Study, type UnlinkedSample, type Visit, type VisitReport } from "../study";
import { commentProblem, type TubeComment } from "../study-intake";
import { getClient } from "./clients";
import { readPaged } from "./study-intake";
import { demoOverview, demoPatientOverview, demoStudyPool, markDemoAtlas, withUnsplitTubes, type DerivedSample, type PatientOverview, type PoolSample, type StudyOverview } from "../study-view";
import { createAdminClient } from "../supabase/server";
import { demoShippedVisits, readDemoState, readDemoStudies, writeDemoStudies } from "./demo-store";
import { demoFreezerList, readTubeLocations } from "./tube-location";
import { LOCATION_NEEDED, placeDemoTube, readLocation, slotRefusal, type LocationInput } from "../tube-location";

// Follow-up studies (0043) for the order page and the registry. Live mode reads admin.order, admin.study and
// admin.sample through the signed-in user's client (RLS applies) and writes only through admin.create_study,
// admin.set_order_study and admin.assign_order_visits; demo mode keeps this browser's records in the demo store,
// seeded with the synthetic study. Orders are named by their code, as on the order page.
const live = () => !getEnvironment().mock;

// The order's study (or none), the client's live studies it may join, and how many of its samples point at a visit.
// unlinked (0066, risk 13): the order's live samples not linked to a visit while the order is in a study, for the order
// page's "Samples not linked to a visit" list and its "Link again".
export type OrderStudy = { study: Study | null; choices: Study[]; linked: { samples: number; visits: number }; unlinked?: UnlinkedSample[] };

type DbError = { code?: string; message: string; hint?: string | null };
type StudyRow = { id: string; client_id: string; code: string; title: string };
const toStudy = (row: StudyRow): Study => ({ id: row.id, clientId: row.client_id, code: row.code, title: row.title });

async function admin() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}
// A read refused: permission, or a sentence of ours; never the raw message, which can name an internal table (review
// round 2, A31). A write's refusal goes through atlasRefusal (refusalMessage) or, on the order page, writeRefusal.
function refusal(error: DbError): DataError {
  return new DataError(readRefusalMessage(error));
}
function writeRefusal(error: DbError): DataError {
  if (error.code === "42501" || /permission denied|row-level security/i.test(error.message)) return new DataError("You do not have permission to do this for this client.");
  return new DataError(error.message);
}
async function liveOrder(code: string) {
  const db = await admin();
  const { data, error } = await db.from("order").select("id, client_id, study_id").eq("code", code).is("archived_at", null).maybeSingle();
  if (error) throw refusal(error);
  if (!data) throw new DataError(`Order ${code} was not found.`);
  return { db, order: data as { id: string; client_id: string; study_id: string | null } };
}

// ---------------------------------------------------------------- demo

async function demoState(): Promise<DemoStudyState> {
  return (await readDemoStudies()) ?? seedDemoStudies();
}
async function demoOrder(code: string) {
  const order = applyDemoState(demoOrders, await readDemoState()).find(item => item.code === code);
  if (!order) throw new DataError(`Order ${code} was not found.`);
  return order;
}
// The samples this browser registered for the order (the synthetic study's orders keep their seeded links).
async function demoOrderSamples(code: string) {
  return (await readDemoState()).samples.filter(sample => sample.orderCode === code);
}

// ---------------------------------------------------------------- reads and writes

// ASTR7: a sample's terms are shown with lib/atlas-file-name.ts's rule (shownPatientTerm, shownTerm): the term the
// client typed is kept on the sample, but one the database refuses never reaches the browser.
export { RECORD_NUMBER_HIDDEN };

export async function getOrderStudy(code: string): Promise<OrderStudy> {
  if (live()) {
    const { db, order } = await liveOrder(code);
    const [studies, samples] = await Promise.all([
      db.from("study").select("id, client_id, code, title").eq("client_id", order.client_id).is("archived_at", null).order("study_number"),
      db.from("sample").select("visit_id").eq("order_id", order.id).is("archived_at", null).not("visit_id", "is", null),
    ]);
    if (studies.error) throw refusal(studies.error);
    if (samples.error) throw refusal(samples.error);
    const choices = ((studies.data ?? []) as StudyRow[]).map(toStudy);
    let study = choices.find(item => item.id === order.study_id) ?? null;
    if (order.study_id && !study) { // an archived study still names the order's study
      const archived = await db.from("study").select("id, client_id, code, title").eq("id", order.study_id).maybeSingle();
      if (archived.error) throw refusal(archived.error);
      study = archived.data ? toStudy(archived.data as StudyRow) : null;
    }
    const visits = ((samples.data ?? []) as { visit_id: string }[]).map(row => row.visit_id);
    let unlinked: UnlinkedSample[] = [];
    if (order.study_id) {
      // ASTR9: the samples without a visit, and those whose last link the database refused (0066, sample_link_refusal,
      // lab-only) even when they keep the visit they had, with why.
      const [rows, refusals] = await Promise.all([
        readPaged<{ id: string; sample_code: string; patient_term: string | null; time_point_term: string | null; visit_id: string | null }>(() => db.from("sample")
          .select("id, sample_code, patient_term, time_point_term, visit_id").eq("order_id", order.id).is("archived_at", null).order("sample_number")),
        readPaged<{ sample_id: string; reason: string }>(() => db.from("sample_link_refusal")
          .select("sample_id, reason").eq("order_id", order.id).is("cleared_at", null).order("sample_id")),
      ]);
      const why = new Map(refusals.map(row => [row.sample_id, refusalMessage({ code: "22023", message: row.reason })]));
      unlinked = rows.filter(row => !row.visit_id || why.has(row.id)).map(row => ({
        code: row.sample_code, patientTerm: shownPatientTerm(row.patient_term), timePointTerm: shownTerm(row.time_point_term),
        ...(why.has(row.id) ? { reason: why.get(row.id)!, ...(row.visit_id ? { keepsLink: true } : {}) } : {}),
      }));
    }
    return { study, choices, linked: { samples: visits.length, visits: new Set(visits).size }, ...(unlinked.length ? { unlinked } : {}) };
  }
  const [order, state] = await Promise.all([demoOrder(code), demoState()]);
  const studyId = state.orderStudy[code];
  const prefix = `${code}-S`;
  const visits = Object.entries(state.sampleVisit).filter(([sample]) => sample.startsWith(prefix)).map(([, visit]) => visit);
  const unlinked = studyId ? (await demoOrderSamples(code)).filter(sample => !state.sampleVisit[sample.code])
    .map(sample => ({ code: sample.code, patientTerm: shownPatientTerm(sample.patient_term), timePointTerm: shownTerm(sample.time_point_term) })) : [];
  return {
    study: state.studies.find(item => item.id === studyId) ?? null,
    choices: state.studies.filter(item => item.clientId === order.clientId),
    linked: { samples: visits.length, visits: new Set(visits).size }, ...(unlinked.length ? { unlinked } : {}),
  };
}

// Put the order in one of its client's studies, or in a new one with this title (admin.create_study, then set_order_study).
export async function addOrderToStudy(code: string, target: { studyId: string } | { title: string }): Promise<void> {
  const title = "title" in target ? target.title.trim() : null;
  if (title !== null && (!title || title.length > 200)) throw new DataError("Enter the study title (200 characters at most).");
  if (live()) {
    const { db, order } = await liveOrder(code);
    let studyId = "studyId" in target ? target.studyId : "";
    if (title !== null) {
      const created = await db.rpc("create_study", { p_client_id: order.client_id, p_title: title });
      if (created.error) throw writeRefusal(created.error);
      studyId = String(created.data);
    }
    const { error } = await db.rpc("set_order_study", { p_order_id: order.id, p_study_id: studyId });
    if (error) throw writeRefusal(error);
    return;
  }
  const [order, state] = await Promise.all([demoOrder(code), demoState()]);
  let study = "studyId" in target ? state.studies.find(item => item.id === target.studyId && item.clientId === order.clientId) : undefined;
  if ("studyId" in target && !study) throw new DataError(`study not found for the client of ${code}`);
  const studies = [...state.studies];
  if (title !== null) {
    study = { id: crypto.randomUUID(), clientId: order.clientId, code: studyCode(studies.length + 1), title };
    studies.push(study);
  }
  await writeDemoStudies({ ...state, studies, orderStudy: { ...state.orderStudy, [code]: study!.id } });
}

type ReportRow = { linked: number; visits: number; patients_created: number; visits_created: number; without_day: { sample_code: string; time_point_term: string | null }[]; without_patient: string[];
  visits_dated?: number; refused?: { sample_code: string; reason: string }[]; pending_kept?: { sample_code: string; reason: string }[] };

// admin.assign_order_visits for an order in a study; null when the order is in no study (nothing to link).
export async function assignOrderVisits(code: string): Promise<VisitReport | null> {
  if (live()) {
    const { db, order } = await liveOrder(code);
    if (!order.study_id) return null;
    const { data, error } = await db.rpc("assign_order_visits", { p_order_id: order.id });
    if (error) throw writeRefusal(error);
    const row = data as ReportRow;
    let atlasSkipped: AtlasSkip[] = [];
    let atlasFailed = false;
    if (row.linked > 0) {
      // The samples are saved and linked whatever happens here: a failure of the automatic path (its read of the linked
      // samples, its refusal or a thrown error) is reported with the counts, never instead of them (review A13, and
      // round 2: the read before the call).
      try {
        const samples = await db.from("sample").select("id, sample_code, matrix").eq("order_id", order.id).is("archived_at", null).not("visit_id", "is", null);
        if (samples.error) throw samples.error;
        // ASTR18: a sample whose link this call refused keeps its previous visit: it never asks the Atlas for that one.
        const refused = new Set((row.refused ?? []).map(item => item.sample_code));
        const eligible = ((samples.data ?? []) as Pick<SampleRow, "id" | "sample_code" | "matrix">[])
          .filter(sample => goesToAtlasByMatrix(sample.matrix) && !refused.has(sample.sample_code));
        if (eligible.length) {
          const marks = await db.rpc("auto_mark_atlas_samples", { p_sample_ids: eligible.map(sample => sample.id) });
          if (marks.error) atlasFailed = true;
          else {
            // 0051: {marked, skipped: [{sample_id, reason}]}: why a visit was not requested for the Atlas.
            const skipped = (marks.data as { skipped?: { sample_id: string; reason: string }[] } | null)?.skipped ?? [];
            atlasSkipped = atlasSkips(skipped, new Map(eligible.map(sample => [sample.id, sample.sample_code])));
          }
        }
      } catch {
        atlasFailed = true;
      }
    }
    return {
      linked: row.linked, visits: row.visits, patientsCreated: row.patients_created, visitsCreated: row.visits_created,
      withoutDay: row.without_day.map(item => ({ sampleCode: item.sample_code, timePointTerm: item.time_point_term })), withoutPatient: row.without_patient,
      ...(atlasSkipped.length ? { atlasSkipped } : {}), ...(atlasFailed ? { atlasFailed } : {}),
      // 0066: present only when there is something to say (the database adds the keys only then).
      ...(row.visits_dated ? { visitsDated: row.visits_dated } : {}),
      ...(row.refused?.length ? { refused: row.refused.map(item => ({ sampleCode: item.sample_code, reason: refusalMessage({ code: "22023", message: item.reason }) })) } : {}),
      ...(row.pending_kept?.length ? { pendingKept: row.pending_kept.map(item => ({ sampleCode: item.sample_code, reason: refusalMessage({ code: "22023", message: item.reason }) })) } : {}),
    };
  }
  const [order, state] = await Promise.all([demoOrder(code), demoState()]);
  if (!state.orderStudy[code]) return null;
  const samples = await demoOrderSamples(code);
  // ASTR15: each sample's proof for a pending tube, as admin.pending_draw: its own shipment's lab day, else the order's.
  const shipments = (await readDemoState()).shipments.filter(item => item.orderCode === code);
  const dayOf = new Map(shipments.map(item => [item.id, labToday(new Date(item.receivedAt))]));
  const orderDays = [...new Set(dayOf.values())];
  const result = assignVisits(state, order.clientId, samples.map(sample => ({ ...sample,
    receptionDays: sample.shipmentId && dayOf.has(sample.shipmentId) ? [dayOf.get(sample.shipmentId)!] : orderDays })), () => crypto.randomUUID());
  const atlas = new Set(state.atlas ?? []);
  const unmarked = new Set(state.atlasUnmarked ?? []);
  const visits = [...result.state.visits];
  const atlasSkipped: AtlasSkip[] = [];
  // As auto_mark_atlas_samples (0049, 0051): a dated visit (day 0 or more) not removed from the Atlas by hand is
  // requested for the Atlas; a refusal skips the sample and says why, and never stops the others. A visit with a pending
  // or negative day is left alone without a reason, as the database does (it selects only v.day >= 0 and returns false
  // for the others; review S6).
  for (const sample of samples) {
    if (!goesToAtlasByMatrix(sample.matrix) || unmarked.has(sample.code) || atlas.has(sample.code)) continue;
    const index = visits.findIndex(visit => visit.id === result.state.sampleVisit[sample.code]);
    const visit = visits[index];
    if (!visit || visit.day === null || visit.day < 0 || (visit.requestClearedAt && !isAtlasRequested(visit))) continue;
    const patient = result.state.patients.find(item => item.id === visit.patientId);
    try {
      visits[index] = requestDemoAtlas(visit, patient?.code ?? "", { id: () => crypto.randomUUID(), taken: takenTokens(visits.filter(item => item.id !== visit.id)),
        others: patient ? otherPatientCodes(result.state.patients, patient) : [] });
      atlas.add(sample.code);
    } catch (error) {
      if (!(error instanceof DataError)) throw error;
      atlasSkipped.push(...atlasSkips([{ sample_id: sample.code, reason: error.message }], new Map([[sample.code, sample.code]])));
    }
  }
  await writeDemoStudies({ ...result.state, visits, atlas: [...atlas] });
  return atlasSkipped.length ? { ...result.report, atlasSkipped } : result.report;
}

// ---------------------------------------------------------------- study and patient pages (phase 2C, 0047)
// A study's coverage is built from its orders' samples → their visits (tubes) → their patients, plus the tubes received
// with one of its orders and not split yet, and the client's tubes received without an order and not split yet. A patient (the client's) shows every sample of its tubes, in whichever
// study. With the Behaviour Atlas mark (admin.sample_destination, 0044).

type PatientRow = { id: string; client_id: string; code: string; status: Patient["status"]; disease_category: string | null; diagnosis?: string | null; age?: number | null;
  sex?: Patient["sex"]; hospitalized?: boolean | null; care_level?: string | null; died_in_hospital?: boolean | null; days_to_discharge?: number | null };
type VisitRow = {
  id: string; patient_id: string; day: number | null; label: string | null; order_id: string | null; collection_time?: string | null;
  tube_token?: string | null; tube_issue?: string | null; requested_by?: string | null; requested_for?: string[] | null; partner_recipient?: string | null;
  received_on?: string | null; atlas_requested_at?: string | null; requested_for_cleared_at?: string | null;
  lipidomics_requested_by?: string | null; lipidomics_requested_at?: string | null;
};
// 0054: a tube's comment, in the lab-only admin.visit_comment (never a column of admin.visit, which clients read).
type CommentRow = { visit_id: string; comment: string | null; comment_by: string | null; comment_at: string | null };
// 0055: a tube's exclusions from the Atlas, in the lab-only admin.visit_atlas_exclusion (same rule as the comment).
type ExclusionRow = { visit_id: string; seq: number; excluded: boolean; reason: string | null; note: string; created_by: string | null; created_at: string; note_for_atlas?: boolean | null };
const EXCLUSION_COLUMNS = "visit_id, seq, excluded, reason, note, created_by, created_at, note_for_atlas";
type SampleRow = { id: string; sample_code: string; order_id: string; matrix: string | null; visit_id: string | null; patient_term: string | null; time_point_term: string | null };
type Db = Awaited<ReturnType<typeof admin>>;
const SAMPLE_COLUMNS = "id, sample_code, order_id, matrix, visit_id, patient_term, time_point_term";
const PATIENT_COLUMNS = "id, client_id, code, status, disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge";
// 0051: the visit's requests and its Atlas token.
const VISIT_COLUMNS = "id, patient_id, day, label, order_id, collection_time, tube_token, tube_issue, requested_by, requested_for, partner_recipient, received_on, atlas_requested_at, requested_for_cleared_at";
// The patient page also reads who asked for Lipidomics and when (0055).
const PATIENT_VISIT_COLUMNS = `${VISIT_COLUMNS}, lipidomics_requested_by, lipidomics_requested_at`;
const none = { data: [], error: null };

const toPatient = (row: PatientRow): Patient => ({
  id: row.id, clientId: row.client_id, code: row.code, status: row.status, diseaseCategory: row.disease_category, diagnosis: row.diagnosis ?? null, age: row.age ?? null,
  sex: row.sex ?? null, hospitalized: row.hospitalized ?? null, careLevel: row.care_level ?? null, diedInHospital: row.died_in_hospital ?? null, daysToDischarge: row.days_to_discharge ?? null,
});
const toVisit = (row: VisitRow, orders: Map<string, OrderRef>): Visit => ({
  id: row.id, patientId: row.patient_id, day: row.day, label: row.label, orderCode: row.order_id ? orders.get(row.order_id)?.code ?? null : null, collectionTime: row.collection_time ?? null,
  tubeToken: row.tube_token, tubeIssue: row.tube_issue, requestedBy: row.requested_by, requestedFor: row.requested_for ?? undefined, partnerRecipient: row.partner_recipient,
  receivedOn: row.received_on, atlasRequestedAt: row.atlas_requested_at, requestClearedAt: row.requested_for_cleared_at,
  lipidomicsRequestedBy: row.lipidomics_requested_by, lipidomicsRequestedAt: row.lipidomics_requested_at,
});
const toExclusion = (row: ExclusionRow): AtlasExclusion => ({
  seq: row.seq, excluded: row.excluded, reason: isExclusionReason(row.reason) ? row.reason : null, note: row.note, by: row.created_by, at: row.created_at,
  // 0076 (ASTR1): whether the Atlas gets this mark's note; left out when the row does not say.
  ...(typeof row.note_for_atlas === "boolean" ? { noteForAtlas: row.note_for_atlas } : {}),
});

// The demo's samples the study pages can show: the synthetic studies', then this browser's registered ones.
async function demoPool(): Promise<PoolSample[]> {
  const seeded = demoStudyPool();
  const registered = (await readDemoState()).samples
    .map(item => ({ code: item.code, orderCode: item.orderCode, matrix: item.matrix, patient_term: item.patient_term, time_point_term: item.time_point_term }));
  const codes = new Set(registered.map(item => item.code));
  return [...seeded.filter(item => !codes.has(item.code)), ...registered];
}

type OrderRef = { code: string; study_id: string | null };
// The orders (code, study) these ids name that are not known yet.
async function loadOrders(db: Db, ids: string[], orders: Map<string, OrderRef>) {
  const missing = [...new Set(ids.filter(id => !orders.has(id)))];
  if (!missing.length) return;
  const extra = await db.from("order").select("id, code, study_id").in("id", missing);
  if (extra.error) throw refusal(extra.error);
  for (const row of (extra.data ?? []) as ({ id: string } & OrderRef)[]) orders.set(row.id, row);
}
// The samples marked for the Behaviour Atlas, among these.
async function atlasMarks(db: Db, rows: SampleRow[]): Promise<Set<string>> {
  const marks = rows.length
    ? await db.from("sample_destination").select("sample_id").in("sample_id", rows.map(row => row.id)).eq("destination", "behaviour_atlas").is("unmarked_at", null)
    : none;
  if (marks.error) throw refusal(marks.error);
  return new Set(((marks.data ?? []) as { sample_id: string }[]).map(row => row.sample_id));
}
const toSample = (row: SampleRow, orders: Map<string, OrderRef>, marked: Set<string>, visitIds: Set<string>): DerivedSample => ({
  code: row.sample_code, orderCode: orders.get(row.order_id)?.code ?? "", matrix: row.matrix, visitId: row.visit_id && visitIds.has(row.visit_id) ? row.visit_id : null,
  patientTerm: shownPatientTerm(row.patient_term), timePointTerm: shownTerm(row.time_point_term), atlas: marked.has(row.id), studyId: orders.get(row.order_id)?.study_id ?? null,
});

// Índice de estudios (A1-08, auditoría del 2026-12-04): los estudios no archivados, por código. En vivo se leen con el
// token del usuario (RLS deja solo los clientes que puede leer), página a página; en demo, los del almacén demo.
export async function listStudies(): Promise<Study[]> {
  if (!live()) return [...(await demoState()).studies].sort((a, b) => a.code.localeCompare(b.code));
  const db = await admin();
  const rows = await readPaged<StudyRow>(() => db.from("study").select("id, client_id, code, title").is("archived_at", null).order("code"));
  return rows.map(toStudy);
}

export async function getStudyOverview(code: string): Promise<StudyOverview | null> {
  if (!live()) return demoOverview(await demoState(), code, await demoPool());
  const db = await admin();
  const found = await db.from("study").select("id, client_id, code, title").eq("code", code.toUpperCase()).maybeSingle();
  if (found.error) throw refusal(found.error);
  if (!found.data) return null;
  const study = toStudy(found.data as StudyRow);
  const orderRows = await db.from("order").select("id, code, study_id").eq("study_id", study.id);
  if (orderRows.error) throw refusal(orderRows.error);
  const orders = new Map(((orderRows.data ?? []) as ({ id: string } & OrderRef)[]).map(row => [row.id, row as OrderRef]));
  const ids = [...orders.keys()];
  const [sampleRows, tubeRows] = await Promise.all([
    ids.length ? db.from("sample").select(SAMPLE_COLUMNS).in("order_id", ids).is("archived_at", null) : none,
    ids.length ? db.from("visit").select(VISIT_COLUMNS).in("order_id", ids).is("archived_at", null) : none,
  ]);
  if (sampleRows.error) throw refusal(sampleRows.error);
  if (tubeRows.error) throw refusal(tubeRows.error);
  const rows = (sampleRows.data ?? []) as SampleRow[];
  const visitById = new Map(((tubeRows.data ?? []) as VisitRow[]).map(row => [row.id, row]));
  const wanted = [...new Set(rows.map(row => row.visit_id).filter((id): id is string => Boolean(id) && !visitById.has(id!)))];
  if (wanted.length) {
    const more = await db.from("visit").select(VISIT_COLUMNS).in("id", wanted).is("archived_at", null);
    if (more.error) throw refusal(more.error);
    for (const row of (more.data ?? []) as VisitRow[]) visitById.set(row.id, row);
  }
  const patientIds = [...new Set([...visitById.values()].map(row => row.patient_id))];
  const patientRows = patientIds.length ? await db.from("patient").select(PATIENT_COLUMNS).in("id", patientIds).is("archived_at", null).order("code") : none;
  if (patientRows.error) throw refusal(patientRows.error);
  const patients = ((patientRows.data ?? []) as PatientRow[]).map(toPatient);
  await loadOrders(db, rows.map(row => row.order_id), orders);
  const marked = await atlasMarks(db, rows);
  const visits = [...visitById.values()].map(row => toVisit(row, orders));
  const visitIds = new Set(visits.map(item => item.id));
  // 0058: each patient's client pseudonym, the one every published workbook of the client uses (admin.client_pseudonym,
  // lab staff only); the client's term keys (order samples without a visit) are no patient of the matrix.
  const named = await readPaged<{ patient_id: string | null; pseudonym: string }>(() => db.from("client_pseudonym").select("patient_id, pseudonym").eq("client_id", study.clientId).order("number"));
  const pseudonyms = Object.fromEntries(named.flatMap(row => row.patient_id ? [[row.patient_id, row.pseudonym]] : []));
  const overview = { study, patients, visits, samples: rows.map(row => toSample(row, orders, marked, visitIds)), pseudonyms };
  // The client's tubes received without an order and not split yet (no sample in any order points at them).
  const clientRows = await db.from("patient").select(PATIENT_COLUMNS).eq("client_id", study.clientId).is("archived_at", null);
  if (clientRows.error) throw refusal(clientRows.error);
  const clientPatients = ((clientRows.data ?? []) as PatientRow[]).map(toPatient);
  const looseRows = clientPatients.length
    ? await db.from("visit").select(VISIT_COLUMNS).in("patient_id", clientPatients.map(item => item.id)).is("order_id", null).is("archived_at", null) : none;
  if (looseRows.error) throw refusal(looseRows.error);
  const loose = (looseRows.data ?? []) as VisitRow[];
  const splitRows = loose.length ? await db.from("sample").select("visit_id").in("visit_id", loose.map(item => item.id)).is("archived_at", null) : none;
  if (splitRows.error) throw refusal(splitRows.error);
  const split = new Set(((splitRows.data ?? []) as { visit_id: string }[]).map(row => row.visit_id));
  return withUnsplitTubes(overview, clientPatients, loose.filter(item => !split.has(item.id)).map(item => toVisit(item, orders)));
}

// One patient of a client (by pseudonym, ignoring case): its tubes and every sample derived from them, with the studies
// of those samples' orders. Null when the client has no such live patient.
// The Admin's current Atlas registry revision and the first revision after the one the Atlas read (0076, review ASTR7:
// admin.atlas_registry_lag, lab staff only), for the patient page's warning when the Atlas is behind. p_read: the
// revision the Atlas's status file says it read (null when it does not say). Null in demo mode or when it cannot be
// read: the page then shows no such warning (never a refusal: the rest of the page does not depend on it).
const revisionOf = (value: unknown): number | null => {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null;
};
export async function getAtlasRegistryLag(read: number | null): Promise<AtlasRegistryLag | null> {
  if (!live()) return null;
  try {
    const { data, error } = await (await admin()).rpc("atlas_registry_lag", { p_read: read });
    if (error || !data || typeof data !== "object") return null;
    const answer = data as { revision?: unknown; first_pending?: unknown };
    const revision = revisionOf(answer.revision);
    return revision === null ? null : { revision, firstPending: revisionOf(answer.first_pending) };
  } catch {
    return null;
  }
}

export async function getPatientOverview(client: { id: string; name: string }, pseudonym: string): Promise<PatientOverview | null> {
  if (!live()) return demoPatientOverview(await demoState(), client, pseudonym, await demoPool());
  const db = await admin();
  // A3-11 (revisión u20): el código pedido dentro del cliente, no la primera página de su lista (el tope de filas de
  // PostgREST dejaba fuera a los pacientes siguientes). Primero el código exacto; si no, el mismo en otras mayúsculas,
  // página a página.
  const wanted = pseudonym.trim();
  const exact = await db.from("patient").select(PATIENT_COLUMNS).eq("client_id", client.id).eq("code", wanted).is("archived_at", null).limit(1);
  if (exact.error) throw refusal(exact.error);
  const row = ((exact.data ?? []) as PatientRow[])[0]
    ?? (await readPaged<PatientRow>(() => db.from("patient").select(PATIENT_COLUMNS).eq("client_id", client.id).is("archived_at", null).order("id")))
      .find(item => item.code.toLowerCase() === wanted.toLowerCase());
  if (!row) return null;
  const visitRows = await db.from("visit").select(PATIENT_VISIT_COLUMNS).eq("patient_id", row.id).is("archived_at", null);
  if (visitRows.error) throw refusal(visitRows.error);
  const tubes = (visitRows.data ?? []) as VisitRow[];
  // Each tube's comment (0054): this page is lab staff's only, and so is admin.visit_comment.
  const commentRows = tubes.length ? await db.from("visit_comment").select("visit_id, comment, comment_by, comment_at").in("visit_id", tubes.map(item => item.id)) : none;
  if (commentRows.error) throw refusal(commentRows.error);
  const comments = new Map(((commentRows.data ?? []) as CommentRow[]).map(item => [item.visit_id, item]));
  // Each tube's conditions (0065, lab-only), shown and edited on the tube (0095).
  const conditionRows = tubes.length ? await db.from("visit_condition").select("visit_id, conditions").in("visit_id", tubes.map(item => item.id)) : none;
  if (conditionRows.error) throw refusal(conditionRows.error);
  const conditions = new Map(((conditionRows.data ?? []) as { visit_id: string; conditions: string[] }[]).map(item => [item.visit_id, item.conditions]));
  const sampleRows = tubes.length ? await db.from("sample").select(SAMPLE_COLUMNS).in("visit_id", tubes.map(item => item.id)).is("archived_at", null) : none;
  if (sampleRows.error) throw refusal(sampleRows.error);
  const rows = (sampleRows.data ?? []) as SampleRow[];
  const orders = new Map<string, OrderRef>();
  await loadOrders(db, [...rows.map(item => item.order_id), ...tubes.flatMap(item => item.order_id ? [item.order_id] : [])], orders);
  const marked = await atlasMarks(db, rows);
  const studyIds = [...new Set([...orders.values()].map(item => item.study_id).filter((id): id is string => Boolean(id)))];
  const studyRows = studyIds.length ? await db.from("study").select("id, client_id, code, title").in("id", studyIds).order("study_number") : none;
  if (studyRows.error) throw refusal(studyRows.error);
  // 0055: each tube's exclusions from the Atlas in seq order (the highest is the current state); lab-only, as the
  // comment. Page by page in a stable order (visit, seq: unique), so PostgREST's row cap never hides the latest mark.
  const exclusionRows = tubes.length ? await readPaged<ExclusionRow>(() => db.from("visit_atlas_exclusion").select(EXCLUSION_COLUMNS)
    .in("visit_id", tubes.map(item => item.id)).order("visit_id").order("seq")) : [];
  const exclusions = new Map<string, AtlasExclusion[]>();
  for (const row of exclusionRows) exclusions.set(row.visit_id, [...exclusions.get(row.visit_id) ?? [], toExclusion(row)]);
  // 0082 (risk 15): where each tube is (lab-only, as the comment); unreadable: the page shows no place.
  const places = await readTubeLocations(db, tubes.map(item => item.id));
  const visits = tubes.map((item): Visit => {
    const note = comments.get(item.id);
    return {
      ...toVisit(item, orders),
      ...(note ? { comment: note.comment, commentBy: note.comment_by, commentAt: note.comment_at } : {}),
      ...(conditions.has(item.id) ? { conditions: conditions.get(item.id) } : {}),
      ...(exclusions.has(item.id) ? { atlasExclusions: exclusions.get(item.id) } : {}),
      // 0084 (ASTR21): a failed read is not "no place": the page shows it and offers no change until a read succeeds.
      ...(places ? { location: places.get(item.id) ?? null } : { locationUnread: true }),
    };
  });
  const visitIds = new Set(visits.map(item => item.id));
  return {
    clientId: client.id, clientName: client.name, patient: toPatient(row), visits,
    samples: rows.map(item => toSample(item, orders, marked, visitIds)), studies: ((studyRows.data ?? []) as StudyRow[]).map(toStudy),
  };
}

// Print label (2026-12-04): what one tube's label shows, only for a tube the patient page shows: a live visit of a live
// patient of a client in `clients` (the session's). Null for an unknown or archived visit, an archived patient's visit
// or another client's. clientCode: the client's code as Clients shows it (CL-001), never its name.
// Review of the label: ONE projected read by visit id (the visit, its patient's code and its client's short code, live
// rows only), then the session check, so PostgREST's row cap can never hide the tube (no roster of the client is read)
// and every answer, found or not, costs the same read.
// conditions: the tube's conditions (0065), printed in the label's code; none: an empty list.
export type TubeLabel = { patient: string; day: number | null; receivedOn: string | null; clientCode: string | null; conditions: string[] };
type TubeLabelRow = { client_id: string; day: number | null; received_on: string | null; patient: { code: string } | null; client: { code: string | null } | null };
export async function getTubeLabel(clients: readonly { id: string; name: string }[], visitId: string): Promise<TubeLabel | null> {
  const inSession = (clientId: string) => clients.some(item => item.id === clientId);
  if (!live()) {
    const state = await demoState();
    const visit = state.visits.find(item => item.id === visitId);
    const patient = visit ? state.patients.find(item => item.id === visit.patientId) : undefined;
    if (!visit || !patient || !inSession(patient.clientId)) return null;
    return { patient: patient.code, day: visit.day, receivedOn: visit.receivedOn ?? null, clientCode: (await getClient(patient.clientId))?.code ?? null, conditions: visit.conditions ?? [] };
  }
  if (!isUuid(visitId)) return null;
  // The tube's conditions (0065, lab-only; this page is for lab staff) are read by the same visit id beside it, found
  // or not, so every answer still costs the same reads.
  const db = await admin();
  const [found, conditioned] = await Promise.all([
    db.from("visit").select("client_id, day, received_on, patient!inner(code, archived_at), client(code)")
      .eq("id", visitId).is("archived_at", null).is("patient.archived_at", null).maybeSingle(),
    db.from("visit_condition").select("conditions").eq("visit_id", visitId).maybeSingle(),
  ]);
  if (found.error) throw refusal(found.error);
  const row = found.data as TubeLabelRow | null;
  if (!row?.patient || !inSession(row.client_id)) return null;
  if (conditioned.error) throw refusal(conditioned.error);
  const conditions = (conditioned.data as { conditions?: unknown } | null)?.conditions;
  return { patient: row.patient.code, day: row.day, receivedOn: row.received_on ?? null, clientCode: row.client?.code ?? null,
    conditions: Array.isArray(conditions) ? conditions.filter((item): item is string => typeof item === "string") : [] };
}

// Mark a sample as going to the Behaviour Atlas, or unmark it (admin.set_sample_destination; lab writers). The
// database refuses a sample whose visit gives no valid Atlas code, as the demo does here. Only a sample of a visit of
// THAT patient of THAT client (review round 2, A20): the database function takes only the sample id, so the sample and
// its visit are read first, through RLS, and refused when they are another's.
export const NOT_THIS_PATIENTS_SAMPLE = "That sample is not a sample of this patient.";
export async function setAtlasMark(clientId: string, patientCode: string, sampleCode: string, on: boolean): Promise<void> {
  if (live()) {
    const db = await admin();
    const found = await db.from("sample").select("id, visit_id").eq("sample_code", sampleCode).eq("client_id", clientId).maybeSingle();
    if (found.error) throw refusal(found.error);
    const sample = found.data as { id: string; visit_id: string | null } | null;
    if (!sample?.visit_id) throw new DataError(NOT_THIS_PATIENTS_SAMPLE);
    await liveVisitOf(clientId, patientCode, sample.visit_id, NOT_THIS_PATIENTS_SAMPLE);
    const { error } = await db.rpc("set_sample_destination", { p_sample_id: sample.id, p_destination: "behaviour_atlas", p_on: on });
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const visit = state.visits.find(item => item.id === state.sampleVisit[sampleCode]);
  const owner = visit && state.patients.find(item => item.id === visit.patientId && item.clientId === clientId);
  if (!owner || owner.code.toLowerCase() !== patientCode.trim().toLowerCase()) throw new DataError(NOT_THIS_PATIENTS_SAMPLE);
  const result = markDemoAtlas(state, sampleCode, on);
  if ("error" in result) throw new DataError(result.error);
  await writeDemoStudies(result.state);
}

// The patient page's actions on a visit (0051): request it for the Atlas or remove the request
// (admin.set_visit_atlas_request; removing keeps the token), and correct its reception date
// (admin.set_visit_received_on; a visit with a token keeps one). Lab writers; the database checks the role again.
// Both write only a visit of THAT patient of THAT client, in live mode as in the demo (review A1, S5): the database
// functions take only the visit id, so the visit is read first, through RLS, and refused when it is another's.
export const NOT_THIS_PATIENT = "That visit is not a visit of this patient.";
const INVALID_VISIT = "That visit is not valid.";

async function liveVisitOf(clientId: string, patientCode: string, visitId: string, notThis = NOT_THIS_PATIENT): Promise<Db> {
  if (!isUuid(visitId)) throw new DataError(notThis === NOT_THIS_PATIENT ? INVALID_VISIT : notThis);
  const db = await admin();
  const visit = await db.from("visit").select("id, patient_id, client_id").eq("id", visitId).eq("client_id", clientId).is("archived_at", null).maybeSingle();
  if (visit.error) throw refusal(visit.error);
  const patientId = (visit.data as { patient_id: string } | null)?.patient_id;
  if (!patientId) throw new DataError(notThis);
  const patient = await db.from("patient").select("code").eq("id", patientId).eq("client_id", clientId).is("archived_at", null).maybeSingle();
  if (patient.error) throw refusal(patient.error);
  const code = (patient.data as { code: string } | null)?.code;
  if (!code || code.toLowerCase() !== patientCode.trim().toLowerCase()) throw new DataError(notThis);
  return db;
}
const atlasRefusal = (error: DbError) => new DataError(refusalMessage(error));

export async function setVisitAtlasRequest(clientId: string, patientCode: string, visitId: string, on: boolean): Promise<void> {
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("set_visit_atlas_request", { p_visit_id: visitId, p_on: on });
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const { visit, patient } = demoVisit(state, clientId, patientCode, visitId);
  const next = on ? requestDemoAtlas(visit, patient.code, { id: () => crypto.randomUUID(), taken: takenTokens(state.visits.filter(item => item.id !== visitId)),
    others: otherPatientCodes(state.patients, patient) }) : clearDemoAtlasRequest(visit);
  await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? next : item) });
}

// A correction always carries a date: without one it is refused, never turned into an erasure (review round 2, A33: an
// erased date on a pending visit lets the next reception of that date create another visit).
export async function setVisitReceivedOn(clientId: string, patientCode: string, visitId: string, receivedOn: string | null): Promise<void> {
  if (receivedOn === null || !receivedOn.trim()) throw new DataError(CORRECTION_NEEDS_DATE);
  if (!isCalendarDate(receivedOn)) throw new DataError("Enter the reception date as a calendar date.");
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("set_visit_received_on", { p_visit_id: visitId, p_received_on: receivedOn });
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const { visit } = demoVisit(state, clientId, patientCode, visitId);
  // 0084 (ASTR9), as the trigger on visit.received_on: never after the date the tube left.
  const sentOn = (await demoShippedVisits()).get(visitId);
  if (sentOn && receivedOn > sentOn) throw new DataError(receptionAfterShipment(sentOn));
  // visit_pending_reception (0051): one pending-day visit per patient and reception date (review A16).
  if (visit.day === null
    && state.visits.some(other => other.id !== visit.id && other.patientId === visit.patientId && other.day === null && other.receivedOn === receivedOn)) {
    throw new DataError(PENDING_DATE_TAKEN);
  }
  await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? { ...visit, receivedOn } : item) });
}

// The tube's comment (0054, admin.set_visit_comment; the roles that receive tubes): trimmed, empty clears it, 280
// characters at most, never a record-number-like text. Only a visit of THAT patient of THAT client, as above. author:
// the signed-in user, for the demo (the database takes auth.uid()). Answers what was stored.
export async function setTubeComment(clientId: string, patientCode: string, visitId: string, text: string, author: string): Promise<TubeComment> {
  const problem = commentProblem(text);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { data, error } = await db.rpc("set_visit_comment", { p_visit_id: visitId, p_comment: text });
    if (error) throw atlasRefusal(error);
    const saved = (data ?? {}) as { comment?: string | null; comment_by?: string | null; comment_at?: string | null };
    return { comment: saved.comment ?? null, commentBy: saved.comment_by ?? null, commentAt: saved.comment_at ?? null };
  }
  const state = await demoState();
  const { visit } = demoVisit(state, clientId, patientCode, visitId);
  const comment = text.trim() || null;
  const saved: TubeComment = { comment, commentBy: comment ? author : null, commentAt: comment ? new Date().toISOString() : null };
  await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? { ...visit, ...saved } : item) });
  return saved;
}

// Exclude a tube from the Atlas or include it again (0055, admin.set_visit_atlas_exclusion; the roles that receive
// tubes): a reason from the list when excluding, a note of 10 to 280 characters, never a record-number-like text. A mark
// (since 0075 the Atlas reads it as a warning; the token stays). Only a visit of THAT patient of THAT client, as above.
// author: the signed-in user, for the demo (the database takes auth.uid()). Answers the row written.
export async function setAtlasExclusion(clientId: string, patientCode: string, visitId: string, input: ExclusionInput, author: string): Promise<AtlasExclusion> {
  const problem = exclusionProblem(input);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    // 0077 (round 2, ASTR1): the five-argument call, whose note reaches the Atlas only when the person chose it.
    const { data, error } = await db.rpc("set_visit_atlas_exclusion", { p_visit_id: visitId, p_excluded: input.excluded, p_reason: input.reason, p_note: input.note,
      p_note_for_atlas: input.excluded && input.noteForAtlas === true });
    if (error) throw atlasRefusal(error);
    const saved = (data ?? {}) as Partial<ExclusionRow>;
    return toExclusion({ visit_id: visitId, seq: saved.seq ?? 0, excluded: saved.excluded === true, reason: saved.reason ?? null, note: saved.note ?? cleanNote(input.note),
      created_by: saved.created_by ?? null, created_at: saved.created_at ?? new Date().toISOString(),
      note_for_atlas: typeof saved.note_for_atlas === "boolean" ? saved.note_for_atlas : input.excluded && input.noteForAtlas === true });
  }
  const state = await demoState();
  const { visit } = demoVisit(state, clientId, patientCode, visitId);
  const { visit: next, saved } = excludeDemoVisit(visit, input, author);
  await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? next : item) });
  return saved;
}

// A tube's stored Atlas marks in seq order, read again (0055): what the panel shows when the store answers "already
// excluded" or "not excluded" (someone else wrote first). Page by page, as the patient page. Only a visit of THAT
// patient of THAT client.
export async function getAtlasExclusionHistory(clientId: string, patientCode: string, visitId: string): Promise<AtlasExclusion[]> {
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const rows = await readPaged<ExclusionRow>(() => db.from("visit_atlas_exclusion").select(EXCLUSION_COLUMNS).eq("visit_id", visitId).order("seq"));
    return rows.map(toExclusion);
  }
  const { visit } = demoVisit(await demoState(), clientId, patientCode, visitId);
  return [...visit.atlasExclusions ?? []].sort((a, b) => a.seq - b.seq);
}

// Request a tube for Lipidomics (0055, admin.request_visit_lipidomics; the roles that receive tubes): who and when are
// stamped once; asking again changes nothing. It only records the request. Only a visit of THAT patient of THAT client.
export async function requestLipidomics(clientId: string, patientCode: string, visitId: string, author: string): Promise<void> {
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("request_visit_lipidomics", { p_visit_id: visitId });
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const { visit } = demoVisit(state, clientId, patientCode, visitId);
  const next = requestDemoLipidomics(visit, author);
  if (next !== visit) await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? next : item) });
}

// "Set day" (0066, admin.set_visit_day; lab writers): a tube whose day is pending gets its study day by hand, with a
// reason (audited). The token, the requests and the reception date stay. Refused for a day the patient already has (the
// answer points to "Merge into..."), a donor's tube, and a day outside 0-999 on a tube with an Atlas token. Only a visit
// of THAT patient of THAT client, as above.
export async function setVisitDay(clientId: string, patientCode: string, visitId: string, dayText: string, reason: string): Promise<void> {
  const day = parseDay(dayText);
  if (day === null) throw new DataError(DAY_INVALID);
  const problem = reasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("set_visit_day", { p_visit: visitId, p_day: day, p_reason: reason });
    if (error) throw fixRefusal(error);
    return;
  }
  const state = await demoState();
  const { patient } = demoVisit(state, clientId, patientCode, visitId);
  await writeDemoStudies({ ...state, visits: setDemoVisitDay(state.visits, patient.code, visitId, day) });
}

// "Edit label" (0095, admin.edit_tube_label): what changed on the tube's label, saved together with a reason: its day,
// reception date and conditions (lab writers) and its patient's name (the whole patient; lab Owner or Admin). Only a
// visit of THAT patient of THAT client, as above. Answers the patient's name as stored, for the page to open.
export async function editTubeLabel(clientId: string, patientCode: string, visitId: string, edit: LabelEdit, reason: string): Promise<string> {
  const problem = reasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { data, error } = await db.rpc("edit_tube_label", { p_visit: visitId, p_code: edit.code ?? null, p_day: edit.day ?? null,
      p_received_on: edit.receivedOn ?? null, p_conditions: edit.conditions ?? null, p_reason: reason });
    if (error) throw atlasRefusal(error);
    return (data as { code?: string } | null)?.code ?? edit.code ?? patientCode;
  }
  const state = await demoState();
  const { visit, patient } = demoVisit(state, clientId, patientCode, visitId);
  const sentOn = (await demoShippedVisits()).get(visitId);
  if (sentOn && edit.receivedOn && edit.receivedOn > sentOn) throw new DataError(receptionAfterShipment(sentOn));
  const next = editDemoLabel(state.patients, state.visits, visit.id, edit);
  await writeDemoStudies({ ...state, ...next });
  return edit.code ?? patient.code;
}

// "Move to another client" (0096, admin.move_patient_to_client; lab Owner or Admin): THAT patient of THAT client, with
// every tube, to another client, with a reason. The database says why it refuses (samples, a name already there...).
export async function movePatient(clientId: string, patientCode: string, to: string, reason: string): Promise<void> {
  const problem = reasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await admin();
    const found = await db.from("patient").select("id").eq("client_id", clientId).eq("code", patientCode.trim()).is("archived_at", null).maybeSingle();
    if (found.error) throw refusal(found.error);
    const id = (found.data as { id: string } | null)?.id;
    if (!id) throw new DataError("This patient was not found for this client.");
    const { error } = await db.rpc("move_patient_to_client", { p_patient: id, p_client: to, p_reason: reason });
    if (error) throw atlasRefusal(error);
    return;
  }
  await writeDemoStudies(moveDemoPatient(await demoState(), clientId, patientCode, to));
}

// "Merge into..." (0066, admin.merge_visits; lab writers): the duplicate tube (dropId) is merged into the one that stays
// (keepId), both tubes of THAT patient of THAT client: its samples, comment, conditions and requests move, and it is
// archived (its Atlas token, if any, is then withdrawn for the Atlas). The database says why it refuses.
export async function mergeVisits(clientId: string, patientCode: string, dropId: string, keepId: string, reason: string): Promise<void> {
  const problem = reasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    await liveVisitOf(clientId, patientCode, keepId);
    const db = await liveVisitOf(clientId, patientCode, dropId);
    const { error } = await db.rpc("merge_visits", { p_keep: keepId, p_drop: dropId, p_reason: reason });
    // ASTR19: a link in progress on these tubes (0067 aborts with 40001): our sentence, with its retry hint.
    if (error?.code === "40001") throw new DataError(MERGE_TRY_AGAIN);
    if (error) throw fixRefusal(error);
    return;
  }
  const state = await demoState();
  const { patient } = demoVisit(state, clientId, patientCode, keepId);
  const { visit: drop } = demoVisit(state, clientId, patientCode, dropId);
  // 0084 (ASTR6): as admin.merge_visits, the tube merged away has no place and left in no shipment.
  const away = mergeAwayProblem(drop, (await demoShippedVisits()).get(dropId) ?? null);
  if (away) throw new DataError(away);
  const visits = mergeDemoVisits(state.visits, keepId, dropId, patient.code);
  const sampleVisit = Object.fromEntries(Object.entries(state.sampleVisit).map(([sample, visit]) => [sample, visit === dropId ? keepId : visit]));
  await writeDemoStudies({ ...state, visits, sampleVisit });
}
// "Correct" on the patient page (0069, admin.correct_patient_clinical; lab Owner and Admin): one stored clinical field
// of THAT patient of THAT client takes the value typed (read as the workbook parser reads a cell; empty clears it), with
// a reason the audit log keeps beside the old and the new value. The patient's status is recomputed (a cleared required
// field sends it back to pending). The database checks the role, the field, the value and the reason again.
export const CLINICAL_DEMO_KEYS = {
  disease_category: "diseaseCategory", diagnosis: "diagnosis", age: "age", sex: "sex", hospitalized: "hospitalized",
  care_level: "careLevel", died_in_hospital: "diedInHospital", days_to_discharge: "daysToDischarge",
} as const;
export async function correctPatientClinical(clientId: string, patientCode: string, field: string, value: string, reason: string): Promise<void> {
  const read = readCorrection(field, value);
  if (!read.ok) throw new DataError(read.error);
  const problem = correctionReasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await admin();
    // The page sends the patient's stored code (its spelling, as the timeline shows it).
    const found = await db.from("patient").select("id").eq("client_id", clientId).eq("code", patientCode.trim()).is("archived_at", null).maybeSingle();
    if (found.error) throw refusal(found.error);
    const id = (found.data as { id: string } | null)?.id;
    if (!id) throw new DataError("This patient was not found for this client.");
    const { error } = await db.rpc("correct_patient_clinical", { p_patient: id, p_field: field, p_value: value, p_reason: reason });
    if (error?.code === "42501") throw new DataError("Only a lab Owner or Admin can correct clinical data.");
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const patient = state.patients.find(item => item.clientId === clientId && item.code.toLowerCase() === patientCode.trim().toLowerCase());
  if (!patient) throw new DataError("This patient was not found for this client.");
  const key = CLINICAL_DEMO_KEYS[field as keyof typeof CLINICAL_DEMO_KEYS];
  const next = { ...patient, [key]: read.value } as Patient;
  const complete = clinicalComplete({
    disease_category: next.diseaseCategory ?? null, diagnosis: next.diagnosis ?? null, age: next.age ?? null, sex: next.sex ?? null,
    hospitalized: next.hospitalized ?? null, care_level: next.careLevel ?? null, died_in_hospital: next.diedInHospital ?? null, days_to_discharge: next.daysToDischarge ?? null,
  });
  next.status = complete ? "complete" : "pending_clinical";
  await writeDemoStudies({ ...state, patients: state.patients.map(item => item === patient ? next : item) });
}

// Where the tube is (0082, admin.set_visit_location; the roles that receive tubes): a freezer of the list, a box and a
// position, set or changed (the old place is kept in the history). Only a visit of THAT patient of THAT client, as above.
export async function setVisitLocation(clientId: string, patientCode: string, visitId: string, input: Partial<LocationInput>): Promise<void> {
  const read = readLocation(input);
  if (!read.ok) throw new DataError(read.error);
  if (!read.location) throw new DataError(LOCATION_NEEDED);
  const place = read.location;
  if (live()) {
    if (!isUuid(place.freezerId)) throw new DataError("Choose a freezer from the list.");
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("set_visit_location", { p_visit_id: visitId, p_freezer_id: place.freezerId, p_box: place.box, p_position: place.position });
    if (error) throw new DataError(slotRefusal(error) ?? refusalMessage(error));
    return;
  }
  const state = await demoState();
  demoVisit(state, clientId, patientCode, visitId);
  await writeDemoStudies({ ...state, visits: placeDemoTube(state.visits, visitId, place, await demoFreezerList(), (await demoShippedVisits()).get(visitId) ?? null) });
}

// The tube leaves its box (admin.clear_visit_location), with a reason as a tube's fix (10 to 280 characters, no record
// number). Only a visit of THAT patient of THAT client.
export async function clearVisitLocation(clientId: string, patientCode: string, visitId: string, reason: string): Promise<void> {
  const problem = reasonProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const db = await liveVisitOf(clientId, patientCode, visitId);
    const { error } = await db.rpc("clear_visit_location", { p_visit_id: visitId, p_reason: reason });
    if (error) throw atlasRefusal(error);
    return;
  }
  const state = await demoState();
  const { visit } = demoVisit(state, clientId, patientCode, visitId);
  if (!visit.location) throw new DataError("This tube is not in a box.");
  await writeDemoStudies({ ...state, visits: state.visits.map(item => item.id === visitId ? { ...visit, location: null } : item) });
}

// A day taken by another tube is said with its pointer to the merge (0066 raises it as a unique violation with a hint).
const fixRefusal = (error: DbError) => error.code === "23505" && error.hint === "visit_day_taken" && /^This patient already has a tube of day -?\d{1,5}: merge the two tubes instead \(Merge into\.\.\.\)$/.test(error.message)
  ? new DataError(error.message) : atlasRefusal(error);

function demoVisit(state: DemoStudyState, clientId: string, patientCode: string, visitId: string) {
  const visit = state.visits.find(item => item.id === visitId);
  const patient = visit && state.patients.find(item => item.id === visit.patientId && item.clientId === clientId);
  if (!visit || !patient || patient.code.toLowerCase() !== patientCode.trim().toLowerCase()) throw new DataError(NOT_THIS_PATIENT);
  return { visit, patient };
}

// The client of a study (for the old study-level addresses, which now redirect to the client's pages); null when none.
export async function getStudyClient(code: string): Promise<string | null> {
  if (!/^STD\d{3,}$/i.test(code)) return null;
  if (!live()) return (await demoState()).studies.find(item => item.code.toLowerCase() === code.toLowerCase())?.clientId ?? null;
  const { data, error } = await (await admin()).from("study").select("client_id").eq("code", code.toUpperCase()).maybeSingle();
  if (error) throw refusal(error);
  return (data as { client_id: string } | null)?.client_id ?? null;
}
