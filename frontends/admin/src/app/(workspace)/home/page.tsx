import type { Metadata } from "next";
import { labPrepareRead } from "@/lib/data/nexo-prepared";
import { listClients, listOrders } from "@/lib/data/orders";
import { listSignaturesWaiting } from "@/lib/data/release";
import { RELEASE_COUNT_DEADLINE_MS, withDeadline } from "@/lib/deadline";
import { listAwaitingCheckin } from "@/lib/data/shipment-checkin";
import { getRecentTubes } from "@/lib/data/study-intake";
import { labToday } from "@/lib/lab-time";
import { WEEK_MS } from "@/lib/pipeline-filters";
import { requireWorkspace } from "@/lib/session";
import { staffHome, type StaffHomeData } from "@/lib/staff-home";
import { StaffHome } from "./staff-home";

export const metadata: Metadata = { title: "Home" };

// La portada del personal (A3-16, auditoría del 2026-12-04). Lee solo funciones que ya existen: los pedidos y clientes
// del Pipeline, los envíos sin check-in de Receive shipment, las versiones por firmar de Release (la misma lectura que la
// cuenta del menú) y, por cliente, sus tubos de día pendiente o recibidos en los últimos 7 días. Revisión u20: cada
// fuente se lee y se captura aparte; una que falla deja fuera solo sus líneas y la página lo dice. Sin la lista de
// clientes, la de la sesión (los mismos clientes legibles) nombra las filas.
// En el demo, ?example=quiet muestra el estado sin nada pendiente (los pedidos de ejemplo siempre tienen algo que hacer).
export default async function HomePage({ searchParams }: { searchParams: Promise<{ example?: string }> }) {
  const session = await requireWorkspace("staff");
  const { example } = await searchParams;
  if (session.mock && example === "quiet") return <StaffHome data={{ waiting: [], week: [], unread: [] } satisfies StaffHomeData} />;
  const now = new Date();
  const since = labToday(new Date(now.getTime() - WEEK_MS));
  const [orders, clients, checkins, signatures, tubes, prepare] = await Promise.all([
    listOrders().catch(() => null), listClients().catch(() => null),
    listAwaitingCheckin().catch(() => null),
    // Con el mismo plazo que el menú: una cuenta lenta se lee como no leída, nunca retiene la portada.
    withDeadline(listSignaturesWaiting(), RELEASE_COUNT_DEADLINE_MS),
    Promise.all(session.clients.map(async client => ({ client: { id: client.id, name: client.name }, draws: await getRecentTubes(client, since).catch(() => null) }))),
    // W4d (F1), review ASTR1-5: the versions to prepare in Nexo before the client opens them, and Nexo's own answer,
    // within one deadline (second review, ASTR13: data/nexo-prepared.ts).
    labPrepareRead(),
  ]);
  return <StaffHome data={staffHome({ orders, clients: clients ?? session.clients, now, checkins, signatures, tubes, prepare })} />;
}

