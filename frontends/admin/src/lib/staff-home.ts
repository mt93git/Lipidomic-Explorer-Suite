import type { LabPrepareVersion } from "./data/lab-prepares";
import type { NexoPrepared } from "./data/nexo-prepared";
import type { AwaitingCheckin } from "./data/shipment-checkin";
import type { Client, Order } from "./models";
import { requestNotice } from "./order-request";
import { dayWithin, emptyFilters, focusCounts, receivedWithin, releasedWithin } from "./pipeline-filters";
import { labPrepareLink, versionTurn, type DatasetStatus, type LabPerson, type ReleasePolicy, type SignatureLike } from "./release";
import { plural } from "./samples";
import { dayPending } from "./study-intake";
import { patientHref } from "./study-view";

// La portada del personal del laboratorio (A3-16, auditoría del 2026-12-04): qué espera a quien entra y qué llegó esta
// semana, con cuentas que la aplicación ya lee (Pipeline, Receive shipment, Release, los tubos de cada cliente). No
// guarda nada ni añade consultas nuevas a la base.

// A3-14: una versión espera la firma de esta persona cuando su página ofrece "Sign" con la misma regla (versionTurn):
// construida, no descartada, la persona firma según la política, aún no firmó y la política no está cumplida. En el
// demo (demoActors) cuenta si alguna persona de ejemplo puede firmar, una vez por versión, como los botones Sign.
export function waitingForSignature<T extends { status: DatasetStatus; signatures: SignatureLike[]; archivedAt?: string | null }>(
  datasets: T[], policy: ReleasePolicy, people: LabPerson[], me: LabPerson | null, demoActors: LabPerson[] | null = null): T[] {
  return datasets.filter(dataset => versionTurn({ status: dataset.status, archivedAt: dataset.archivedAt, policy, signatures: dataset.signatures, people, me, demoActors }).turn.action === "sign");
}
export type SignatureWaiting = { id: string; orderCode: string; version: number; clientName: string };

// Lo que leen las fuentes de la portada; null cuando una lectura falló (sus líneas no salen y la página lo dice). Cada
// fuente se lee aparte (revisión u20); los tubos, cliente por cliente: uno que falla esconde solo los números de ese cliente.
// Los envíos sin check-in son los de Receive shipment (data/shipment-checkin.ts; solo el tipo).
export type CheckinWaiting = AwaitingCheckin;
export type ClientTubes = { client: { id: string; name: string }; draws: { visitId: string; code: string; day: number | null; receivedOn: string | null }[] | null };
// prepare (W4d, F1; review ASTR1): the versions a client opens only after the lab prepares them in Nexo (listLabPrepares)
// and which of them Nexo Collab already has a project for (preparedInNexo: null when it could not answer); null when
// the versions could not be read, absent when not asked for.
export type LabPrepareRead = { versions: LabPrepareVersion[]; prepared: NexoPrepared | null };
export type StaffHomeInput = {
  orders: Order[] | null; clients: Client[]; now: Date;
  checkins: CheckinWaiting[] | null; signatures: SignatureWaiting[] | null; tubes: ClientTubes[];
  prepare?: LabPrepareRead | null;
};
export type WaitingLine = { key: "requests" | "checkin" | "signatures" | "prepare" | "day-pending" | "ready"; count: number; label: string; href: string; detail: string | null };
export type WeekRow = { client: { id: string; name: string; color?: string }; received: number; tubes: number; released: number };
export type StaffHomeData = { waiting: WaitingLine[]; week: WeekRow[]; unread: string[] };

