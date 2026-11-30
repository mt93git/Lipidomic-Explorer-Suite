import "server-only";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { assignVisits, seedDemoStudies, studyCode, type DemoStudyState, type Study, type VisitReport } from "../study";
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
  return (await readDemoState()).samples.filter(sample => sample.orderCode === code)
    .map(sample => ({ code: sample.code, sampleNumber: sample.sampleNumber, patient_term: sample.patient_term, time_point_term: sample.time_point_term }));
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
    return {
      linked: row.linked, visits: row.visits, patientsCreated: row.patients_created, visitsCreated: row.visits_created,
      withoutDay: row.without_day.map(item => ({ sampleCode: item.sample_code, timePointTerm: item.time_point_term })), withoutPatient: row.without_patient,
    };
  }
  const state = await demoState();
  const studyId = state.orderStudy[code];
  if (!studyId) return null;
  const result = assignVisits(state, studyId, await demoOrderSamples(code), () => crypto.randomUUID());
  await writeDemoStudies(result.state);
  return result.report;
}
