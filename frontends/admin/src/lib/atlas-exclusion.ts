// A tube excluded from the Atlas (0055, Admin UX sweep 2026-12-04, U3), decided by the project owner. The token is kept;
// since 0075 (2026-12-08, bridge contract v1.8) admin.atlas_expectations carries the current exclusion as admin_exclusion,
// which the Atlas shows as a warning (it never excludes the tube by itself). Each exclusion and each
// inclusion is a row of its own (never changed), numbered 1, 2, 3... per tube (seq): excluded, a reason from the list
// (excluding only), a note, who and when. The current state is the row with the highest seq. Pure functions: the checks the page makes before the store, and the demo's
// stand-in for admin.set_visit_atlas_exclusion with the same refusals, word for word.
import { looksLikeRecordNumber } from "./atlas-file-name";
import { DataError } from "./samples";
import type { Visit } from "./study";

export const EXCLUSION_REASONS = ["sample_not_usable", "wrong_tube_or_label", "protocol_not_followed", "withdrawn", "other"] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];
export const exclusionReasonLabels: Record<ExclusionReason, string> = {
  sample_not_usable: "Sample not usable", wrong_tube_or_label: "Wrong tube or label", protocol_not_followed: "Protocol not followed",
  withdrawn: "Withdrawn", other: "Other",
};
export const isExclusionReason = (value: unknown): value is ExclusionReason => (EXCLUSION_REASONS as readonly unknown[]).includes(value);

// seq: the mark's number for its tube (1, 2, 3...); by: a user id (null when it was not recorded); at: an ISO time.
// noteForAtlas (0076, review ASTR1; 0077, round 2): whether the Atlas shows this mark's note. False unless the person
// who excluded the tube chose to show it (every mark written before 0077, and every mark of an older Admin, is false):
// the Atlas then gets the reason and the time only. Absent when not read.
export type AtlasExclusion = { seq: number; excluded: boolean; reason: ExclusionReason | null; note: string; by: string | null; at: string; noteForAtlas?: boolean };
export const NOTE_KEPT_IN_ADMIN = "The Atlas gets the reason and the time, not this note: it stays in the Admin.";
// noteForAtlas: an exclusion's explicit choice to show its note in the Atlas (never for an inclusion); false when absent.
export type ExclusionInput = { excluded: boolean; reason: string | null; note: string; noteForAtlas?: boolean };

// admin.set_visit_atlas_exclusion's refusals.
export const REASON_REQUIRED = "Choose a reason from the list";
export const INCLUDE_TAKES_NO_REASON = "Including a tube again takes a note, not a reason";
export const NOTE_TOO_SHORT = "Write a note of at least 10 characters";
export const NOTE_TOO_LONG = "A note is 280 characters at most";
export const NOTE_RECORD_NUMBER = "A note must not contain a medical record number";
export const NOTE_EMAIL = "A note must not contain an email address";
export const NOT_REQUESTED = "Only a tube requested for the Atlas can be excluded from it";
export const ALREADY_EXCLUDED = "This tube is already excluded from the Atlas";
export const NOT_EXCLUDED = "This tube is not excluded from the Atlas";
export const INCLUSION_NOTE_STAYS = "The note of an inclusion stays in the Admin";
export const NOTE_MIN = 10;
export const NOTE_MAX = 280;

// admin.clean_note's two lists (0055), as regular-expression character ranges: what is removed (control characters that
// are not whitespace, format characters, default-ignorable ones: U+200B and the like) and what is one space (Unicode's
// White_Space). The test checks them against Unicode's properties, code point by code point.
export const INVISIBLE_CHARACTERS = "\\u0000-\\u0008\\u000E-\\u001F\\u007F-\\u0084\\u0086-\\u009F\\u00AD\\u034F\\u0600-\\u0605\\u061C\\u06DD\\u070F\\u0890-\\u0891\\u08E2"
  + "\\u115F-\\u1160\\u17B4-\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\u3164\\uFE00-\\uFE0F\\uFEFF\\uFFA0\\uFFF0-\\uFFFB"
  + "\\u{110BD}\\u{110CD}\\u{13430}-\\u{1343F}\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}";
