// The Behaviour Atlas bridge (docs/integration/admin-atlas-bridge.md, contract v1.5). Pure functions shared by
// "Receive a tube" and the patient page: the BRIDGE CODE (as admin.is_atlas_bridge_code, 0051), a record-number-like
// text (as admin.looks_like_mrn, 0050) and the movie's file name of point 6:
//   YYYYMMDD_<ID>_<assay>_<conditions>_<token>.nd2   (synthetic: 20990301_P91_Behaviour_Vehicle_TL0259_T-7K3QF.nd2)
// The name is offered only when the Atlas's reader would store the same patient; otherwise the page says why and shows
// only the token, which always ends the name. The name never carries the study day (a pending day changes nothing).

export const ATLAS_TOKEN = /^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/;
export const ATLAS_ASSAYS = ["Behaviour", "Phago"] as const;
export type AtlasAssay = (typeof ATLAS_ASSAYS)[number];
export const ATLAS_MAX_ID = 40;

// admin.looks_like_mrn, counted as the Atlas counts it: seven decimal digits (any script, full-width included once NFKC
// has read them) with nothing but separators between them, a separator being anything that is not a letter (a hyphen,
// a typographic dash, a middle dot, a space, an underscore...). The one check of every text field and name of these
// screens (review round 2, A9 and A10).
export function looksLikeRecordNumber(text: string | null | undefined): boolean {
  return /\p{Nd}{7}/u.test((text ?? "").normalize("NFKC").replace(/[^\p{L}\p{Nd}]+/gu, ""));
}
// A value as a message may repeat it: never one that looks like a record number.
const quoted = (text: string, otherwise: string) => looksLikeRecordNumber(text) ? otherwise : text;

// admin.is_atlas_bridge_code: 1 to 12 letters, a hyphen, 1 to 6 digits; not the single letter D (a healthy donor in the
// Atlas) and not record-number-like.
export function isAtlasBridgeCode(code: string | null | undefined): boolean {
  if (typeof code !== "string") return false;
  return /^[A-Za-z]{1,12}-[0-9]{1,6}$/.test(code) && !/^[Dd]-/.test(code) && !looksLikeRecordNumber(code);
}

// <ID>: the code without its hyphen for P plus a number (P-91 → P91), as stored for a prefix of two or more letters.
export function atlasFileId(code: string, max = ATLAS_MAX_ID): { ok: true; id: string } | { ok: false; reason: string } {
  if (!isAtlasBridgeCode(code)) return { ok: false, reason: `The patient code ${quoted(code, "of this patient")} is not an Atlas bridge code.` };
  const [prefix, digits] = code.split("-");
  let id: string;
  if (prefix.length === 1) {
    if (prefix !== "P") return { ok: false, reason: `The patient code ${code} starts with a single letter other than P: the Atlas would not store this patient under that ID.` };
    if (digits.length > 1 && digits.startsWith("0")) return { ok: false, reason: `The patient code ${code} has a leading zero: the Atlas would store it as P${Number(digits)}.` };
    id = `P${digits}`;
  } else id = code;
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
