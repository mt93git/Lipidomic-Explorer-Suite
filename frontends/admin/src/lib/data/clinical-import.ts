import "server-only";
import { readFile } from "node:fs/promises";
import { applyRowsFrom, parseClinicalSheet, planClinicalImport, type ApplyRow, type ClinicalPreview, type PendingVisit, type StoredPatient } from "../clinical-sheet";
import { MAX_WORKBOOK_BYTES, readWorkbookTable, sha256 } from "../clinical-workbook";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { LAB_TIME_ZONE } from "../lab-time";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import type { DemoStudyState, Patient } from "../study";
import { readDemoState, writeDemoStudies } from "./demo-store";
import { adminDb, demoStudyState, liveStudy, refusal } from "./study-intake";

// The clinical workbook import (0045) for /studies/[code]/clinical and the hourly check. The workbook (a paste, an
// uploaded .xlsx or the file at CLINICAL_WORKBOOK_PATH) is read in memory and dropped; parseClinicalSheet keeps the
// approved allowlist, and the order received dates it needs to date a pending visit are handed to it in memory too.
// Only the preview (allowlisted values, counts, header names) leaves this module. Live: reads through the signed-in
// user's client (RLS) and writes only through admin.apply_clinical; demo: this browser's demo store.
const live = () => !getEnvironment().mock;

export type WorkbookSource = { kind: "paste"; text: string } | { kind: "xlsx"; bytes: Uint8Array } | { kind: "server" };
export type ClinicalSnapshot = { study: { id: string; code: string; title: string }; stored: StoredPatient[]; pending: PendingVisit[] };
export type ApplyResult = { patientsUpdated: number; visitsDated: number; timesSet: number; conflicts: number; complete: number; unknown: number };

// The configured workbook for the hourly check and the page's "Use the workbook on the server": a path and the study it
// belongs to (CLINICAL_WORKBOOK_STUDY, a study code); null when not set.
export function serverWorkbook(env: Record<string, string | undefined> = process.env): { path: string; study: string } | null {
  const path = env.CLINICAL_WORKBOOK_PATH?.trim();
  const study = env.CLINICAL_WORKBOOK_STUDY?.trim();
  return path && study && /^STD\d{3,}$/.test(study) ? { path, study } : null;
}

// The lab's calendar day of an instant (YYYY-MM-DD), in memory only.
const labDate = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat("en-CA", { timeZone: LAB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)) : null;

// ---------------------------------------------------------------- snapshots

type PatientRow = { id: string; code: string; status: string; disease_category: string | null; diagnosis: string | null; age: number | null; sex: StoredPatient["sex"];
  hospitalized: boolean | null; care_level: string | null; died_in_hospital: boolean | null; days_to_discharge: number | null };
type VisitRow = { id: string; patient_id: string; day: number | null; collection_time: string | null; order_id: string | null };
type Db = Awaited<ReturnType<typeof adminDb>>;

function snapshotOf(patients: (Omit<PatientRow, "id"> & { id: string })[], visits: (VisitRow & { receivedOn: string | null })[]): Pick<ClinicalSnapshot, "stored" | "pending"> {
  const stored = patients.map(({ id, code, status, ...fields }) => ({
    code, complete: status === "complete", ...fields,
    visits: visits.filter(visit => visit.patient_id === id).map(visit => ({ id: visit.id, day: visit.day, collection_time: visit.collection_time })),
  }));
  const pending = visits.filter(visit => visit.day === null).map(visit => {
    const patient = patients.find(item => item.id === visit.patient_id)!;
    return { visitId: visit.id, patient: patient.code, receivedOn: visit.receivedOn, takenDays: visits.filter(other => other.patient_id === visit.patient_id && other.day !== null).map(other => other.day!) };
  });
  return { stored, pending };
}

// Live: the study's patients and visits, and for each pending visit its order's received date (the newest shipment).
// db may be the user's client (RLS) or the service client (the hourly check).
export async function liveSnapshot(db: Db, code: string): Promise<ClinicalSnapshot | null> {
  const study = await liveStudy(db, code);
  if (!study) return null;
  const patients = await db.from("patient").select("id, code, status, disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge")
    .eq("study_id", study.id).is("archived_at", null);
  if (patients.error) throw refusal(patients.error);
  const patientRows = (patients.data ?? []) as PatientRow[];
  const visits = patientRows.length
    ? await db.from("visit").select("id, patient_id, day, collection_time, order_id").in("patient_id", patientRows.map(row => row.id)).is("archived_at", null)
    : { data: [], error: null };
  if (visits.error) throw refusal(visits.error);
  const visitRows = (visits.data ?? []) as VisitRow[];
  const orderIds = [...new Set(visitRows.filter(row => row.day === null && row.order_id).map(row => row.order_id!))];
  const shipments = orderIds.length
    ? await db.from("shipment").select("order_id, received_at").in("order_id", orderIds).is("archived_at", null).not("received_at", "is", null)
    : { data: [], error: null };
  if (shipments.error) throw refusal(shipments.error);
  const received = new Map<string, string>();
  for (const row of (shipments.data ?? []) as { order_id: string; received_at: string }[]) {
    if (!received.has(row.order_id) || received.get(row.order_id)! < row.received_at) received.set(row.order_id, row.received_at);
  }
  return {
    study: { id: study.id, code: study.code, title: study.title },
    ...snapshotOf(patientRows, visitRows.map(row => ({ ...row, receivedOn: row.order_id ? labDate(received.get(row.order_id)) : null }))),
  };
}

