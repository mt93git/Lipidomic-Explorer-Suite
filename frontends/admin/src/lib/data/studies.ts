import "server-only";
import { goesToAtlasByMatrix } from "../atlas-matrix";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { assignVisits, seedDemoStudies, studyCode, type DemoStudyState, type Patient, type Study, type Visit, type VisitReport } from "../study";
import { demoOverview, demoPatientOverview, demoStudyPool, markDemoAtlas, visitAtlasCode, withUnsplitTubes, type DerivedSample, type PatientOverview, type PoolSample, type StudyOverview } from "../study-view";
import { createAdminClient } from "../supabase/server";
import { readDemoState, readDemoStudies, writeDemoStudies } from "./demo-store";

// Follow-up studies (0043) for the order page and the registry. Live mode reads admin.order, admin.study and
// admin.sample through the signed-in user's client (RLS applies) and writes only through admin.create_study,
// admin.set_order_study and admin.assign_order_visits; demo mode keeps this browser's records in the demo store,
// seeded with the synthetic study. Orders are named by their code, as on the order page.
const live = () => !getEnvironment().mock;

// The order's study (or none), the client's live studies it may join, and how many of its samples point at a visit.
export type OrderStudy = { study: Study | null; choices: Study[]; linked: { samples: number; visits: number } };

type DbError = { code?: string; message: string };
type StudyRow = { id: string; client_id: string; code: string; title: string };
const toStudy = (row: StudyRow): Study => ({ id: row.id, clientId: row.client_id, code: row.code, title: row.title });

async function admin() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}
function refusal(error: DbError): DataError {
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
    return { study, choices, linked: { samples: visits.length, visits: new Set(visits).size } };
  }
  const [order, state] = await Promise.all([demoOrder(code), demoState()]);
  const studyId = state.orderStudy[code];
  const prefix = `${code}-S`;
  const visits = Object.entries(state.sampleVisit).filter(([sample]) => sample.startsWith(prefix)).map(([, visit]) => visit);
  return {
    study: state.studies.find(item => item.id === studyId) ?? null,
    choices: state.studies.filter(item => item.clientId === order.clientId),
    linked: { samples: visits.length, visits: new Set(visits).size },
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
      if (created.error) throw refusal(created.error);
      studyId = String(created.data);
    }
    const { error } = await db.rpc("set_order_study", { p_order_id: order.id, p_study_id: studyId });
    if (error) throw refusal(error);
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

type ReportRow = { linked: number; visits: number; patients_created: number; visits_created: number; without_day: { sample_code: string; time_point_term: string | null }[]; without_patient: string[] };

// admin.assign_order_visits for an order in a study; null when the order is in no study (nothing to link).
export async function assignOrderVisits(code: string): Promise<VisitReport | null> {
  if (live()) {
    const { db, order } = await liveOrder(code);
    if (!order.study_id) return null;
    const { data, error } = await db.rpc("assign_order_visits", { p_order_id: order.id });
    if (error) throw refusal(error);
    const row = data as ReportRow;
    if (row.linked > 0) {
      const samples = await db.from("sample").select("id, matrix").eq("order_id", order.id).is("archived_at", null).not("visit_id", "is", null);
      if (samples.error) throw refusal(samples.error);
      const eligible = ((samples.data ?? []) as Pick<SampleRow, "id" | "matrix">[])
        .filter(sample => goesToAtlasByMatrix(sample.matrix)).map(sample => sample.id);
      if (eligible.length) {
        const marks = await db.rpc("auto_mark_atlas_samples", { p_sample_ids: eligible });
        if (marks.error) throw refusal(marks.error);
      }
    }
    return {
      linked: row.linked, visits: row.visits, patientsCreated: row.patients_created, visitsCreated: row.visits_created,
      withoutDay: row.without_day.map(item => ({ sampleCode: item.sample_code, timePointTerm: item.time_point_term })), withoutPatient: row.without_patient,
    };
  }
  const [order, state] = await Promise.all([demoOrder(code), demoState()]);
  if (!state.orderStudy[code]) return null;
  const samples = await demoOrderSamples(code);
  const result = assignVisits(state, order.clientId, samples, () => crypto.randomUUID());
  const atlas = new Set(state.atlas ?? []);
  const unmarked = new Set(state.atlasUnmarked ?? []);
  for (const sample of samples) {
    if (goesToAtlasByMatrix(sample.matrix) && !unmarked.has(sample.code)
      && visitAtlasCode(result.state, result.state.sampleVisit[sample.code]).error === null) atlas.add(sample.code);
  }
  await writeDemoStudies({ ...result.state, atlas: [...atlas] });
  return result.report;
}

// ---------------------------------------------------------------- study and patient pages (phase 2C, 0047)
// A study's coverage is built from its orders' samples → their visits (tubes) → their patients, plus the tubes received
// with one of its orders and not split yet, and the client's tubes received without an order and not split yet. A patient (the client's) shows every sample of its tubes, in whichever
// study. With the Behaviour Atlas mark (admin.sample_destination, 0044).

type PatientRow = { id: string; client_id: string; code: string; status: Patient["status"]; disease_category: string | null; diagnosis?: string | null; age?: number | null;
  sex?: Patient["sex"]; hospitalized?: boolean | null; care_level?: string | null; died_in_hospital?: boolean | null; days_to_discharge?: number | null };