export const WHITESPACE_CHARACTERS = "\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028-\\u2029\\u202F\\u205F\\u3000";
const INVISIBLE = new RegExp(`[${INVISIBLE_CHARACTERS}]`, "gu");
const WHITESPACE = new RegExp(`[${WHITESPACE_CHARACTERS}]+`, "gu");
// The note as the database checks and stores it (admin.clean_note): invisible characters removed, every run of
// whitespace one space, trimmed. So the 10 to 280 characters are real ones and the digits of "1<U+200B>2..." are read
// together.
export const cleanNote = (text: string): string => text.replace(INVISIBLE, "").replace(WHITESPACE, " ").replace(/^ | $/g, "");

// Something like an email address (a name, @, a domain with a dot and a letter), after NFKC so a full-width @ counts:
// admin.looks_like_email_address (0076, review ASTR1). An exclusion's note is shown to the Atlas, so none carries one.
// 0092 (0091 reviewed): 0076's rule, or every domain label a letter, digit or hyphen with three labels or more
// ("staff@lab.2.example"); a file path is not an address ("LC@2.1/QC.csv", "LC@run/QC.2.csv"). The classes are
// PostgreSQL's under pg_c_utf8: alpha is Unicode Alphabetic, space is White_Space, digit is 0-9 only (measured on the
// same cases: tests/email-detector.test.ts).
export const looksLikeEmailAddress = (text: string): boolean =>
  /[^\p{White_Space}@]@(?:[^\p{White_Space}@.]+\.\p{Alphabetic}|[\p{Alphabetic}0-9-]+(?:\.[\p{Alphabetic}0-9-]+)+\.\p{Alphabetic})/u.test(text.normalize("NFKC"));

// The note's problem, never repeating it. Its length in characters (code points), as the database's char_length.
export function exclusionNoteProblem(text: string): string | null {
  const clean = cleanNote(text);
  const length = [...clean].length;
  if (length < NOTE_MIN) return NOTE_TOO_SHORT;
  if (length > NOTE_MAX) return NOTE_TOO_LONG;
  if (looksLikeRecordNumber(clean)) return NOTE_RECORD_NUMBER;
  return looksLikeEmailAddress(clean) ? NOTE_EMAIL : null;
}
// What is refused before the store, in the database's order: the reason, then the note.
export function exclusionProblem(input: ExclusionInput): string | null {
  if (input.excluded && !isExclusionReason(input.reason)) return REASON_REQUIRED;
  if (!input.excluded && input.reason !== null) return INCLUDE_TAKES_NO_REASON;
  if (!input.excluded && input.noteForAtlas === true) return INCLUSION_NOTE_STAYS;
  return exclusionNoteProblem(input.note);
}

// The current mark (the highest seq, whatever the list's order), or null when the tube was never excluded.
export const currentExclusion = (history: readonly AtlasExclusion[] | undefined): AtlasExclusion | null =>
  (history ?? []).reduce<AtlasExclusion | null>((best, mark) => !best || mark.seq > best.seq ? mark : best, null);
// The marks before the current one, the latest first.
export const earlierExclusions = (history: readonly AtlasExclusion[]): AtlasExclusion[] => {
  const current = currentExclusion(history);
  return history.filter(mark => mark !== current).sort((a, b) => b.seq - a.seq);
};
export const isExcluded = (history: readonly AtlasExclusion[] | undefined) => currentExclusion(history)?.excluded === true;

// admin.set_visit_atlas_exclusion over the demo's visit: the new row appended (the visit's request and token unchanged).
export function excludeDemoVisit(visit: Visit, input: ExclusionInput, author: string | null, now = new Date().toISOString()): { visit: Visit; saved: AtlasExclusion } {
  const problem = exclusionProblem(input);
  if (problem) throw new DataError(problem);
  const history = visit.atlasExclusions ?? [];
  if (input.excluded) {
    if (isExcluded(history)) throw new DataError(ALREADY_EXCLUDED);
    if (!visit.requestedFor?.includes("behaviour_atlas")) throw new DataError(NOT_REQUESTED);
  } else if (!isExcluded(history)) {
    throw new DataError(NOT_EXCLUDED);
  }
  const saved: AtlasExclusion = { seq: (currentExclusion(history)?.seq ?? 0) + 1, excluded: input.excluded, reason: input.excluded ? input.reason as ExclusionReason : null,
    note: cleanNote(input.note), by: author, at: now, noteForAtlas: input.excluded && input.noteForAtlas === true };
  return { visit: { ...visit, atlasExclusions: [...history, saved] }, saved };
}
