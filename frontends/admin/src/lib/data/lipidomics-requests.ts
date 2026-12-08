import "server-only";
import { getEnvironment } from "../environment";
import { lipidomicsWithoutSample, type LipidomicsWaiting, type RequestedTube, type TubePatient } from "../lipidomics-requests";
import { DataError } from "../samples";
import { seedDemoStudies } from "../study";
import { demoStudyPool } from "../study-view";
import { createAdminClient } from "../supabase/server";
import { readDemoState, readDemoStudies } from "./demo-store";
import { readPaged } from "./study-intake";

// Risk 17 (2026-12-08): the Pipeline's lab-only list "Requested for Lipidomics, no sample yet". Patients and visits are
// lab-only since 0056, so live mode reads admin.visit, admin.patient and admin.sample through the signed-in lab
// person's own client (RLS), page by page, on a staff page only; never with a client's session or the service key.
// Demo mode reads this browser's demo studies.
const live = () => !getEnvironment().mock;
// Ids per in() filter, so the request line stays short.
const CHUNK = 150;
const chunks = <T,>(items: readonly T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

type VisitRow = { id: string; patient_id: string; day: number | null; received_on: string | null; requested_for: string[] | null; lipidomics_requested_at: string | null };
type PatientRow = { id: string; client_id: string; code: string };

export async function listLipidomicsWithoutSample(clients: readonly { id: string; name: string }[]): Promise<LipidomicsWaiting[]> {
  if (!live()) {
    const state = (await readDemoStudies()) ?? seedDemoStudies();
    const pool = new Set([...demoStudyPool().map(item => item.code), ...(await readDemoState()).samples.map(item => item.code)]);
    const sampled = new Set(Object.entries(state.sampleVisit).flatMap(([code, visitId]) => pool.has(code) ? [visitId] : []));
    const tubes: RequestedTube[] = state.visits.map(visit => ({ id: visit.id, patientId: visit.patientId, day: visit.day, receivedOn: visit.receivedOn ?? null,
      requestedFor: visit.requestedFor, requestedAt: visit.lipidomicsRequestedAt ?? null }));
    return lipidomicsWithoutSample(tubes, state.patients, sampled, clients);
  }
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  const db = client.schema("admin");
  const visits = await readPaged<VisitRow>(() => db.from("visit").select("id, patient_id, day, received_on, requested_for, lipidomics_requested_at")
    .contains("requested_for", ["lipidomics"]).is("archived_at", null).order("id"));
  if (!visits.length) return [];
  const sampled = new Set<string>();
  for (const ids of chunks(visits.map(row => row.id))) {
    const rows = await readPaged<{ id: string; visit_id: string }>(() => db.from("sample").select("id, visit_id").in("visit_id", ids).is("archived_at", null).order("id"));
    for (const row of rows) sampled.add(row.visit_id);
  }
  const waiting = visits.filter(row => !sampled.has(row.id));
  const patients: TubePatient[] = [];
  for (const ids of chunks([...new Set(waiting.map(row => row.patient_id))])) {
    const rows = await readPaged<PatientRow>(() => db.from("patient").select("id, client_id, code").in("id", ids).is("archived_at", null).order("id"));
    patients.push(...rows.map(row => ({ id: row.id, clientId: row.client_id, code: row.code })));
  }
  const tubes = waiting.map((row): RequestedTube => ({ id: row.id, patientId: row.patient_id, day: row.day, receivedOn: row.received_on, requestedFor: row.requested_for, requestedAt: row.lipidomics_requested_at }));
  return lipidomicsWithoutSample(tubes, patients, sampled, clients);
}
