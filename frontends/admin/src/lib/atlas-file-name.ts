// The Behaviour Atlas bridge (docs/integration/admin-atlas-bridge.md, contract v1.6). Pure functions shared by
// "Receive a tube" and the patient page: the BRIDGE CODE (as admin.is_atlas_bridge_code, 0051), the Atlas label of a
// patient code (as admin.atlas_label, 0064), a record-number-like text (as admin.looks_like_mrn, 0050) and the movie's
// file name of point 6:
//   YYYYMMDD_<ID>_<assay>_<conditions>_<token>.nd2   (synthetic: 20990301_P91_Behaviour_Vehicle_TL0259_T-7K3QF.nd2)
// The name is offered only when the Atlas's reader would store the same patient; otherwise the page says why and shows
// only the token, which always ends the name. The name never carries the study day (a pending day changes nothing).

import { standardName } from "./sample-label";

export const ATLAS_TOKEN = /^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/;
export const ATLAS_ASSAYS = ["Behaviour", "Phago"] as const;
export type AtlasAssay = (typeof ATLAS_ASSAYS)[number];
export const ATLAS_MAX_ID = 40;

// admin.looks_like_mrn, counted as the Atlas counts it: seven decimal digits (any script, full-width included once NFKC
// has read them) with nothing but separators between them, a separator being anything that is not a letter (a hyphen,
// a typographic dash, a middle dot, a space, an underscore...). The one check of every text field and name of these
// screens (review round 2, A9 and A10).
export function looksLikeRecordNumber(text: string | null | undefined): boolean {
  return /\p{Nd}{7}/u.test(folded(text));
}
const folded = (text: string | null | undefined) => (text ?? "").normalize("NFKC").replace(/[^\p{L}\p{Nd}]+/gu, "");
// admin.is_long_bare_number (0061): a bare number of five digits or more once folded as above ("00031", "12 345").
export function isLongBareNumber(text: string | null | undefined): boolean {
  return /^\p{Nd}{5,}$/u.test(folded(text));
}
// admin.refuses_patient_code (0061): a text that never creates or links a patient.
export const refusesPatientCode = (text: string | null | undefined): boolean => looksLikeRecordNumber(text) || isLongBareNumber(text);
// ASTR7: a sample's term as a page shows it (as admin.shown_term, 0067): never one that looks like a record number,
// and for a patient term never one the database refuses as a patient code. The term stays on the sample.
export const RECORD_NUMBER_HIDDEN = "hidden: it looks like a record number";
export const shownTerm = (term: string | null | undefined): string | null => term == null ? null : looksLikeRecordNumber(term) ? RECORD_NUMBER_HIDDEN : term;
export const shownPatientTerm = (term: string | null | undefined): string | null => term == null ? null : refusesPatientCode(term) ? RECORD_NUMBER_HIDDEN : term;
// A value as a message may repeat it: never one that looks like a record number.
const quoted = (text: string, otherwise: string) => looksLikeRecordNumber(text) ? otherwise : text;

// admin.is_atlas_bridge_code: 1 to 12 letters, a hyphen, 1 to 6 digits; not the single letter D (a healthy donor in the
// Atlas) and not record-number-like.
export function isAtlasBridgeCode(code: string | null | undefined): boolean {
  if (typeof code !== "string") return false;
  return /^[A-Za-z]{1,12}-[0-9]{1,6}$/.test(code) && !/^[Dd]-/.test(code) && !looksLikeRecordNumber(code);
}

// admin.atlas_label (0064): UNA etiqueta por código de paciente, la que el puente usa en lugar del código. El propio
// código cuando ya es un código de puente (como hasta ahora); si no, para un donante guardado con una grafía antigua
// (D-7, Donor_008, donor 9), su nombre estándar Donor-<n> (standardName, la única regla de personas de la app) cuando
// ese nombre es a su vez un código de puente; si no, null. El código guardado y la persona no cambian nunca.
export function atlasLabel(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  if (isAtlasBridgeCode(code)) return code;
  const standard = standardName(code);
  return standard?.kind === "donor" && isAtlasBridgeCode(standard.code) ? standard.code : null;
}

