import type { Metadata } from "next";
import { LipidomicsWaitingList } from "@/components/lipidomics-waiting";
import { PipelineOverview } from "@/components/pipeline-overview";
import { requireWorkspace } from "@/lib/session";
import { listLipidomicsWithoutSample } from "@/lib/data/lipidomics-requests";
import { checkResultsMissing } from "@/lib/data/notifications";
import { listClients, listOrders } from "@/lib/data/orders";

export const metadata: Metadata = { title: "Pipeline" };

// Filters live in the URL (client, stage, focus, panel, owner, q, group); the client component parses them.
// Live mode reads the orders and clients through the signed-in user's token (RLS); demo mode uses the examples.
// ?declined=ORD059 after the lab declines a client request (the order is archived and leaves the board).
// Opening the board also runs the "No results TXT N days after acquisition" check (at most every 10 minutes per server,
// after the response; data/notifications.ts), besides the hourly timer (POST /api/cron/results-missing).
// Below the board, the lab-only list of tubes requested for Lipidomics with no sample yet (risk 17).
export default async function PipelinePage({ searchParams }: { searchParams: Promise<{ declined?: string }> }) {
  await requireWorkspace("staff");
  checkResultsMissing();
  const { declined } = await searchParams;
  // Risk 17: the tubes requested for Lipidomics with no sample yet (lab-only, read with this lab person's token). A
  // failed read shows a note under the board, never breaks it.
  const clientsRead = listClients();
  const [orders, clients, waiting] = await Promise.all([listOrders(), clientsRead, clientsRead.then(listLipidomicsWithoutSample).catch((error: unknown) => {
    console.error(`[pipeline] lipidomics requests: not read (${error instanceof Error ? error.message : error})`);
    return null;
  })]);
  return <>
    <PipelineOverview orders={orders} clients={clients} audience="staff" today={new Date().toISOString()}
      declined={declined && /^ORD\d{3,}$/.test(declined) ? declined : null} />
    <LipidomicsWaitingList rows={waiting} />
  </>;
}
