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
// Only what the list needs is read (ASTR8, ASTR9): the live visits of the active clients whose requested_for contains
// 'lipidomics', then their live patients, then the live samples of those visits only, each by chunks of ids read side
// by side. Demo mode reads this browser's demo studies.
const live = () => !getEnvironment().mock;
// Ids per in() filter, so the request line stays short.
const CHUNK = 150;
const chunks = <T,>(items: readonly T[]) => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));
type Ranged = Parameters<typeof readPaged>[0];
const pagedByChunk = async <T,>(ids: readonly string[], query: (chunk: string[]) => ReturnType<Ranged>) =>
  (await Promise.all(chunks([...new Set(ids)]).map(chunk => readPaged<T>(() => query(chunk))))).flat();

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
  if (!clients.length) return [];
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  const db = client.schema("admin");
  const visits = await pagedByChunk<VisitRow>(clients.map(item => item.id), ids => db.from("visit")
    .select("id, patient_id, day, received_on, requested_for, lipidomics_requested_at")
    .contains("requested_for", ["lipidomics"]).is("archived_at", null).in("client_id", ids).order("id"));
  if (!visits.length) return [];
  const patients = (await pagedByChunk<PatientRow>(visits.map(row => row.patient_id), ids => db.from("patient").select("id, client_id, code")
    .in("id", ids).is("archived_at", null).order("id"))).map((row): TubePatient => ({ id: row.id, clientId: row.client_id, code: row.code }));
  const known = new Set(patients.map(row => row.id));
  const open = visits.filter(row => known.has(row.patient_id));
  const samples = await pagedByChunk<{ id: string; visit_id: string }>(open.map(row => row.id), ids => db.from("sample").select("id, visit_id")
    .in("visit_id", ids).is("archived_at", null).order("id"));
  const sampled = new Set(samples.map(row => row.visit_id));
  const tubes = open.map((row): RequestedTube => ({ id: row.id, patientId: row.patient_id, day: row.day, receivedOn: row.received_on, requestedFor: row.requested_for, requestedAt: row.lipidomics_requested_at }));
  return lipidomicsWithoutSample(tubes, patients, sampled, clients);
}
