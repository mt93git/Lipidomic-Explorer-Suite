// Reads the label on a sample tube: a patient pseudonym (letters + number, e.g. "Yale-003"), often alone (the tubes
// carry only the patient ID; the day is picked at the confirm step), sometimes with a day ("D5", "Day 5") and a tube
// number ("T2", "Tube 2", "#2"). Pure and strict: a label is only read when the whole text matches; anything close gets
// a near-miss with an optional suggestion, so the person confirms instead of the code guessing.
// The patient agrees with the Behaviour Atlas, ^([A-Za-z]+)-?(\d+) (+ optional -D(\d+)): every ID it reads gives the
// same patient and day here (tests/sample-label.test.ts); typed spaces, dots or underscores are also accepted.

// The standard name (project owner, 2026-12-04): the prefixes P and Patient name a patient, D and Donor a donor, in any
// case and with any separator; such a person is read as P-<number> or Donor-<number>, without leading zeros
// (standardName). Never D-<number>: the Atlas bridge refuses the single letter D on purpose (0051). Any other prefix is a
// study's patient code and is read as before. A bare number of one to four digits is read by the kind chosen, as the
// clinical workbook reads its numbered cohort (clinical-sheet.ts, NUMBER_ONLY_PREFIX).

import { looksLikeRecordNumber } from "./atlas-file-name";
// checked (ASTR29, 0071): the person and day were picked after the page offered a stored code that is the whole label,
// so the label is not checked again inside the write (admin.receive_tube_label).
export type SampleLabel = { patient: string; day?: number; tube?: number; raw: string; checked?: true };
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

// ---------------------------------------------------------------- the standard name (2026-12-04)

export type PatientKind = "patient" | "donor";
export const STANDARD_PREFIX: Record<PatientKind, string> = { patient: "P", donor: "Donor" };
const PREFIX_KIND = new Map<string, PatientKind>([["p", "patient"], ["patient", "patient"], ["d", "donor"], ["donor", "donor"]]);
// The kind a prefix names (P, Patient, D, Donor in any case), or null for a study's own prefix (Yale, SYN, Pa...).
export const prefixKind = (prefix: string): PatientKind | null => PREFIX_KIND.get(prefix.toLowerCase()) ?? null;
const unpadded = (number: string) => number.replace(/^0+(?=\d)/, "");
const NUMBER_ONLY = /^\d{1,4}$/;
const PERSON = new RegExp(`^${PATIENT}$`, "i");

// THE one parser of a person's code (second review, 2026-12-04): the prefix and the number as written, and the kind the
// prefix names (null for a study's own prefix); any separator, any case. standardName, personKey and the suggested code
// (study-intake.ts suggestCode, patientKind) all read codes with it, so what is suggested and what is found taken agree.
// Null when the text is not letters and a number.
export function personParts(text: string): { prefix: string; number: string; kind: PatientKind | null } | null {
  const match = normalise(text).match(PERSON);
  return match ? { prefix: match[1], number: match[2], kind: prefixKind(match[1]) } : null;
}

// THE one rule of a person's name, used by typing, scan, photo, the suggestion and the server (receive/actions.ts and
// data/study-intake.ts apply it again before recording). A text with the prefix P/Patient or D/Donor gives P-<n> or
// Donor-<n> (its kind wins over the kind chosen); a bare number of one to four digits gives the chosen kind's name
// (none chosen: null; a longer number could be a record number: null); any other prefix gives the code as the app
// stored it before (the letters as typed, a hyphen, the number as written) with kind null. Null when not a person's ID.
export function standardName(text: string, chosen: PatientKind | null = null): { code: string; kind: PatientKind | null } | null {
  const clean = normalise(text);
  if (looksLikeRecordNumber(clean)) return null;
  if (NUMBER_ONLY.test(clean)) return chosen ? { code: `${STANDARD_PREFIX[chosen]}-${unpadded(clean)}`, kind: chosen } : null;
  const parts = personParts(clean);
  if (!parts) return null;
  const { prefix, number, kind } = parts;
  return kind ? { code: `${STANDARD_PREFIX[kind]}-${unpadded(number)}`, kind } : { code: patientPseudonym(prefix, number, true), kind: null };
}

// One person under the standard: "patient:31" / "donor:24" for the two kinds (any spelling, any padding), else the code
// ignoring case (as admin.receive_tube matches a study's code).
export function personKey(code: string): string {
  const read = standardName(code);
  return read?.kind ? `${read.kind}:${read.code.split("-")[1]}` : (read?.code ?? code.trim()).toLowerCase();
}

