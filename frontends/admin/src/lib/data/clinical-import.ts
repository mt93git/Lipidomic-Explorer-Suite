import "server-only";
import { applyRowsFrom, parseClinicalSheet, planClinicalImport, readTsvRecords, type ApplyRow, type ClinicalPreview, type PendingVisit, type StoredPatient } from "../clinical-sheet";
import { MAX_ROWS, MAX_WORKBOOK_BYTES, readWorkbook, sha256, type WorkbookTable } from "../clinical-workbook";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { LAB_TIME_ZONE } from "../lab-time";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import type { DemoStudyState, Patient } from "../study";
import { readDemoState, writeDemoStudies } from "./demo-store";
import { dayPending, patientKind } from "../study-intake";
import { adminDb, demoStudyState, readPaged, refusal } from "./study-intake";

// The clinical workbook import (0045, per client since 0047) for /clients/[id]/clinical and the hourly sync
// (data/clinical-sync.ts): it applies to all the client's patients, whichever studies their samples went to. The
// workbook (a paste, an uploaded .xlsx, or the bytes the sync read through the RTX browser) is read in memory and dropped; parseClinicalSheet keeps the
// approved allowlist, and the order received dates it needs to date a pending visit are handed to it in memory too.
// Only the preview (allowlisted values, counts, header names) leaves this module. Live: reads through the signed-in
// user's client (RLS) and writes only through admin.apply_clinical; demo: this browser's demo store.
const live = () => !getEnvironment().mock;

export type WorkbookSource = { kind: "paste"; text: string } | { kind: "xlsx"; bytes: Uint8Array };
export type ClinicalClient = { id: string; name: string };
export type ClinicalSnapshot = { client: ClinicalClient; stored: StoredPatient[]; pending: PendingVisit[] };
export type ApplyResult = { patientsUpdated: number; visitsDated: number; timesSet: number; conflicts: number; complete: number; unknown: number };

// The lab's calendar day of an instant (YYYY-MM-DD), in memory only.
export const labDate = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat("en-CA", { timeZone: LAB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)) : null;

// ---------------------------------------------------------------- snapshots

// held (ASTR47, 0071): the fields a lab Owner or Admin corrected (admin.clinical_holds, or the sync snapshot's "held").
type PatientRow = { id: string; code: string; status: string; disease_category: string | null; diagnosis: string | null; age: number | null; sex: StoredPatient["sex"];
  hospitalized: boolean | null; care_level: string | null; died_in_hospital: boolean | null; days_to_discharge: number | null; held?: string[] | null };
type VisitRow = { id: string; patient_id: string; day: number | null; collection_time: string | null; order_id: string | null; received_on?: string | null };
type Db = Awaited<ReturnType<typeof adminDb>>;

// A pending visit is placed by its own reception date (0051, received_on) when it has one, else by its order's received
// date (receivedOn here): the date of the order's shipment is not the date of every tube of it (database review R25).
type SnapshotVisit = VisitRow & { receivedOn: string | null; received_on?: string | null };
export function snapshotOf(patients: (Omit<PatientRow, "id"> & { id: string })[], visits: SnapshotVisit[]): Pick<ClinicalSnapshot, "stored" | "pending"> {
  const stored = patients.map(({ id, code, status, held, ...fields }) => ({
    id, code, complete: status === "complete", held: held ?? [], ...fields,
    visits: visits.filter(visit => visit.patient_id === id).map(visit => ({ id: visit.id, day: visit.day, collection_time: visit.collection_time })),
  }));
  // A3-18: el tubo sin día de un donante no está pendiente: el libro clínico no lo cuenta ni le da un día.
  const pending = visits.filter(visit => dayPending(patients.find(item => item.id === visit.patient_id)!.code, visit.day)).map(visit => {
    const patient = patients.find(item => item.id === visit.patient_id)!;
    return { visitId: visit.id, patient: patient.code, receivedOn: visit.received_on ?? visit.receivedOn, takenDays: visits.filter(other => other.patient_id === visit.patient_id && other.day !== null).map(other => other.day!) };
  });
  return { stored, pending };
}

// What admin.clinical_sync_snapshot (0047) returns for the hourly sync, which runs as the service role (no SELECT on
// these tables): the client, its live patients and their live visits with a pending visit's order received time, and the
// visit's own received_on when the function returns it (0047's does not yet: the order's date is used until it does).
export type SyncSnapshotRow = { client: ClinicalClient; patients: PatientRow[]; visits: (VisitRow & { received_at: string | null; received_on?: string | null })[] };
export function snapshotFromSync(row: SyncSnapshotRow): ClinicalSnapshot {
  return { client: row.client, ...snapshotOf(row.patients, row.visits.map(({ received_at, ...visit }) => ({ ...visit, receivedOn: labDate(received_at) }))) };
}

