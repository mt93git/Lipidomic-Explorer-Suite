import { looksLikeRecordNumber, splitConditions } from "./atlas-file-name";

// A tube's conditions (Receive a tube, step 4; the project owner, 2026-12-07): the assay's conditions as the Atlas file
// name types them (lib/atlas-file-name.ts), separated by spaces, commas or underscores, each letters, digits and + only,
// so the printed label "<patient>-D<day>-<condition>-..." keeps the hyphen as its only separator. At least one, six at
// most, 30 characters each; nothing that looks like a medical record number. admin.set_visit_conditions (0065) checks
// the same. Pure, shared by the page, the action and the tests.
export const MAX_CONDITIONS = 6;
export const MAX_CONDITION_LENGTH = 30;
export const CONDITION_PATTERN = /^[A-Za-z0-9+]+$/;
export const NO_CONDITIONS = "Type at least one condition.";
export const CONDITIONS_RECORD_NUMBER = "The conditions look like a record number (seven digits or more).";

export type ConditionsReading = { ok: true; conditions: string[] } | { ok: false; error: string };
export function readConditions(text: string): ConditionsReading {
  const conditions = splitConditions(text);
  if (!conditions.length) return { ok: false, error: NO_CONDITIONS };
  if (looksLikeRecordNumber(text) || looksLikeRecordNumber(conditions.join("_"))) return { ok: false, error: CONDITIONS_RECORD_NUMBER };
  const bad = conditions.find(condition => !CONDITION_PATTERN.test(condition));
  if (bad) return { ok: false, error: `The condition ${bad} must be letters, digits and + only.` };
  if (conditions.length > MAX_CONDITIONS) return { ok: false, error: "Six conditions at most." };
  if (conditions.some(condition => condition.length > MAX_CONDITION_LENGTH)) return { ok: false, error: "A condition is 30 characters at most." };
  return { ok: true, conditions };
}

// Step 4 as tags (the project owner, 2026-12-10): what one Add makes of the typed text. A combined condition is ONE
// condition, so the spaces around + are dropped ("LTB4 + RvD4" is LTB4+RvD4, never three); the rest splits as before.
export const conditionPieces = (text: string): string[] => splitConditions(text.replace(/\s*\+\s*/g, "+"));

// The conditions as the receipt and the Ready to save card write them.
export const conditionsText = (conditions: readonly string[]) => conditions.join(" ");
