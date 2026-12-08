// Risk 17 (2026-12-08): a tube's "Request for Lipidomics" (0055, admin.visit.requested_for) links no order or sample,
// and the request cannot be removed. This lab-only list on the Pipeline names the tubes requested for Lipidomics that no
// live sample comes from yet, so the lab can register one. Pure: the reads are in data/lipidomics-requests.ts.

export type RequestedTube = { id: string; patientId: string; day: number | null; receivedOn: string | null; requestedFor: readonly string[] | null | undefined; requestedAt: string | null };
export type TubePatient = { id: string; clientId: string; code: string };
export type LipidomicsWaiting = { visitId: string; clientId: string; clientName: string; patient: string; day: number | null; receivedOn: string | null; requestedAt: string | null };

export const isLipidomicsRequested = (requestedFor: readonly string[] | null | undefined) => Boolean(requestedFor?.includes("lipidomics"));

// The tubes requested for Lipidomics, of a live patient of an active client (clients: the active ones, as listClients
// gives them; an archived client's patient page answers 404, ASTR9), with no live sample (sampled: the visit ids some
// live sample points at). Oldest request first (a missing time last), then patient and day.
export function lipidomicsWithoutSample(tubes: readonly RequestedTube[], patients: readonly TubePatient[], sampled: ReadonlySet<string>,
  clients: readonly { id: string; name: string }[]): LipidomicsWaiting[] {
  const byId = new Map(patients.map(item => [item.id, item]));
  const names = new Map(clients.map(item => [item.id, item.name]));
  return tubes.flatMap(tube => {
    const patient = byId.get(tube.patientId);
    const clientName = patient && names.get(patient.clientId);
    if (!patient || clientName === undefined || !isLipidomicsRequested(tube.requestedFor) || sampled.has(tube.id)) return [];
    return [{ visitId: tube.id, clientId: patient.clientId, clientName, patient: patient.code, day: tube.day, receivedOn: tube.receivedOn, requestedAt: tube.requestedAt }];
  }).sort((a, b) => (a.requestedAt === null ? 1 : 0) - (b.requestedAt === null ? 1 : 0)
    || (a.requestedAt ?? "").localeCompare(b.requestedAt ?? "")
    || a.patient.localeCompare(b.patient)
    || (a.day ?? Number.MAX_SAFE_INTEGER) - (b.day ?? Number.MAX_SAFE_INTEGER));
}
