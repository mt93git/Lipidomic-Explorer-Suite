import "server-only";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { seedDemoStudies, type DemoStudyState } from "../study";
import { intakePatients, receiveTubeInDemo, usualGap, type ClientIntake, type TubeInput, type TubeResult } from "../study-intake";
import { createAdminClient } from "../supabase/server";
import { readDemoState, readDemoStudies, writeDemoStudies } from "./demo-store";

// "Receive a tube" (0045, 0047) for /receive: a client's tube, no study. Live mode reads admin.order, patient and visit
// through the signed-in user's client (RLS applies) and writes only through admin.receive_tube; demo mode keeps this
// browser's records in the demo store (seeded with the synthetic studies), as data/studies.ts does.
const live = () => !getEnvironment().mock;
const RECENT_ORDERS = 30;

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

// The client's recent live orders (newest first, for "Arrived with order") and its patients with their tubes' days.
export async function getClientIntake(client: { id: string; name: string }): Promise<ClientIntake> {
  if (live()) {
    const db = await adminDb();
    const [orders, patients] = await Promise.all([
      db.from("order").select("code, title").eq("client_id", client.id).is("archived_at", null).order("order_number", { ascending: false }).limit(RECENT_ORDERS),
      db.from("patient").select("id, code").eq("client_id", client.id).is("archived_at", null),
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
      client, patients: list, usualGap: usualGap(list),
      orders: ((orders.data ?? []) as { code: string; title: string | null }[]).map(row => ({ code: row.code, title: row.title ?? "" })),
    };
  }
  const state = await demoStudyState();
  const orders = applyDemoState(demoOrders, await readDemoState())
    .filter(order => order.clientId === client.id)
    .sort((a, b) => b.code.localeCompare(a.code))
    .slice(0, RECENT_ORDERS)
    .map(order => ({ code: order.code, title: order.description }));
  const list = intakePatients(state.patients.filter(patient => patient.clientId === client.id), state.visits);
  return { client, orders, patients: list, usualGap: usualGap(list) };
}

// admin.receive_tube: the client's patient (created if new) and the visit for that day, or a pending visit (day null).
export async function receiveTube(clientId: string, input: TubeInput): Promise<TubeResult> {
  if (live()) {
    const db = await adminDb();
    let orderId: string | null = null;
    if (input.orderCode) {
      const order = await db.from("order").select("id").eq("code", input.orderCode).eq("client_id", clientId).maybeSingle();
      if (order.error) throw refusal(order.error);
      if (!order.data) throw new DataError(`Order ${input.orderCode} is not an order of this client.`);
      orderId = (order.data as { id: string }).id;
    }
    const { data, error } = await db.rpc("receive_tube", { p_client_id: clientId, p_code: input.patient, p_day: input.day, p_order_id: orderId });
    if (error) throw refusal(error);
    const row = data as { patient_created: boolean; visit_created: boolean };
    return { patient: input.patient, day: input.day, patientCreated: row.patient_created, visitCreated: row.visit_created };
  }
  const state = await demoStudyState();
  if (input.orderCode && !applyDemoState(demoOrders, await readDemoState()).some(order => order.code === input.orderCode && order.clientId === clientId)) {
    throw new DataError(`Order ${input.orderCode} is not an order of this client.`);
  }
  const { state: next, result } = receiveTubeInDemo(state, clientId, input, () => crypto.randomUUID());
  await writeDemoStudies(next);
  return result;
}
