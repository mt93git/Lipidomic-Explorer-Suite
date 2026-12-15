// "Edit label" on a registered tube (0095, admin.edit_tube_label; the project owner, 2026-12-15): its day, reception
// date and conditions, and its patient's name (the whole patient: every tube's label changes; lab Owner or Admin). Only
// what changed is sent, so a page opened earlier never writes back an old value. Pure: the form, the action, the data
// layer (data/studies.ts) and the tests share it.
import { isCalendarDate, refusesPatientCode } from "./atlas-file-name";
import { CORRECTION_NEEDS_DATE } from "./atlas-request";
import { patientCodeKey, personKey, standardName } from "./sample-label";
import { DataError } from "./samples";
import type { Patient, Visit } from "./study";
import { patientKind } from "./study-intake";
import { conditionPieces, conditionsText, readConditions } from "./tube-conditions";
import { DAY_INVALID, DONOR_NO_DAY, parseDay, TOKEN_DAY_RANGE } from "./visit-fix";

export const NOTHING_CHANGED = "Nothing changed on this label";
export const NAME_INVALID = "A patient ID is letters and a number, like Yale-012";
export const NAME_RECORD_NUMBER = "Use a patient pseudonym without a medical record number";
export const RENAME_ROLE = "Only a lab Owner or Admin can rename a patient.";
export const KIND_CHANGE = "A patient cannot become a donor by editing a label";
export const nameTaken = (code: string) => `Another patient of this client is already called ${code}`;
export const labelDayTaken = (day: number) => `This patient already has a tube of day ${day}`;

// The fields as typed; one that is absent did not change.
export type LabelFields = { code?: string; day?: string; receivedOn?: string; conditions?: string };
export type LabelEdit = { code?: string; day?: number; receivedOn?: string; conditions?: string[] };

export function readLabelEdit(fields: LabelFields): { ok: true; edit: LabelEdit } | { ok: false; error: string } {
  const edit: LabelEdit = {};
  if (fields.code !== undefined) {
    if (refusesPatientCode(fields.code)) return { ok: false, error: NAME_RECORD_NUMBER };
    const code = standardName(fields.code)?.code;
    if (!code || code.length > 80) return { ok: false, error: NAME_INVALID };
    edit.code = code;
  }
  if (fields.day !== undefined) {
    const day = parseDay(fields.day);
    if (day === null) return { ok: false, error: DAY_INVALID };
    edit.day = day;
  }
  if (fields.receivedOn !== undefined) {
    const date = fields.receivedOn.trim();
    if (!date) return { ok: false, error: CORRECTION_NEEDS_DATE };
    if (!isCalendarDate(date)) return { ok: false, error: "Enter the reception date as a calendar date." };
    edit.receivedOn = date;
  }
  if (fields.conditions !== undefined) {
    const read = readConditions(conditionsText(conditionPieces(fields.conditions)));
    if (!read.ok) return read;
    edit.conditions = read.conditions;
  }
  return Object.keys(edit).length ? { ok: true, edit } : { ok: false, error: NOTHING_CHANGED };
}

// admin.edit_tube_label over the demo's records, with the same refusals.
export function editDemoLabel(patients: readonly Patient[], visits: readonly Visit[], visitId: string, edit: LabelEdit): { patients: Patient[]; visits: Visit[] } {
  const visit = visits.find(item => item.id === visitId);
  const patient = visit && patients.find(item => item.id === visit.patientId);
  if (!visit || !patient) throw new DataError("That visit is not a visit of this patient.");
  const { code, day } = edit;
  if (code !== undefined && code !== patient.code) {
    // 0097: a donor registered by mistake becomes a patient; never the other way (a donor's tube has no day).
    if (patientKind(code) === "donor" && patientKind(patient.code) !== "donor") throw new DataError(KIND_CHANGE);
    if (patients.some(other => other.id !== patient.id && other.clientId === patient.clientId
      && (personKey(other.code) === personKey(code) || patientCodeKey(other.code) === patientCodeKey(code)))) throw new DataError(nameTaken(code));
  }
  if (day !== undefined && day !== visit.day) {
    if (patientKind(code ?? patient.code) === "donor") throw new DataError(DONOR_NO_DAY);
    if (visit.tubeToken && (day < 0 || day > 999)) throw new DataError(TOKEN_DAY_RANGE);
    if (visits.some(other => other.id !== visit.id && other.patientId === visit.patientId && other.day === day)) throw new DataError(labelDayTaken(day));
  }
  return {
    patients: patients.map(item => item.id === patient.id ? { ...item, code: code ?? item.code } : item),
    visits: visits.map(item => item.id !== visitId ? item : { ...item, day: day ?? item.day, label: day !== undefined && day !== item.day ? null : item.label,
      receivedOn: edit.receivedOn ?? item.receivedOn, conditions: edit.conditions ?? item.conditions }),
  };
}
