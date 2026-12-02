import { notFound } from "next/navigation";
import { requireWorkspace } from "@/lib/session";
import { getOrder, listPanels } from "@/lib/data/orders";
import { getClientOrder } from "@/lib/data/client-orders";
import { getClientContact, getShippingInstructions } from "@/lib/data/order-requests";
import { declined, stepOf } from "@/lib/client-portal";
import { isPending, mayRequestOrders } from "@/lib/order-request";
import { OrderDetail } from "@/components/order-detail";
import { ClientOrderDetail } from "@/components/client-order-detail";
import { LabDeliverables } from "@/components/deliverables";
import { listClientDeliverables, listOrderDeliverables } from "@/lib/data/deliverables";
import { clientNexoAccess } from "@/lib/data/clients";
import { getOrderStudy, getStudyOverview } from "@/lib/data/studies";
import { orderAtlasLines } from "@/lib/study-view";
import { OrderStudyLine } from "@/components/order-study";

// Lab staff open any order with the lab's detail; a client request still waiting gets the accept/decline panel instead
// of the next gate. A client user gets the client view (six steps, no gate checks, batches or staff names) and opens
// only orders of their selected client (or of their memberships). In live mode RLS already hides other clients'
// orders; the membership filter is the same rule for demo mode and a second guard. The lab's Deliverables section sits in
// the detail's left column, after the gate panel and before History.
export default async function OrderPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ answered?: string; deliverable?: string; added?: string }> }) {
  const session = await requireWorkspace("all");
  const { code } = await params;
  if (session.view === "client") {
    const reach = session.selectedClient ? [session.selectedClient] : session.clients;
    const order = await getClientOrder(code, reach.map(client => client.id));
    if (!order) notFound();
    const client = reach.find(item => item.id === order.clientId);
    // The shipping instructions matter only while the client has to ship (2 · Accepted).
    const shipping = order.review === "accepted" && stepOf(order) === 2 ? (await getShippingInstructions())?.text ?? null : null;
    // The lab's contact for clients (0023) matters while the request waits for the lab, or once it was declined.
    const contact = declined(order) || stepOf(order) === 1 ? (await getClientContact())?.text ?? null : null;
    // F4: the files the lab shows this client, and the lab's per-client Nexo switch.
    const [files, nexoAccess] = await Promise.all([listClientDeliverables(code, [order.clientId]), clientNexoAccess(order.clientId)]);
    return <ClientOrderDetail order={order} clientName={client?.name ?? "Your client"} example={session.mock} shipping={shipping} mayRequest={mayRequestOrders(client?.role)}
      files={files} nexoAccess={nexoAccess} contact={contact} />;
  }
  const found = await getOrder(code);
  if (!found) notFound();
  const panels = isPending(found.order) ? await listPanels() : [];
  const pending = isPending(found.order);
  // The follow-up study line (0043) once the request is accepted; a failed read leaves it out rather than the page.
  const [{ answered, deliverable, added }, files, study] = await Promise.all([searchParams, listOrderDeliverables(code), pending ? null : getOrderStudy(code).catch(() => null)]);
  // The order's samples going to the Behaviour Atlas (0044) with their Atlas codes, for "Copy Atlas codes".
  const overview = study?.study ? await getStudyOverview(study.study.code).catch(() => null) : null;
  const atlas = overview ? orderAtlasLines(overview, code) : [];
  return <OrderDetail order={found.order} client={found.client} audience={session.view} example={session.mock} panels={panels} accepted={answered === "accepted"}
    study={study && <OrderStudyLine code={code} value={study} atlas={atlas} added={added === "study"} />}>
    {(!pending || files.items.length > 0) && <LabDeliverables code={code} items={files.items} dataset={files.dataset} open={files.open} notice={deliverable} example={session.mock}
      released={Boolean(found.order.released)} />}
  </OrderDetail>;
}
