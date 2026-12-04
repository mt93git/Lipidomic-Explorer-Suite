// "Receive a tube" (0045, 0047): a tube of a CLIENT's patient carries only the patient ID; the lab picks the day at the
// confirm step, or "Day pending". No study is chosen: on Confirm the patient is created for the client if new
// (pending_clinical) and the visit (the mother sample) for that day, as admin.receive_tube does. The samples derived from
// the tube later go to orders of any of the client's studies. Pure functions; the data layer is data/study-intake.ts.
import { looksLikeRecordNumber } from "./atlas-file-name";
import { mergeDemoRequests, takenTokens, type Requester, type RequestInput } from "./atlas-request";
import { DataError, plural } from "./samples";
import { labToday } from "./lab-time";
import type { DemoStudyState, Patient, Visit } from "./study";

// admin.receive_tube's refusal of a record-number-like patient code (0050), word for word.
export const PATIENT_RECORD_NUMBER = "Use a patient pseudonym without a medical record number";

// A patient of the client with the days of its dated tubes, and its pending ones.
export type IntakePatient = { code: string; days: number[]; pending: number };
export type IntakeOrder = { code: string; title: string };
// requesters: who may ask for a tube of this client (lab staff and the client's live members, 0051).
export type ClientIntake = { client: { id: string; name: string }; orders: IntakeOrder[]; patients: IntakePatient[]; usualGap: number | null; requesters?: Requester[] };
// The requests of 0051 are optional: today's call (patient, day, order) keeps working.
export type TubeInput = { patient: string; day: number | null; orderCode: string | null } & Partial<RequestInput>;
// patient: the code as stored, read back after saving; null when it could not be read (the receipt then names no code,
// never the typed one: review round 2, A4). visitCreated false: a second reception of the same
// draw (its reception date stays). token and issue: the visit's Atlas token, once it was requested for the Atlas (by
// this reception or an earlier one). storedCode and requestedFor: what the database stored, read back after saving;
// readBack false (and both null) when that read failed: the receipt then offers no file name (review A4, S4).
export type TubeResult = {
  patient: string | null; day: number | null; patientCreated: boolean; visitCreated: boolean;
  visitId?: string; receivedOn?: string | null; token?: string | null; issue?: string | null; requestedFor?: string[] | null;
  readBack?: boolean; storedCode?: string | null;
};

// The client's usual gap between two visits of a patient: the most frequent difference between consecutive dated visits
// (the smaller one on a tie), or null while no patient has two dated visits.
export function usualGap(patients: readonly IntakePatient[]): number | null {
  const counts = new Map<number, number>();
  for (const patient of patients) {
    const days = [...new Set(patient.days)].sort((a, b) => a - b);
    for (let i = 1; i < days.length; i++) counts.set(days[i] - days[i - 1], (counts.get(days[i] - days[i - 1]) ?? 0) + 1);
  }
  let best: [number, number] | null = null;
  for (const [gap, n] of counts) if (!best || n > best[1] || (n === best[1] && gap < best[0])) best = [gap, n];
  return best ? best[0] : null;
}

// The day the confirm step offers ("Use suggested: 21 (last visit 14 + usual gap 7)"): the patient's last visit day plus
// the usual gap; none for a new patient, a patient without a dated visit, or a client without a usual gap yet.
export function suggestDay(code: string, patients: readonly IntakePatient[], gap: number | null): { day: number | null; note: string } {
  const patient = patients.find(item => item.code.toLowerCase() === code.toLowerCase());
  if (!patient) return { day: null, note: "New patient for this client: enter the day of this visit." };
  if (!patient.days.length) return { day: null, note: "This patient has no visit with a day yet: enter the day of this visit." };
  const last = Math.max(...patient.days);
  if (gap === null) return { day: null, note: `Last visit: day ${last}. No usual gap yet: enter the day.` };
  return { day: last + gap, note: `(last visit ${last} + usual gap ${gap})` };
}

