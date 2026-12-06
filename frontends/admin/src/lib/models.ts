export type View = "staff" | "client";
export type GateStatus = "ok" | "fail" | "pending";
export type Client = { id: string; name: string; color: string; role?: string };
export type AppSession = {
  userId: string;
  displayName: string;
  role: string;
  view: View;
  mock: boolean;
  clients: Client[];
  // Client users with several memberships pick one; lab staff work across all clients and never select one.
  selectedClient: Client | null;
  // A3-12 (auditoría 2026-12-04): un Member del lab (admin.lab_staff, rol member), usuario de vista cliente que es del lab.
  labMember?: true;
};
// A3-12: lo que lee un Member del lab sin acceso a ningún cliente donde irían los pedidos de un cliente.
export const LAB_MEMBER_NO_ACCESS = "Your lab account has no client access yet. A lab Owner gives it in People.";
export type Gate = { label: string; status: GateStatus };
export type HistoryEvent = { date: string; title: string; actor: string };
export type Order = {
  code: string;
  clientId: string;
  description: string;
  stage: number;
  sampleCount: number;
  completedSamples: number;
  sampleType: string;
  panel: string;
  due: string;
  received: string;
  // A3-09 (revisión u20): el instante de esa llegada (received_at del envío, ISO 8601), para la misma ventana de 7 × 24 h
  // que Released; ausente en un pedido de ejemplo sembrado solo con su día.
  receivedAt?: string;
  owner: string;
  // Batch code (B2026-031). Orders from different clients sharing a batch form a mixed batch.
  batch?: string;
  gates: Gate[];
  history: HistoryEvent[];
  // The order reached Released (a stage never moves back). Whether a version is still available: `retired`.
  released?: boolean;
  // Instant of the second signature as an ISO 8601 timestamp with offset (2026-11-05T16:20:00-05:00); only
  // while a released version is current.
  releasedAt?: string;
  // Released, but no version is current any more: the last released version was withdrawn (or superseded).
  retired?: Retirement;
  // admin.dataset.id of the released, current version (what Open in Nexo opens); absent when none is current.
  currentDatasetId?: string;
  // A client's order request (0019) and the lab's answer. Absent for an order the lab opened: accepted from the start.
  request?: OrderRequest;
  // The newest confirmed receipt of a shipment (tube check-in, 0032): missing and damaged tubes and the lab's
  // discrepancy note, which the client reads on their order. Absent until a receipt is confirmed.
  receipt?: ShipmentReceipt;
};
export type ShipmentReceipt = { confirmedAt: string; note: string | null; missing: number; damaged: number };
// pending: the client asked and the lab has not answered (no shipment can be received); declined: archived with the
// lab's reason, which the client reads. panelId: the panel as the client chose it (null: "let the lab advise").
export type OrderRequest = {
  status: "pending" | "accepted" | "declined";
  requestedAt: string;
  requestedBy: string;
  notes: string | null;
  billingRef: string | null;
  panelId: string | null;
  reviewedAt: string | null;
  reason: string | null;
};
export type Retirement = { version: number; status: "withdrawn" | "superseded"; reason: string; at: string };

// Ten working states; Released is the terminal outcome of the tenth gate.
export const stages = ["Request", "Received", "Registered", "Extracted", "In batch", "Sequence exported", "Acquired", "Processed", "QC reviewed", "Excel built"] as const;
// A3-20 (auditoría 2026-12-04): ninguna función ni pantalla lleva un pedido a 'extracted' (de Registered pasa a In batch al
// guardar un lote). El tablero y el stepper lo funden con Registered; la lista guardada (stages, sus índices) no cambia.
const EXTRACTED = stages.indexOf("Extracted");
const REGISTERED = stages.indexOf("Registered");
// La etapa en la que se muestra un pedido: uno guardado en Extracted (antiguo) se muestra en Registered.
export const shownStage = (stage: number) => stage === EXTRACTED ? REGISTERED : stage;
// Las etapas que muestran el tablero y el stepper, cada una con su índice guardado: nueve, sin Extracted.
export const shownStages = stages.flatMap((label, index) => index === EXTRACTED ? [] : [{ label, index }]);
// El número de dos cifras de una etapa como lo muestra el tablero (su lugar sin Extracted, desde 01); Released, que no es
// columna del tablero, va después de la última (revisión u20: Release y QC review numeran igual que el tablero).
export function stageNumber(stage: number): string {
  const position = shownStages.findIndex(item => item.index === shownStage(stage));
  return String((position === -1 ? shownStages.length : position) + 1).padStart(2, "0");
}

export function gateStatus(gates: Gate[]): GateStatus {
  if (gates.some(gate => gate.status === "fail")) return "fail";
  if (!gates.length || gates.some(gate => gate.status === "pending")) return "pending";
  return "ok";
}
