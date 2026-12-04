// Reads the label on a sample tube: a patient pseudonym (letters + number, e.g. "Yale-003"), often alone (the tubes
// carry only the patient ID; the day is picked at the confirm step), sometimes with a day ("D5", "Day 5") and a tube
// number ("T2", "Tube 2", "#2"). Pure and strict: a label is only read when the whole text matches; anything close gets
// a near-miss with an optional suggestion, so the person confirms instead of the code guessing.
// The patient agrees with the Behaviour Atlas, ^([A-Za-z]+)-?(\d+) (+ optional -D(\d+)): every ID it reads gives the
// same patient and day here (tests/sample-label.test.ts); typed spaces, dots or underscores are also accepted.

import { looksLikeRecordNumber } from "./atlas-file-name";
export type SampleLabel = { patient: string; day?: number; tube?: number; raw: string };
export type LabelNearMiss = { message: string; suggestion?: SampleLabel };
export type LabelReading = { label: SampleLabel | null; nearMisses: LabelNearMiss[] };

const SEP = String.raw`[\s._-]*`;
const PATIENT = String.raw`([a-z]+)${SEP}(\d+)`;
const DAY = String.raw`(?:day|d)${SEP}(\d{1,5})`;
const TUBE = String.raw`(?:${SEP}(?:tube|t|#)${SEP}(\d{1,3}))?`;
const LABEL_BODY = `${PATIENT}(?:${SEP}${DAY})?${TUBE}`;

const fullLabel = new RegExp(`^${LABEL_BODY}$`, "i");
const labelAtStart = new RegExp(`^${LABEL_BODY}(?![a-z0-9])`, "i");
const labelInside = new RegExp(String.raw`(?<![a-z0-9])${LABEL_BODY}(?![a-z0-9])`, "i");
const patientWithBareDay = new RegExp(`^${PATIENT}${SEP}(?:day|d)$`, "i");
const dayWithoutPatient = new RegExp(String.raw`^\d{1,4}${SEP}${DAY}`, "i");

// Unicode dashes become "-", runs of whitespace one space: barcodes and pasted text come with both.
function normalise(text: string): string {
  return text.replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();
}

// "YALE" / "yale" -> "Yale"; the number keeps its leading zeros ("003"), as written on the tube. keepCase: the letters
// as typed ("SYN" stays "SYN"), only the separator becomes "-". A tube label is read with keepCase, so a new patient
// gets the spelling the lab typed; an existing one is matched ignoring case and shown with its stored spelling.
export function patientPseudonym(prefix: string, number: string, keepCase = false): string {
  return `${keepCase ? prefix : `${prefix[0].toUpperCase()}${prefix.slice(1).toLowerCase()}`}-${number}`;
}

function toLabel(match: RegExpMatchArray, raw: string): SampleLabel {
  const [, prefix, number, day, tube] = match;
  return { patient: patientPseudonym(prefix, number, true), ...(day === undefined ? {} : { day: Number(day) }), ...(tube === undefined ? {} : { tube: Number(tube) }), raw };
}

export const LABEL_RECORD_NUMBER = "The label looks like a medical record number, so it is not shown. Use the patient's pseudonym.";
export function readSampleLabel(text: string): LabelReading {
  const clean = normalise(text);
  if (!clean) return { label: null, nearMisses: [{ message: "The label is empty." }] };
  // The one record-number check of these screens (lib/atlas-file-name.ts): such a label is refused, never shown or quoted.
  if (looksLikeRecordNumber(text)) return { label: null, nearMisses: [{ message: LABEL_RECORD_NUMBER }] };
  const full = clean.match(fullLabel);
  if (full) return { label: toLabel(full, text), nearMisses: [] };

  const nearMisses: LabelNearMiss[] = [];
  if (patientWithBareDay.test(clean)) return { label: null, nearMisses: [{ message: "Found a day without a number (expected D5 or Day 5, or the patient ID alone)." }] };
  if (dayWithoutPatient.test(clean)) return { label: null, nearMisses: [{ message: "Found a number and a day but no patient name (expected e.g. Yale-003)." }] };
  const atStart = clean.match(labelAtStart);
  const inside = clean.match(labelInside);
  if (atStart) nearMisses.push({ message: `Unrecognised text after the label: "${clean.slice(atStart[0].length).trim()}".`, suggestion: toLabel(atStart, text) });
  else if (inside) nearMisses.push({ message: "Found a label inside other text.", suggestion: toLabel(inside, text) });
  else nearMisses.push({ message: "Not a sample label (expected a patient ID, e.g. Yale-003, or Yale-003-D5)." });
  return { label: null, nearMisses };
}

export function parseSampleLabel(text: string): SampleLabel | null {
  return readSampleLabel(text).label;
}

// A Patient ID cell from a clinical sheet: "Yale-003" (patient row) or "Yale-003-D5" (sample row). Strict like the label.
// keepCase: as patientPseudonym (a tube's patient ID as typed).
export function parsePatientId(text: string, options: { keepCase?: boolean } = {}): { patient: string; day?: number } | null {
  const label = normalise(text).match(fullLabel);
  return label ? { patient: patientPseudonym(label[1], label[2], options.keepCase), ...(label[3] === undefined ? {} : { day: Number(label[3]) }) } : null;
}

export function formatSampleLabel(label: { patient: string; day?: number | null; tube?: number; raw?: string }): string {
  return `Patient ${label.patient}${label.day === undefined || label.day === null ? "" : ` · Day ${label.day}`}${label.tube === undefined ? "" : ` · Tube ${label.tube}`}`;
}