// The intake's view of a client's patients and visits.
export function intakePatients(patients: readonly Pick<Patient, "id" | "code">[], visits: readonly Pick<Visit, "patientId" | "day">[]): IntakePatient[] {
  return patients.map(patient => {
    const own = visits.filter(visit => visit.patientId === patient.id);
    return { code: patient.code, days: own.flatMap(visit => visit.day === null ? [] : [visit.day]), pending: own.filter(visit => visit.day === null).length };
  }).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

// A patient of the Patients page (U1, 2026-12-04): the side panel's days and tubes, and the clinical status.
export type RosterPatient = IntakePatient & { status: Patient["status"] };
export type ClientRoster = { client: { id: string; name: string }; patients: RosterPatient[] };
export function rosterPatients(patients: readonly Pick<Patient, "id" | "code" | "status">[], visits: readonly Pick<Visit, "patientId" | "day">[]): RosterPatient[] {
  const status = new Map(patients.map(patient => [patient.code, patient.status]));
  return intakePatients(patients, visits).map(patient => ({ ...patient, status: status.get(patient.code) ?? "pending_clinical" }));
}

// A patient's tubes as Receive a tube's side panel writes them: "Days 0, 14 · 3 tubes · 1 day pending", or "No tube yet".
export function tubeSummary(patient: IntakePatient): string {
  const tubes = patient.days.length + patient.pending;
  if (!tubes) return "No tube yet";
  return [patient.days.length ? `Days ${[...patient.days].sort((a, b) => a - b).join(", ")}` : null, plural(tubes, "tube"),
    patient.pending ? `${plural(patient.pending, "day")} pending` : null].filter(Boolean).join(" · ");
}

// admin.receive_tube over the demo's records: the same patient (case-insensitive), a dated draw reused, a pending draw
// reused on the same reception date; a new visit's reception date defaults to today in New York, a reused visit keeps
// its own. The reception's requests are merged into the visit (an Atlas request issues its token, or is refused).
export function receiveTubeInDemo(state: DemoStudyState, clientId: string, input: TubeInput, nextId: () => string,
  options: { today?: string; token?: () => string } = {}): { state: DemoStudyState; result: TubeResult } {
  // admin.receive_tube (0050) refuses a record-number-like code, with or without a request (review round 2, A24).
  if (looksLikeRecordNumber(input.patient)) throw new DataError(PATIENT_RECORD_NUMBER);
  const patients = [...state.patients];
  const visits = [...state.visits];
  let patient = patients.find(item => item.clientId === clientId && item.code.toLowerCase() === input.patient.toLowerCase());
  const patientCreated = !patient;
  if (!patient) {
    patient = { id: nextId(), clientId, code: input.patient, status: "pending_clinical", diseaseCategory: null };
    patients.push(patient);
  }
  const receivedOn = input.receivedOn ?? options.today ?? labToday();
  const index = visits.findIndex(visit => visit.patientId === patient.id
    && (input.day === null ? visit.day === null && visit.receivedOn === receivedOn : visit.day === input.day));
  const visitCreated = index < 0;
  const visit: Visit = visitCreated
    ? { id: nextId(), patientId: patient.id, day: input.day, label: null, orderCode: input.orderCode, receivedOn, requestedFor: [] }
    : visits[index];
  const merged = mergeDemoRequests(visit, patient.code,
    { requestedBy: input.requestedBy ?? null, requestedFor: input.requestedFor ?? [], partnerRecipient: input.partnerRecipient ?? null },
    { id: nextId, token: options.token, taken: takenTokens(visits.filter(other => other.id !== visit.id)) });
  if (visitCreated) visits.push(merged); else visits[index] = merged;
  return {
    state: { ...state, patients, visits },
    result: {
      patient: patient.code, day: input.day, patientCreated, visitCreated, visitId: merged.id, receivedOn: merged.receivedOn ?? null,
      token: merged.tubeToken ?? null, issue: merged.tubeIssue ?? null, requestedFor: merged.requestedFor ?? [], readBack: true, storedCode: patient.code,
    },
  };
}

// "Yale-012 · day pending" or "SYN-001 · day 21" for "Last recorded: …" after Confirm (the side panel shows a new patient);
// "Tube saved · day pending" when the stored code could not be read back.
export function tubeMessage(result: TubeResult): string {
  const visit = result.day === null ? "day pending" : `day ${result.day}${result.visitCreated ? "" : " (visit already there)"}`;
  return `${result.patient ?? "Tube saved"} · ${visit}`;
}
