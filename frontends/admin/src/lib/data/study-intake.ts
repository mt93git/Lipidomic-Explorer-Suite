import "server-only";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { seedDemoStudies, studyCode, type DemoStudyState, type Study } from "../study";
import { intakePatients, receiveTubeInDemo, usualGap, type StudyIntake, type TubeInput, type TubeResult } from "../study-intake";
import { createAdminClient } from "../supabase/server";
import { readDemoState, readDemoStudies, writeDemoStudies } from "./demo-store";

// "Receive a tube" (0045) for /receive and /studies/[code]/receive. Live mode reads admin.study, order, patient and visit through
// the signed-in user's client (RLS applies) and writes only through admin.receive_tube; demo mode keeps this browser's
// records in the demo store (seeded with the synthetic study), as data/studies.ts does.
const live = () => !getEnvironment().mock;
const STUDY_CODE = /^STD\d{3,}$/;

type DbError = { code?: string; message: string };
export async function adminDb() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}
export function refusal(error: DbError): DataError {
  if (error.code === "42501" || /permission denied|row-level security/i.test(error.message)) return new DataError("You do not have permission to do this for this client.");
  return new DataError(error.message);
}
export async function demoStudyState(): Promise<DemoStudyState> {
  return (await readDemoStudies()) ?? seedDemoStudies();
}

type Db = Awaited<ReturnType<typeof adminDb>>;
export type LiveStudy = { id: string; client_id: string; code: string; title: string };
export async function liveStudy(db: Db, code: string): Promise<LiveStudy | null> {
  if (!STUDY_CODE.test(code)) return null;
  const { data, error } = await db.from("study").select("id, client_id, code, title").eq("code", code).is("archived_at", null).maybeSingle();
  if (error) throw refusal(error);
  return (data as LiveStudy | null) ?? null;
}

// The study, its live orders (newest first) and its patients with their visit days; null when there is no such study.
export async function getStudyIntake(code: string): Promise<StudyIntake | null> {
  if (live()) {
    const db = await adminDb();
    const study = await liveStudy(db, code);
    if (!study) return null;
    const [orders, patients] = await Promise.all([
      db.from("order").select("code, title").eq("study_id", study.id).is("archived_at", null).order("order_number", { ascending: false }),
      db.from("patient").select("id, code").eq("study_id", study.id).is("archived_at", null),
    ]);
    if (orders.error) throw refusal(orders.error);
    if (patients.error) throw refusal(patients.error);
    const patientRows = (patients.data ?? []) as { id: string; code: string }[];
    const visits = patientRows.length
      ? await db.from("visit").select("patient_id, day").in("patient_id", patientRows.map(row => row.id)).is("archived_at", null)
      : { data: [], error: null };
    if (visits.error) throw refusal(visits.error);
    const list = intakePatients(patientRows, ((visits.data ?? []) as { patient_id: string; day: number | null }[]).map(row => ({ patientId: row.patient_id, day: row.day })));
    return {
      study: { id: study.id, clientId: study.client_id, code: study.code, title: study.title },
      orders: ((orders.data ?? []) as { code: string; title: string | null }[]).map(row => ({ code: row.code, title: row.title ?? "" })),
      patients: list, usualGap: usualGap(list),
    };
  }
  const state = await demoStudyState();
  const study = state.studies.find(item => item.code === code);
  if (!study) return null;
  const orders = applyDemoState(demoOrders, await readDemoState())
    .filter(order => state.orderStudy[order.code] === study.id)
    .sort((a, b) => b.code.localeCompare(a.code))
    .map(order => ({ code: order.code, title: order.description }));
  const list = intakePatients(state.patients.filter(patient => patient.studyId === study.id), state.visits);
  return { study: { id: study.id, clientId: study.clientId, code: study.code, title: study.title }, orders, patients: list, usualGap: usualGap(list) };
}

// A client's live studies, oldest first, for /receive's study step.
export async function listClientStudies(clientId: string): Promise<Study[]> {
  if (live()) {
    const { data, error } = await (await adminDb()).from("study").select("id, client_id, code, title").eq("client_id", clientId).is("archived_at", null).order("study_number");
    if (error) throw refusal(error);
    return ((data ?? []) as LiveStudy[]).map(row => ({ id: row.id, clientId: row.client_id, code: row.code, title: row.title }));
  }
  return (await demoStudyState()).studies.filter(item => item.clientId === clientId);
}

// A new study of the client (admin.create_study, any lab writer), as the order page's "Add to study" makes one: the
// title only, 200 characters at most (no patient names or dates). Returns its code.
export async function createClientStudy(clientId: string, title: string): Promise<string> {
  const clean = title.trim();
  if (!clean || clean.length > 200) throw new DataError("Enter the study title (200 characters at most).");
  if (live()) {
    const db = await adminDb();
    const created = await db.rpc("create_study", { p_client_id: clientId, p_title: clean });
    if (created.error) throw refusal(created.error);
    const row = await db.from("study").select("code").eq("id", String(created.data)).maybeSingle();
    if (row.error) throw refusal(row.error);
    if (!row.data) throw new DataError("The new study could not be read back. Reload the page.");
    return (row.data as { code: string }).code;
  }
  const state = await demoStudyState();
  const study: Study = { id: crypto.randomUUID(), clientId, code: studyCode(state.studies.length + 1), title: clean };
  await writeDemoStudies({ ...state, studies: [...state.studies, study] });
  return study.code;
}

// admin.receive_tube: the patient (created if new) and the visit for that day, or a pending visit (day null).
export async function receiveTube(code: string, input: TubeInput): Promise<TubeResult> {
  if (live()) {
    const db = await adminDb();
    const study = await liveStudy(db, code);
    if (!study) throw new DataError(`Study ${code} was not found.`);
    let orderId: string | null = null;
    if (input.orderCode) {
      const order = await db.from("order").select("id").eq("code", input.orderCode).eq("study_id", study.id).maybeSingle();
      if (order.error) throw refusal(order.error);
      if (!order.data) throw new DataError(`Order ${input.orderCode} is not in study ${code}.`);
      orderId = (order.data as { id: string }).id;
    }
    const { data, error } = await db.rpc("receive_tube", { p_study_id: study.id, p_order_id: orderId, p_code: input.patient, p_day: input.day });
    if (error) throw refusal(error);
    const row = data as { patient_created: boolean; visit_created: boolean };
    return { patient: input.patient, day: input.day, patientCreated: row.patient_created, visitCreated: row.visit_created };
  }
  const state = await demoStudyState();
  const study = state.studies.find(item => item.code === code);
  if (!study) throw new DataError(`Study ${code} was not found.`);
  if (input.orderCode && state.orderStudy[input.orderCode] !== study.id) throw new DataError(`Order ${input.orderCode} is not in study ${code}.`);
  const { state: next, result } = receiveTubeInDemo(state, study.id, input, () => crypto.randomUUID());
  await writeDemoStudies(next);
  return result;
}