const demoPatientRow = (patient: Patient): PatientRow => ({
  id: patient.id, code: patient.code, status: patient.status, disease_category: patient.diseaseCategory, diagnosis: patient.diagnosis ?? null, age: patient.age ?? null,
  sex: patient.sex ?? null, hospitalized: patient.hospitalized ?? null, care_level: patient.careLevel ?? null, died_in_hospital: patient.diedInHospital ?? null,
  days_to_discharge: patient.daysToDischarge ?? null,
});

async function demoSnapshot(code: string): Promise<{ snapshot: ClinicalSnapshot; state: DemoStudyState } | null> {
  const state = await demoStudyState();
  const study = state.studies.find(item => item.code === code);
  if (!study) return null;
  const orders = applyDemoState(demoOrders, await readDemoState());
  const patients = state.patients.filter(patient => patient.studyId === study.id);
  const visits = state.visits.filter(visit => patients.some(patient => patient.id === visit.patientId)).map(visit => ({
    id: visit.id, patient_id: visit.patientId, day: visit.day, collection_time: visit.collectionTime ?? null, order_id: visit.orderCode ?? null,
    receivedOn: orders.find(order => order.code === visit.orderCode)?.received ?? null,
  }));
  return { state, snapshot: { study: { id: study.id, code: study.code, title: study.title }, ...snapshotOf(patients.map(demoPatientRow), visits) } };
}

export async function clinicalSnapshot(code: string): Promise<ClinicalSnapshot | null> {
  if (live()) return liveSnapshot(await adminDb(), code);
  return (await demoSnapshot(code))?.snapshot ?? null;
}

// ---------------------------------------------------------------- preview and apply

// The workbook's cells, in memory, and the SHA-256 of what was read (the file's bytes, or the pasted text).
export async function readSource(source: WorkbookSource): Promise<{ table: string | Awaited<ReturnType<typeof readWorkbookTable>>; sha256: string }> {
  if (source.kind === "paste") return { table: source.text, sha256: sha256(source.text) };
  let bytes: Uint8Array;
  if (source.kind === "xlsx") bytes = source.bytes;
  else {
    const configured = serverWorkbook();
    if (!configured) throw new DataError("No workbook is configured on this server (CLINICAL_WORKBOOK_PATH).");
    try { bytes = await readFile(configured.path); } catch { throw new DataError("The workbook on the server could not be read."); }
  }
  if (bytes.byteLength > MAX_WORKBOOK_BYTES) throw new DataError("The workbook must be 5 MB at most.");
  try {
    return { table: await readWorkbookTable(bytes), sha256: sha256(bytes) };
  } catch (error) {
    throw new DataError(error instanceof Error ? error.message : "The workbook could not be read.");
  }
}

export function previewFor(table: Awaited<ReturnType<typeof readSource>>["table"], snapshot: ClinicalSnapshot): ClinicalPreview | { error: string } {
  const sheet = parseClinicalSheet(table, { pending: snapshot.pending });
  if (sheet.error) return { error: sheet.error };
  return planClinicalImport(sheet, snapshot.stored);
}

export async function previewClinical(code: string, source: WorkbookSource): Promise<{ preview: ClinicalPreview; sha256: string } | { error: string }> {
  if (source.kind === "server" && serverWorkbook()?.study !== code) return { error: `The workbook on the server belongs to another study.` };
  const snapshot = await clinicalSnapshot(code);
  if (!snapshot) throw new DataError(`Study ${code} was not found.`);
  const read = await readSource(source);
  const preview = previewFor(read.table, snapshot);
  return "error" in preview ? preview : { preview, sha256: read.sha256 };
}

// admin.apply_clinical over the demo's records: only empty values are filled; a pending visit gets its day when free.
function applyInDemo(state: DemoStudyState, studyId: string, rows: ApplyRow[]): { state: DemoStudyState; result: ApplyResult } {
  const result: ApplyResult = { patientsUpdated: 0, visitsDated: 0, timesSet: 0, conflicts: 0, complete: 0, unknown: 0 };
  const patients = state.patients.map(patient => ({ ...patient }));
  const visits = state.visits.map(visit => ({ ...visit }));
  for (const row of rows) {
    const patient = patients.find(item => item.studyId === studyId && item.code.toLowerCase() === row.patient.toLowerCase());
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

export async function applyClinical(code: string, input: unknown, workbookSha: string | null): Promise<ApplyResult> {
  const rows = applyRowsFrom(input);
  if (!rows) throw new DataError("The preview is not valid any more. Preview the workbook again.");
  const sha = workbookSha && /^[0-9a-f]{64}$/.test(workbookSha) ? workbookSha : null;
  if (live()) {
    const db = await adminDb();
    const study = await liveStudy(db, code);
    if (!study) throw new DataError(`Study ${code} was not found.`);
    const { data, error } = await db.rpc("apply_clinical", { p_study_id: study.id, p_rows: rows, p_sha256: sha });
    if (error) throw refusal(error);
    const row = data as { patients_updated: number; visits_dated: number; times_set: number; conflicts: number; complete: number; unknown: number };
    return { patientsUpdated: row.patients_updated, visitsDated: row.visits_dated, timesSet: row.times_set, conflicts: row.conflicts, complete: row.complete, unknown: row.unknown };
  }
  const demo = await demoSnapshot(code);
  if (!demo) throw new DataError(`Study ${code} was not found.`);
  const { state, result } = applyInDemo(demo.state, demo.snapshot.study.id, rows);
  await writeDemoStudies(state);
  return result;
}
