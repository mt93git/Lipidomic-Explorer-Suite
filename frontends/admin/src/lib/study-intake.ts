// "Receive a tube" (0045): the tube carries only the patient ID; the lab picks the study day at the confirm step, or
// "Day pending". On Confirm the patient is created in the study if new (pending_clinical) and the visit (the mother
// sample) for that day, as admin.receive_tube does. Pure functions; the data layer is data/study-intake.ts.
import type { DemoStudyState, Patient, Visit } from "./study";

// A patient of the study with the days of its dated visits, and its pending ones.
export type IntakePatient = { code: string; days: number[]; pending: number };
export type IntakeOrder = { code: string; title: string };
export type StudyIntake = { study: { id: string; clientId: string; code: string; title: string }; orders: IntakeOrder[]; patients: IntakePatient[]; usualGap: number | null };
export type TubeInput = { patient: string; day: number | null; orderCode: string | null };
export type TubeResult = { patient: string; day: number | null; patientCreated: boolean; visitCreated: boolean };

// The study's usual gap between two draws of a patient: the most frequent difference between consecutive dated visits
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

// The day the confirm step suggests: the patient's last visit day plus the usual gap; empty for a new patient, a
// patient without a dated visit, or a study without a usual gap yet.
export function suggestDay(code: string, patients: readonly IntakePatient[], gap: number | null): { day: number | null; note: string } {
  const patient = patients.find(item => item.code.toLowerCase() === code.toLowerCase());
  if (!patient) return { day: null, note: "New patient in this study: enter the day of this draw." };
  if (!patient.days.length) return { day: null, note: "This patient has no visit with a day yet: enter the day of this draw." };
  const last = Math.max(...patient.days);
  if (gap === null) return { day: null, note: `Last visit: day ${last}. The study has no usual gap yet: enter the day.` };
  return { day: last + gap, note: `Suggested: last visit day ${last} + the study's usual gap of ${gap} ${gap === 1 ? "day" : "days"}.` };
}

// The intake's view of a study's patients and visits.
export function intakePatients(patients: readonly Pick<Patient, "id" | "code">[], visits: readonly Pick<Visit, "patientId" | "day">[]): IntakePatient[] {
  return patients.map(patient => {
    const own = visits.filter(visit => visit.patientId === patient.id);
    return { code: patient.code, days: own.flatMap(visit => visit.day === null ? [] : [visit.day]), pending: own.filter(visit => visit.day === null).length };
  }).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

// admin.receive_tube over the demo's records: the same patient (case-insensitive), a dated draw reused, a pending
// visit added each time.
export function receiveTubeInDemo(state: DemoStudyState, studyId: string, input: TubeInput, nextId: () => string): { state: DemoStudyState; result: TubeResult } {
  const patients = [...state.patients];
  const visits = [...state.visits];
  let patient = patients.find(item => item.studyId === studyId && item.code.toLowerCase() === input.patient.toLowerCase());
  const patientCreated = !patient;
  if (!patient) {
    patient = { id: nextId(), studyId, code: input.patient, status: "pending_clinical", diseaseCategory: null };
    patients.push(patient);
  }
  const existing = input.day === null ? undefined : visits.find(visit => visit.patientId === patient.id && visit.day === input.day);
  if (!existing) visits.push({ id: nextId(), patientId: patient.id, day: input.day, label: null, orderCode: input.orderCode });
  return {
    state: { ...state, patients, visits },
    result: { patient: patient.code, day: input.day, patientCreated, visitCreated: !existing },
  };
}

// "Yale-012 · new patient · visit day 14 created" for the page after Confirm.
export function tubeMessage(result: TubeResult): string {
  const visit = result.day === null ? "visit with day pending created" : result.visitCreated ? `visit day ${result.day} created` : `visit day ${result.day} already there (same draw)`;
  return `${result.patient}${result.patientCreated ? " · new patient (pending clinical data)" : ""} · ${visit}`;
}