// admin.atlas_label_collision (0064): la etiqueta derivada cuando difiere del código guardado y otro paciente vivo del
// mismo cliente (others: sus códigos) tiene ese código o la misma etiqueta derivada, sin distinguir mayúsculas; si no,
// null. Un paciente cuyo código guardado ya es su etiqueta nunca se rechaza por esto.
export function atlasLabelCollision(code: string, others: readonly string[]): string | null {
  const label = atlasLabel(code);
  if (label === null || label === code) return null;
  const key = label.toLowerCase();
  return others.some(other => other.toLowerCase() === key || atlasLabel(other)?.toLowerCase() === key) ? label : null;
}

// Una línea corta para un código que se envía con otra grafía: "Sent to the Atlas as Donor-7 (stored as D-7)."; si no,
// null. Un código con etiqueta nunca parece un número de historia (standardName los rechaza): se pueden mostrar ambos.
export function atlasLabelNote(code: string): string | null {
  const label = atlasLabel(code);
  return label !== null && label !== code ? `Sent to the Atlas as ${label} (stored as ${code}).` : null;
}

// <ID>: the code without its hyphen for P plus a number (P-91 → P91), as stored for a prefix of two or more letters.
// 0064: se construye con la etiqueta del Atlas (D-7 → Donor-7); para un código de puente la etiqueta es el código, así
// que nada más cambia.
export function atlasFileId(code: string, max = ATLAS_MAX_ID): { ok: true; id: string } | { ok: false; reason: string } {
  const label = atlasLabel(code);
  if (label === null) return { ok: false, reason: `The patient code ${quoted(code, "of this patient")} is not an Atlas bridge code.` };
  const [prefix, digits] = label.split("-");
  let id: string;
  if (prefix.length === 1) {
    if (prefix !== "P") return { ok: false, reason: `The patient code ${label} starts with a single letter other than P: the Atlas would not store this patient under that ID.` };
    if (digits.length > 1 && digits.startsWith("0")) return { ok: false, reason: `The patient code ${label} has a leading zero: the Atlas would store it as P${Number(digits)}.` };
    id = `P${digits}`;
  } else id = label;
  if (id.length > max) return { ok: false, reason: `The ID ${id} is longer than ${max} characters.` };
  return { ok: true, id };
}

// Conditions as typed: separated by spaces, commas or underscores.
export const splitConditions = (text: string): string[] => text.split(/[\s,_]+/).filter(Boolean);
// The position names of the conditions: <Condition>_<n>.
export const positionNames = (conditions: readonly string[]): string[] => conditions.map(condition => `${condition}_<n>`);

// "2099-03-01" when it is a real calendar date (years 0001 to 9999).
export function isCalendarDate(value: string | null | undefined): value is string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(2000, month - 1, day));
  date.setUTCFullYear(year);
  return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export type AtlasFileNameInput = { receivedOn: string | null; patientCode: string; assay: string; conditions: string; token: string };
export type AtlasFileName = { ok: true; name: string; positions: string[] } | { ok: false; reason: string; token: string };

export function atlasFileName(input: AtlasFileNameInput): AtlasFileName {
  const refuse = (reason: string): AtlasFileName => ({ ok: false, reason, token: input.token });
  if (!ATLAS_TOKEN.test(input.token)) return refuse("This visit has no valid Atlas token.");
  const id = atlasFileId(input.patientCode);
  if (!id.ok) return refuse(id.reason);
  if (!isCalendarDate(input.receivedOn)) return refuse("The reception date is not a valid calendar date.");
  const date = input.receivedOn.replaceAll("-", "");
  if (!(ATLAS_ASSAYS as readonly string[]).includes(input.assay)) return refuse("The assay is Behaviour or Phago.");
  const conditions = splitConditions(input.conditions);
  if (!conditions.length) return refuse("Type at least one condition.");
  // The record-number check comes first, so a refusal never repeats a value that failed it.
  const mrn = "The assay and conditions look like a record number (seven digits or more).";
  if (looksLikeRecordNumber(input.conditions) || looksLikeRecordNumber([input.assay, ...conditions].join("_"))) return refuse(mrn);
  const bad = conditions.find(condition => !/^[A-Za-z0-9+]+$/.test(condition));
  if (bad) return refuse(looksLikeRecordNumber(bad) ? mrn : `The condition ${bad} must be letters, digits and + only.`);
  return { ok: true, name: `${date}_${id.id}_${input.assay}_${conditions.join("_")}_${input.token}.nd2`, positions: positionNames(conditions) };
}