export function staffHome({ orders, clients, now, checkins, signatures, tubes, prepare }: StaffHomeInput): StaffHomeData {
  const clientName = (id: string) => clients.find(client => client.id === id)?.name ?? "Client";
  const waiting: WaitingLine[] = [];
  // Las mismas peticiones que el aviso del Pipeline, la más antigua primero.
  const requests = orders && requestNotice(orders, clients);
  if (orders && requests) {
    const first = orders.find(order => order.code === requests.first);
    waiting.push({ key: "requests", count: requests.count, label: plural(requests.count, "client request") + " to answer", href: `/orders/${requests.first}`, detail: `${requests.first} · ${clientName(first?.clientId ?? "")}` });
  }
  // Receive shipment las lista de la más nueva a la más antigua; la línea abre la que más lleva esperando.
  if (checkins?.length) {
    const oldest = [...checkins].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))[0];
    waiting.push({ key: "checkin", count: checkins.length, label: `${plural(checkins.length, "shipment")} to check in`,
      href: `/receive-shipment?order=${encodeURIComponent(oldest.orderCode)}&shipment=${encodeURIComponent(oldest.shipmentId)}`,
      detail: `${checkins.length > 1 ? "Oldest: " : ""}${oldest.orderCode} · ${oldest.clientName}` });
  }
  if (signatures?.length) {
    const first = signatures[0];
    waiting.push({ key: "signatures", count: signatures.length, label: `${plural(signatures.length, "version")} waiting for your signature`,
      href: `/release/${encodeURIComponent(first.id)}`, detail: `${first.orderCode} v${first.version} · ${first.clientName}` });
  }
  // W4d (F1), review ASTR1: each version a client opens only after the lab prepares it in Nexo, one line each to its
  // Release page (with its Prepare in Nexo link), the longest waiting first, until Nexo Collab has prepared it for the
  // client. Second review (ASTR1-D): a version Nexo could not answer for (no address configured, a failed or late
  // answer) stays listed, however old, and says it is not confirmed.
  const unknown = (id: string) => !(prepare?.prepared instanceof Map) || (prepare.prepared.get(id) ?? "unknown") === "unknown";
  const toPrepare = (prepare?.versions ?? []).filter(item => labPrepareLink(item.datasetId, { nexoAccess: true, membersPrepare: false }) &&
    !(prepare?.prepared instanceof Map && prepare.prepared.get(item.datasetId) === "prepared"))
    .sort((a, b) => (a.releasedAt ?? "").localeCompare(b.releasedAt ?? ""));
  for (const item of toPrepare) waiting.push({ key: "prepare", count: 1, label: `Prepare ${item.orderCode} v${item.version} in Nexo before the client opens it`,
    href: `/release/${encodeURIComponent(item.datasetId)}`, detail: unknown(item.datasetId) ? `${item.clientName} · not confirmed in Nexo` : item.clientName });
  // La línea abre al paciente en ese tubo (#visit-<id>), como la página de la muestra. A3-18: el tubo de un donante no
  // tiene día y no cuenta como pendiente.
  const pending = tubes.flatMap(item => (item.draws ?? []).filter(draw => dayPending(draw.code, draw.day)).map(draw => ({ client: item.client, code: draw.code, visitId: draw.visitId })));
  if (pending.length) {
    const first = pending[0];
    waiting.push({ key: "day-pending", count: pending.length, label: `${plural(pending.length, "tube")} with day pending`,
      href: `${patientHref(first.client.id, first.code)}#visit-${encodeURIComponent(first.visitId)}`, detail: `${first.code} · ${first.client.name}` });
  }
  // El mismo número que la tarjeta "Ready to advance" del Pipeline, sin filtros.
  const ready = orders ? focusCounts(orders, emptyFilters, now).ready : 0;
  if (ready) waiting.push({ key: "ready", count: ready, label: `${plural(ready, "order")} ready to advance`, href: "/pipeline?focus=ready", detail: null });

  const week = clients.map((client): WeekRow => ({
    client: { id: client.id, name: client.name, color: client.color },
    received: (orders ?? []).filter(order => order.clientId === client.id && receivedWithin(order, now)).length,
    tubes: tubes.filter(item => item.client.id === client.id).flatMap(item => item.draws ?? []).filter(draw => draw.receivedOn && dayWithin(draw.receivedOn, now)).length,
    released: (orders ?? []).filter(order => order.clientId === client.id && releasedWithin(order, now)).length,
  })).filter(row => row.received || row.tubes || row.released);

  const unread = [orders === null ? "orders" : null, checkins === null ? "shipments to check in" : null, signatures === null ? "versions waiting for your signature" : null,
    prepare === null ? "datasets to prepare in Nexo" : prepare && prepare.prepared !== "unconfigured" && toPrepare.some(item => unknown(item.datasetId)) ? "which datasets the lab already prepared in Nexo" : null,
    ...tubes.filter(item => item.draws === null).map(item => `tubes of ${item.client.name}`)]
    .filter((item): item is string => item !== null);
  return { waiting, week, unread };
}

// "2 orders received · 3 tubes received · 1 dataset released", sin las partes en cero.
export function weekSummary(row: WeekRow): string {
  return [row.received ? `${plural(row.received, "order")} received` : null, row.tubes ? `${plural(row.tubes, "tube")} received` : null,
    row.released ? `${plural(row.released, "dataset")} released` : null].filter(Boolean).join(" · ");
}