// Live: the client's patients and visits with their reception dates, and for each pending visit its order's received
// date (the newest shipment), used only when the visit has no reception date.
// Through the signed-in user's client (RLS). 0069 (risk 23): every read goes page by page (readPaged, in a stable
// order), and the in() reads 100 ids at a time, so PostgREST's row cap never cuts the client's patients short.
const IN_CHUNK = 100;
async function readChunks<T>(ids: string[], query: (chunk: string[]) => ReturnType<Parameters<typeof readPaged>[0]>): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; start < ids.length; start += IN_CHUNK) out.push(...await readPaged<T>(() => query(ids.slice(start, start + IN_CHUNK)), { byId: true }));
  return out;
}
// ASTR49 (0071): ordered by id and read after the last id (byId), so an archive between two pages skips nothing.
// ASTR47 (0071): the held fields come from admin.clinical_holds, as the database applies them.
export async function liveSnapshot(db: Db, client: ClinicalClient): Promise<ClinicalSnapshot> {
  const rows = await readPaged<PatientRow>(() => db.from("patient").select("id, code, status, disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge")
    .eq("client_id", client.id).is("archived_at", null).order("id"), { byId: true });
  const holds = await db.rpc("clinical_holds", { p_client_id: client.id });
  if (holds.error) throw refusal(holds.error);
  const held = new Map<string, string[]>();
  for (const hold of (holds.data ?? []) as { patient_id: string; field: string }[]) held.set(hold.patient_id, [...(held.get(hold.patient_id) ?? []), hold.field]);
  const patientRows = rows.map(row => ({ ...row, held: held.get(row.id) ?? [] }));
  const visitRows = await readChunks<VisitRow>(patientRows.map(row => row.id), chunk =>
    db.from("visit").select("id, patient_id, day, collection_time, order_id, received_on").in("patient_id", chunk).is("archived_at", null).order("id"));
  const orderIds = [...new Set(visitRows.filter(row => row.day === null && !row.received_on && row.order_id).map(row => row.order_id!))];
  const shipments = await readChunks<{ order_id: string; received_at: string }>(orderIds, chunk =>
    db.from("shipment").select("id, order_id, received_at").in("order_id", chunk).is("archived_at", null).not("received_at", "is", null).order("id"));
  const received = new Map<string, string>();
  for (const row of shipments) {
    if (!received.has(row.order_id) || received.get(row.order_id)! < row.received_at) received.set(row.order_id, row.received_at);
  }
  return { client, ...snapshotOf(patientRows, visitRows.map(row => ({ ...row, receivedOn: row.order_id ? labDate(received.get(row.order_id)) : null }))) };
}

const demoPatientRow = (patient: Patient): PatientRow => ({
  id: patient.id, code: patient.code, status: patient.status, disease_category: patient.diseaseCategory, diagnosis: patient.diagnosis ?? null, age: patient.age ?? null,
  sex: patient.sex ?? null, hospitalized: patient.hospitalized ?? null, care_level: patient.careLevel ?? null, died_in_hospital: patient.diedInHospital ?? null,
  days_to_discharge: patient.daysToDischarge ?? null,
});

async function demoSnapshot(client: ClinicalClient): Promise<{ snapshot: ClinicalSnapshot; state: DemoStudyState }> {
  const state = await demoStudyState();
  const orders = applyDemoState(demoOrders, await readDemoState());
  const patients = state.patients.filter(patient => patient.clientId === client.id);
  const visits = state.visits.filter(visit => patients.some(patient => patient.id === visit.patientId)).map(visit => ({
    id: visit.id, patient_id: visit.patientId, day: visit.day, collection_time: visit.collectionTime ?? null, order_id: visit.orderCode ?? null,
    receivedOn: orders.find(order => order.code === visit.orderCode)?.received ?? null, received_on: visit.receivedOn ?? null,
  }));
  return { state, snapshot: { client, ...snapshotOf(patients.map(demoPatientRow), visits) } };
}

export async function clinicalSnapshot(client: ClinicalClient): Promise<ClinicalSnapshot> {
  if (live()) return liveSnapshot(await adminDb(), client);
  return (await demoSnapshot(client)).snapshot;
}

// ---------------------------------------------------------------- preview and apply

// The workbook's cells, in memory, and the SHA-256 of what was read (the file's bytes, or the pasted text); truncated:
// the sheet had more than MAX_ROWS rows (0069, risk 23). ASTR37 (0071): a paste is read as TSV records, MAX_ROWS at
// most (the header included, as a sheet's rows), cut only after a row has closed: a diagnosis quoted across lines is
// read whole or not at all, never as a fragment.
export async function readSource(source: WorkbookSource): Promise<{ table: string | WorkbookTable["rows"]; sha256: string; truncated: boolean }> {
  if (source.kind === "paste") {
    const read = readTsvRecords(source.text, MAX_ROWS);
    return { table: read.rows, sha256: sha256(source.text), truncated: read.truncated };
  }
  const bytes = source.bytes;
  if (bytes.byteLength > MAX_WORKBOOK_BYTES) throw new DataError("The workbook must be 5 MB at most.");
  try {
    const read = await readWorkbook(bytes);
    return { table: read.rows, sha256: sha256(bytes), truncated: read.truncated };
  } catch (error) {
    throw new DataError(error instanceof Error ? error.message : "The workbook could not be read.");
  }
}

