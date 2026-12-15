// "Move to another client" on the patient page (0096, admin.move_patient_to_client; the project owner, 2026-12-15): a
// patient registered under the wrong client moves to another one with all of their tubes. Pure: the sentences the form
// and the action share, and the demo's move.
import { patientCodeKey, personKey } from "./sample-label";
import { DataError } from "./samples";
import type { DemoStudyState } from "./study";

export const MOVE_ROLE = "Only a lab Owner or Admin can move a patient to another client.";
export const MOVE_CHOOSE = "Choose the client that takes this patient.";
export const MOVE_CONFIRM = "Confirm the move first.";
export const MOVE_SAMPLES = "This patient has samples in this client's orders: a patient with samples cannot move to another client";
export const moveTaken = (code: string) => `The other client already has a patient called ${code}: rename one of them first (Edit label)`;

// admin.move_patient_to_client over the demo's records: its tubes follow, detached from the old client's orders.
export function moveDemoPatient(state: DemoStudyState, clientId: string, code: string, to: string): DemoStudyState {
  const patient = state.patients.find(item => item.clientId === clientId && item.code.toLowerCase() === code.trim().toLowerCase());
  if (!patient) throw new DataError("This patient was not found for this client.");
  const tubes = new Set(state.visits.filter(item => item.patientId === patient.id).map(item => item.id));
  if (Object.values(state.sampleVisit).some(visit => tubes.has(visit))) throw new DataError(MOVE_SAMPLES);
  if (state.patients.some(other => other.clientId === to
    && (personKey(other.code) === personKey(patient.code) || patientCodeKey(other.code) === patientCodeKey(patient.code)))) throw new DataError(moveTaken(patient.code));
  return { ...state, patients: state.patients.map(item => item === patient ? { ...item, clientId: to } : item),
    visits: state.visits.map(item => tubes.has(item.id) ? { ...item, orderCode: null } : item) };
}
