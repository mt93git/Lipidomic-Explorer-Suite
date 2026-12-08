"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { DataError, getRegistryOrder, registerSamples } from "@/lib/data/samples";
import { assignOrderVisits } from "@/lib/data/studies";
import { encodeAtlasSkips } from "@/lib/atlas-matrix";
import { visitCounts } from "@/lib/study";
import { normalizeSampleInputs, registryClosedProblem, sampleListProblem, type SampleInput } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

export type RegisterSamplesPayload = { orderId: string; orderCode: string; shipmentId: string | null; samples: SampleInput[] };
export type RegisterSamplesState = { error?: string };

// Saves the grid all at once. The list is re-checked here (nothing from the browser is trusted), the
// database checks it again, and on success the registry page reopens showing the generated codes. When the order is
// in a follow-up study (0043) its samples are then linked to their patients' visits and the page shows the counts; the
// samples are saved either way, so a refused link only leaves the counts out.
export async function registerSamplesAction(_previous: RegisterSamplesState, payload: RegisterSamplesPayload): Promise<RegisterSamplesState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const orderId = typeof payload?.orderId === "string" ? payload.orderId : "";
  const orderCode = typeof payload?.orderCode === "string" && /^ORD\d{3,}$/.test(payload.orderCode) ? payload.orderCode : "";
  const shipmentId = typeof payload?.shipmentId === "string" && payload.shipmentId ? payload.shipmentId : null;
  if (!orderId || !orderCode) return { error: "Choose an order before registering samples." };
  const samples = normalizeSampleInputs(payload?.samples);
  const problem = sampleListProblem(samples);
  if (problem) return { error: problem };
  let saved: SampleInput[];
  try {
    const detail = await getRegistryOrder(orderCode);
    if (!detail || detail.order.id !== orderId) return { error: `Order ${orderCode} was not found.` };
    const closed = registryClosedProblem(detail.order.code, detail.order.stage); // the page may be stale
    if (closed) return { error: closed };
    const registered = sampleListProblem(samples, detail.samples.map(sample => sample.full_name));
    if (registered) return { error: registered };
    saved = await registerSamples({ orderId, shipmentId, samples });
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  // The samples are saved: whatever the link or the automatic Atlas path does now (a refusal or any other failure) is
  // said on the page beside them, never instead of them (review A13).
  let linked = "";
  try {
    const report = await assignOrderVisits(orderCode);
    const counts = report && visitCounts(report);
    if (counts) linked = `&linked=${counts.linked}&visits=${counts.visits}&noday=${counts.withoutDay}&nopatient=${counts.withoutPatient}`;
    // 0051: why the automatic path did not request a live neutrophil sample's visit for the Atlas, or that it could not run.
    if (report?.atlasSkipped?.length) linked += `&atlasskip=${encodeURIComponent(encodeAtlasSkips(report.atlasSkipped))}`;
    if (report?.atlasFailed) linked += "&atlasfail=1";
    // 0066: samples whose link the database refused (the others are linked); the order page lists them with why.
    if (report?.refused?.length) linked += `&refused=${report.refused.length}`;
  } catch {
    linked = "&linkfail=1";
  }
  return redirectAfterAction(`/sample-registry?order=${orderCode}&saved=${saved.length}${linked}`);
}