export function previewFor(table: Awaited<ReturnType<typeof readSource>>["table"], snapshot: ClinicalSnapshot, truncated = false): ClinicalPreview | { error: string } {
  const sheet = parseClinicalSheet(table, { pending: snapshot.pending, codes: snapshot.stored.map(patient => patient.code) });
  if (sheet.error) return { error: sheet.error };
  const preview = planClinicalImport(sheet, snapshot.stored);
  return truncated ? { ...preview, rowLimit: MAX_ROWS } : preview;
}

export async function previewClinical(client: ClinicalClient, source: WorkbookSource): Promise<{ preview: ClinicalPreview; sha256: string } | { error: string }> {
  const snapshot = await clinicalSnapshot(client);
  const read = await readSource(source);
  const preview = previewFor(read.table, snapshot, read.truncated);
  return "error" in preview ? preview : { preview, sha256: read.sha256 };
}

// admin.apply_clinical over the demo's records: only empty values are filled; a pending visit gets its day when free.
function applyInDemo(state: DemoStudyState, clientId: string, rows: ApplyRow[]): { state: DemoStudyState; result: ApplyResult } {
  const result: ApplyResult = { patientsUpdated: 0, visitsDated: 0, timesSet: 0, conflicts: 0, complete: 0, unknown: 0 };
  const patients = state.patients.map(patient => ({ ...patient }));
  const visits = state.visits.map(visit => ({ ...visit }));
  for (const row of rows) {
    // As admin.apply_clinical_rows (0071, ASTR45): the patient the preview matched, by its id, in this client.
    const patient = patients.find(item => item.id === row.patient_id && item.clientId === clientId && item.code.toLowerCase() === row.patient.toLowerCase());
    if (!patient) { result.unknown++; continue; }
    const pairs: [keyof Patient, unknown][] = [["diseaseCategory", row.disease_category], ["diagnosis", row.diagnosis], ["age", row.age], ["sex", row.sex],
      ["hospitalized", row.hospitalized], ["careLevel", row.care_level], ["diedInHospital", row.died_in_hospital], ["daysToDischarge", row.days_to_discharge]];
    let changed = false;
    for (const [key, value] of pairs) {
      const now = patient[key] ?? null;
      if (value === null) continue;
      if (now === null) { (patient as Record<string, unknown>)[key] = value; changed = true; }
      else if (String(now).toLowerCase() !== String(value).toLowerCase()) result.conflicts++;
    }
    if (changed) result.patientsUpdated++;
    const fields = demoPatientRow(patient);
    if (patient.status !== "complete" && fields.disease_category !== null && fields.diagnosis !== null && fields.age !== null && fields.sex !== null && fields.hospitalized !== null
      && fields.care_level !== null && (!fields.hospitalized || (fields.died_in_hospital !== null && fields.days_to_discharge !== null))) {
      patient.status = "complete";
      result.complete++;
    }
    const own = visits.filter(visit => visit.patientId === patient.id);
    for (const item of row.visit_days) {
      const visit = own.find(candidate => candidate.id === item.visit_id);
      if (!visit || visit.day !== null || own.some(other => other.day === item.day)) { result.conflicts++; continue; }
      visit.day = item.day;
      result.visitsDated++;
    }
    for (const draw of row.draws) {
      const visit = own.find(candidate => candidate.day === draw.day);
      if (!visit || !draw.collection_time) continue;
      if (!visit.collectionTime) { visit.collectionTime = draw.collection_time; result.timesSet++; }
      else if (visit.collectionTime !== draw.collection_time) result.conflicts++;
    }
  }
  return { state: { ...state, patients, visits }, result };
}

export async function applyClinical(client: ClinicalClient, input: unknown, workbookSha: string | null): Promise<ApplyResult> {
  // A3-18 (revisión u21): un donante no tiene día. Una fila de un donante (el código, como lo resuelve apply_clinical sin
  // mayúsculas) nunca lleva día para su visita, aunque la preparara una vista previa de antes o venga a mano.
  const rows = applyRowsFrom(input)?.map(row => patientKind(row.patient) === "donor" ? { ...row, visit_days: [] } : row);
  if (!rows) throw new DataError("The preview is not valid any more. Preview the workbook again.");
  const sha = workbookSha && /^[0-9a-f]{64}$/.test(workbookSha) ? workbookSha : null;
  if (live()) {
    const { data, error } = await (await adminDb()).rpc("apply_clinical", { p_client_id: client.id, p_rows: rows, p_sha256: sha });
    if (error) throw refusal(error);
    const row = data as { patients_updated: number; visits_dated: number; times_set: number; conflicts: number; complete: number; unknown: number };
    return { patientsUpdated: row.patients_updated, visitsDated: row.visits_dated, timesSet: row.times_set, conflicts: row.conflicts, complete: row.complete, unknown: row.unknown };
  }
  const { state, result } = applyInDemo(await demoStudyState(), client.id, rows);
  await writeDemoStudies(state);
  return result;
}