// One live patient per code up to the leading zeros of its number (0069, risk 6; admin.patient_code_key as 0071 reads
// it, ASTR28): a study's code (letters then a number, with an optional space, ".", "_" or "-" between, read as
// normalise() reads it) is "<letters>-<number>" in lower case without the number's leading zeros (Yale99, yale 099 and
// Yale–099 are one key, as the receiver writes Yale-099). A P/Patient/D/Donor code and anything else keeps 0069's key:
// the code as stored (only its spaces trimmed), lower case, the leading zeros of its trailing number removed (P31D05
// "p31d5", P31 "p31", P-031 "p-31", P–31 "p–31"): personKey makes those kinds one person, and 0061 keeps legacy pairs
// such as P31 beside P-31. Only A-Z are lowered (asciiLower), as the database does under any locale (Éx-01 is "Éx-1").
// The database refuses a second live patient of a client with the same key.
const asciiLower = (text: string) => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
export function patientCodeKey(code: string): string {
  const parts = normalise(code).match(/^([A-Za-z]+)[ ._-]*([0-9]+)$/);
  return parts && !prefixKind(parts[1]) ? `${asciiLower(parts[1])}-${unpadded(parts[2])}`
    : asciiLower(code.replace(/^ +| +$/g, "")).replace(/(^|[^0-9])0+([0-9]+)$/, "$1$2");
}

// Every person a free text may name, as personKey keys (review of 2026-12-05: a published workbook must not carry a
// patient's code in any spelling the lab treats as the same person). The text is read as the label reader reads it
// (any dash, any case, -, _, . or spaces between parts): each run of letters and a number not inside a longer run of
// letters and digits, with a day after it ("P31D7", "P-31_D14", "p 31-day 7") read as that person's day; so P-031,
// Patient-31 and P–31 are all "patient:31", D31 and Donor-031 "donor:31", and P-3 is not P-31. The whole text is also
// read as one person (a code that is not letters and a number, such as "mouse a", is found only as the whole text).
// A number alone is no person (it needs a kind): never a key.
const labelsInside = new RegExp(String.raw`(?<![a-z0-9])${LABEL_BODY}(?![a-z0-9])`, "gi");
export function personKeysIn(text: string): string[] {
  const clean = normalise(text);
  if (!clean) return [];
  const keys = new Set<string>();
  if (!NUMBER_ONLY.test(clean) && !/^\d+([.,]\d+)?$/.test(clean)) keys.add(personKey(clean));
  for (const match of clean.matchAll(labelsInside)) keys.add(personKey(`${match[1]}-${match[2]}`));
  return [...keys];
}

// The client's stored person a text names, never renaming one (existing records keep their spelling):
// - the stored people the text names: a stored code that is the whole text (P31D5 is that person, before any day is
//   read off it), and for a patient or a donor every stored one of the same kind and number in any spelling
//   (Patient-31, P-031 for "p31");
// - one of them: that person, with its stored spelling; two or more: { choices }, never guessed between, also when the
//   text is exactly one stored spelling (second review: a text is not a choice). person: the stored person picked in
//   "Which person is this tube?" (only that step sends it): it is that person when it is one of them;
// - none stored: the standard name, for a new person; a study's code goes on as read (the database matches it
//   ignoring case). Null when the text is not a person's ID. stored: every code of the client, archived ones included.
export type StoredPerson = { code: string } | { choices: string[] };
export function findStoredPerson(text: string, stored: readonly string[], chosen: PatientKind | null = null, person: string | null = null): StoredPerson | null {
  const read = standardName(text, chosen);
  const named = [...new Set([...stored.filter(code => code === text.trim()), ...(read ? storedSpellings(read.code, stored) : [])])];
  if (person !== null && named.includes(person)) return { code: person };
  if (named.length > 1) return { choices: named };
  if (named.length === 1) return { code: named[0] };
  return read ? { code: read.code } : null;
}
// The client's stored code that is the whole label (ignoring case and spacing), looked up before the label is split into
// a person and a day: a stored P31D5 is that person, not P-31 on day 5 (second review). Null when there is none.
export function wholeStoredCode(text: string, stored: readonly string[]): string | null {
  const clean = normalise(text).toLowerCase();
  return clean ? stored.find(code => normalise(code).toLowerCase() === clean) ?? null : null;
}
// ASTR29 (0070): the client's stored code that is the whole label up to separators, case and leading zeros, when no
// stored code is the whole label exactly (P31D05 beside a stored P31D5). The page then asks before reading a day off it.
export function wholeStoredVariant(text: string, stored: readonly string[]): string | null {
  const clean = normalise(text);
  if (!clean || wholeStoredCode(text, stored)) return null;
  const key = patientCodeKey(clean);
  return stored.find(code => patientCodeKey(code) === key) ?? null;
}
// The stored people a person's text names, in any spelling under personKey (a study's code ignoring case and the
// separator, as admin.person_key resolves it in the database, 0061). The confirm step asks which one whenever there are
// two or more, also when one of them is spelled exactly as read.
export function storedSpellings(text: string, stored: readonly string[], chosen: PatientKind | null = null): string[] {
  const read = standardName(text, chosen);
  if (!read) return [];
  const key = personKey(read.code);
  return stored.filter(code => personKey(code) === key);
}

