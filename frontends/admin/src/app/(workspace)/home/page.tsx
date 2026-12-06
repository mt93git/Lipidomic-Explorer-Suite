import type { Metadata } from "next";
import { listClients, listOrders } from "@/lib/data/orders";
import { listSignaturesWaiting } from "@/lib/data/release";
import { listAwaitingCheckin } from "@/lib/data/shipment-checkin";
import { getClientIntake } from "@/lib/data/study-intake";
import { requireWorkspace } from "@/lib/session";
import { staffHome, type StaffHomeData } from "@/lib/staff-home";
import { StaffHome } from "./staff-home";

export const metadata: Metadata = { title: "Home" };

// La portada del personal (A3-16, auditoría del 2026-12-04). Lee solo funciones que ya existen: los pedidos y clientes
// del Pipeline, los envíos sin check-in de Receive shipment, las versiones por firmar de Release y los tubos de cada
// cliente de Receive a tube (su día y su fecha de recepción). Una lectura que falla deja su línea fuera y la página lo dice.
// En el demo, ?example=quiet muestra el estado sin nada pendiente (los pedidos de ejemplo siempre tienen algo que hacer).
export default async function HomePage({ searchParams }: { searchParams: Promise<{ example?: string }> }) {
  const session = await requireWorkspace("staff");
  const { example } = await searchParams;
  if (session.mock && example === "quiet") return <StaffHome data={{ waiting: [], week: [], unread: [] } satisfies StaffHomeData} />;
  const [orders, clients, checkins, signatures, tubes] = await Promise.all([
    listOrders(), listClients(),
    listAwaitingCheckin().catch(() => null),
    listSignaturesWaiting().catch(() => null),
    Promise.all(session.clients.map(async client => ({ client: { id: client.id, name: client.name }, draws: (await getClientIntake(client)).draws ?? [] }))).catch(() => null),
  ]);
  return <StaffHome data={staffHome({ orders, clients, now: new Date(), checkins, signatures, tubes })} />;
}