type VisitRow = { id: string; patient_id: string; day: number | null; label: string | null; order_id: string | null; collection_time?: string | null };
type SampleRow = { id: string; sample_code: string; order_id: string; matrix: string | null; visit_id: string | null; patient_term: string | null; time_point_term: string | null };
type Db = Awaited<ReturnType<typeof admin>>;
const SAMPLE_COLUMNS = "id, sample_code, order_id, matrix, visit_id, patient_term, time_point_term";
const PATIENT_COLUMNS = "id, client_id, code, status, disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge";
const VISIT_COLUMNS = "id, patient_id, day, label, order_id, collection_time";
const none = { data: [], error: null };

const toPatient = (row: PatientRow): Patient => ({
  id: row.id, clientId: row.client_id, code: row.code, status: row.status, diseaseCategory: row.disease_category, diagnosis: row.diagnosis ?? null, age: row.age ?? null,
  sex: row.sex ?? null, hospitalized: row.hospitalized ?? null, careLevel: row.care_level ?? null, diedInHospital: row.died_in_hospital ?? null, daysToDischarge: row.days_to_discharge ?? null,
});
const toVisit = (row: VisitRow, orders: Map<string, OrderRef>): Visit => ({
  id: row.id, patientId: row.patient_id, day: row.day, label: row.label, orderCode: row.order_id ? orders.get(row.order_id)?.code ?? null : null, collectionTime: row.collection_time ?? null,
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
  patientTerm: row.patient_term, timePointTerm: row.time_point_term, atlas: marked.has(row.id), studyId: orders.get(row.order_id)?.study_id ?? null,
});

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
  const overview = { study, patients, visits, samples: rows.map(row => toSample(row, orders, marked, visitIds)) };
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
export async function getPatientOverview(client: { id: string; name: string }, pseudonym: string): Promise<PatientOverview | null> {
  if (!live()) return demoPatientOverview(await demoState(), client, pseudonym, await demoPool());
  const db = await admin();
  const found = await db.from("patient").select(PATIENT_COLUMNS).eq("client_id", client.id).is("archived_at", null);
  if (found.error) throw refusal(found.error);
  const row = ((found.data ?? []) as PatientRow[]).find(item => item.code.toLowerCase() === pseudonym.trim().toLowerCase());
  if (!row) return null;
  const visitRows = await db.from("visit").select(VISIT_COLUMNS).eq("patient_id", row.id).is("archived_at", null);
  if (visitRows.error) throw refusal(visitRows.error);
  const tubes = (visitRows.data ?? []) as VisitRow[];
  const sampleRows = tubes.length ? await db.from("sample").select(SAMPLE_COLUMNS).in("visit_id", tubes.map(item => item.id)).is("archived_at", null) : none;
  if (sampleRows.error) throw refusal(sampleRows.error);
  const rows = (sampleRows.data ?? []) as SampleRow[];
  const orders = new Map<string, OrderRef>();
  await loadOrders(db, [...rows.map(item => item.order_id), ...tubes.flatMap(item => item.order_id ? [item.order_id] : [])], orders);
  const marked = await atlasMarks(db, rows);
  const studyIds = [...new Set([...orders.values()].map(item => item.study_id).filter((id): id is string => Boolean(id)))];
  const studyRows = studyIds.length ? await db.from("study").select("id, client_id, code, title").in("id", studyIds).order("study_number") : none;
  if (studyRows.error) throw refusal(studyRows.error);
  const visits = tubes.map(item => toVisit(item, orders));
  const visitIds = new Set(visits.map(item => item.id));
  return {
    clientId: client.id, clientName: client.name, patient: toPatient(row), visits,
    samples: rows.map(item => toSample(item, orders, marked, visitIds)), studies: ((studyRows.data ?? []) as StudyRow[]).map(toStudy),
  };
}

// Mark a sample as going to the Behaviour Atlas, or unmark it (admin.set_sample_destination; lab writers). The
// database refuses a sample whose visit gives no valid Atlas code, as the demo does here.
export async function setAtlasMark(sampleCode: string, on: boolean): Promise<void> {
  if (live()) {
    const db = await admin();
    const found = await db.from("sample").select("id").eq("sample_code", sampleCode).maybeSingle();
    if (found.error) throw refusal(found.error);
    if (!found.data) throw new DataError(`Sample ${sampleCode} was not found.`);
    const { error } = await db.rpc("set_sample_destination", { p_sample_id: (found.data as { id: string }).id, p_destination: "behaviour_atlas", p_on: on });
    if (error) throw refusal(error);
    return;
  }
  const result = markDemoAtlas(await demoState(), sampleCode, on);
  if ("error" in result) throw new DataError(result.error);
  await writeDemoStudies(result.state);
}

// The client of a study (for the old study-level addresses, which now redirect to the client's pages); null when none.
export async function getStudyClient(code: string): Promise<string | null> {
  if (!/^STD\d{3,}$/i.test(code)) return null;
  if (!live()) return (await demoState()).studies.find(item => item.code.toLowerCase() === code.toLowerCase())?.clientId ?? null;
  const { data, error } = await (await admin()).from("study").select("client_id").eq("code", code.toUpperCase()).maybeSingle();
  if (error) throw refusal(error);
  return (data as { client_id: string } | null)?.client_id ?? null;
}