// A day before baseline (review of the printed label, 2026-12-04): the database and Receive a tube accept days down to
// -99999, and a printed label writes day -5 as "<patient>-D-5". So a D followed by a minus and the digits at the very
// end of a label is a negative day; anywhere else the hyphen stays a separator ("P-31-D5" is day 5, "P-31-D-5-T2" is
// day 5 of tube 2, as before), and a label without a day is not touched.
const NEGATIVE_DAY_AT_END = /(?:^|[^a-z])d-\d{1,5}$/i;

function toLabel(match: RegExpMatchArray, raw: string): SampleLabel {
  const [text, prefix, number, day, tube] = match;
  const patient = standardName(`${prefix}-${number}`)?.code ?? patientPseudonym(prefix, number, true);
  // "D-0" is day 0, never -0.
  const negative = day !== undefined && tube === undefined && Number(day) !== 0 && NEGATIVE_DAY_AT_END.test(text);
  return { patient, ...(day === undefined ? {} : { day: negative ? -Number(day) : Number(day) }), ...(tube === undefined ? {} : { tube: Number(tube) }), raw };
}

export const LABEL_RECORD_NUMBER = "The label looks like a medical record number, so it is not shown. Use the patient's pseudonym.";
// kind: the kind chosen (Patient or Donor), for a label that is a bare number; a prefix always wins over it.
export const NUMBER_NEEDS_KIND = "A number alone: choose Patient or Donor first, then read the label again.";
export function readSampleLabel(text: string, options: { kind?: PatientKind | null } = {}): LabelReading {
  const clean = normalise(text);
  if (!clean) return { label: null, nearMisses: [{ message: "The label is empty." }] };
  // The one record-number check of these screens (lib/atlas-file-name.ts): such a label is refused, never shown or quoted.
  if (looksLikeRecordNumber(text)) return { label: null, nearMisses: [{ message: LABEL_RECORD_NUMBER }] };
  if (NUMBER_ONLY.test(clean)) {
    const read = standardName(clean, options.kind ?? null);
    return read ? { label: { patient: read.code, raw: text }, nearMisses: [] } : { label: null, nearMisses: [{ message: NUMBER_NEEDS_KIND }] };
  }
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
// keepCase: as patientPseudonym (a tube's patient ID as typed). asWritten (ASTR45, 0071): the patient part exactly as
// written (dashes and spaces as normalise() reads them): P31 stays P31, never P-31, so a legacy P31 beside P-31 is told
// apart; the clinical import matches it to the stored code afterwards.
const patientAtStart = new RegExp(`^${PATIENT}`, "i");
export function parsePatientId(text: string, options: { keepCase?: boolean; asWritten?: boolean } = {}): { patient: string; day?: number } | null {
  const clean = normalise(text);
  const label = clean.match(fullLabel);
  if (!label) return null;
  const patient = options.asWritten ? (clean.match(patientAtStart) as RegExpMatchArray)[0] : patientPseudonym(label[1], label[2], options.keepCase);
  return { patient, ...(label[3] === undefined ? {} : { day: Number(label[3]) }) };
}

export function formatSampleLabel(label: { patient: string; day?: number | null; tube?: number; raw?: string }): string {
  return `${personDisplay(label.patient)}${label.day === undefined || label.day === null ? "" : ` · Day ${label.day}`}${label.tube === undefined ? "" : ` · Tube ${label.tube}`}`;
}

// ---------------------------------------------------------------- how a person is shown (2026-12-17)

// The project owner, 2026-12-17: on screen a person is "P-<n>" or "D-<n>", never with the word "Patient" or "Donor"
// before it. This is what is SHOWN only. The stored code of a donor stays "Donor-<n>" (STANDARD_PREFIX, standardName,
// admin.person_standard_code in 0061): the Atlas bridge refuses the single letter D on purpose, because the Atlas reads
// D<n> as one of its own healthy donors (0051, and 0064 for the legacy spellings). Writing, searching and the bridge
// therefore keep using the stored code; only the text under the user's eyes passes through here.
// A study's own code (Yale-003, SYN-002) is shown as it is stored, and so is any text that is not a person's ID.
export const DISPLAY_PREFIX: Record<PatientKind, string> = { patient: "P", donor: "D" };
export function personDisplay(code: string): string {
  const read = standardName(code);
  return read?.kind ? `${DISPLAY_PREFIX[read.kind]}-${read.code.slice(read.code.indexOf("-") + 1)}` : code;
}
