// One blood draw, one visit (0066): the two hand corrections of the patient page. "Set day" dates a tube whose day is
// pending (admin.set_visit_day); "Merge into..." merges a duplicate tube into the one that stays (admin.merge_visits).
// Both take a reason, checked here as the database checks it (admin.visit_fix_reason: cleaned as a note, 10 to 280
// characters, never record-number-like). Pure: the data layer (data/studies.ts) and the forms use it.
import { cleanNote, isExcluded, NOTE_MAX, NOTE_MIN } from "./atlas-exclusion";
import { looksLikeRecordNumber } from "./atlas-file-name";
import { DataError } from "./samples";
import type { Visit } from "./study";
import { dayPending } from "./study-intake";

export const REASON_TOO_SHORT = "Write a reason of at least 10 characters";
export const REASON_TOO_LONG = "A reason is 280 characters at most";
export const REASON_RECORD_NUMBER = "A reason must not contain a medical record number";
export const DAY_INVALID = "Enter the study day as a whole number";
export const DAY_ALREADY_SET = "This tube already has a day";
export const DONOR_NO_DAY = "A donor's tube has no day";
export const TOKEN_DAY_RANGE = "A tube with an Atlas token takes a day from 0 to 999";
export const dayTaken = (day: number) => `This patient already has a tube of day ${day}: merge the two tubes instead (Merge into...)`;
export const SAME_TUBE = "Choose two different tubes";
export const TWO_DAYS = "The two tubes have different days: they are two draws, not one";
export const KEEP_TOKEN = "Keep the tube that has the Atlas token: merge the other tube into it";
export const KEEP_DATED = "Both tubes have an Atlas token: keep the one with the day";
export const OTHER_CONDITIONS = "The two tubes have different conditions: they are two draws, not one";
// 0066 review (ASTR11, ASTR8, ASTR12): the database's refusals, word for word.
export const COMMENTS_TWO = "Both tubes have a comment: keep one (change or clear the other) before merging";
export const PARTNERS_DIFFER = "The two tubes go to different partner centres: correct the recipient of one of them before merging";
export const EXCLUDED_DROP = "The tube merged away is excluded from the Atlas: include it again, or exclude the tube that stays, before merging";
// ASTR19: admin.merge_visits met a link of samples to these tubes (40001): nothing was merged, it can be tried again.
export const MERGE_TRY_AGAIN = "Samples are being linked to these tubes right now: try the merge again in a moment.";

// The reason's problem, never repeating it. Its length in characters (code points), as the database's char_length.
export function reasonProblem(text: string): string | null {
  const clean = cleanNote(text);
  const length = [...clean].length;
  if (length < NOTE_MIN) return REASON_TOO_SHORT;
  if (length > NOTE_MAX) return REASON_TOO_LONG;
  return looksLikeRecordNumber(clean) ? REASON_RECORD_NUMBER : null;
}

// The study day typed in "Set day": a whole number from -99999 to 99999 (the column's range), else null.
export function parseDay(text: string): number | null {
  const value = text.trim();
  if (!/^-?\d{1,5}$/.test(value)) return null;
  const day = Number(value);
  return Object.is(day, -0) ? 0 : day;
}

// Whether a tube offers "Set day": its day is pending (never a donor's: a donor's tube has no day, A3-18).
export const offersSetDay = (patientCode: string, visit: Pick<Visit, "day">) => dayPending(patientCode, visit.day);

// admin.set_visit_day over the demo's visits (the same refusals, in the database's order after the reason).
export function setDemoVisitDay(visits: readonly Visit[], patientCode: string, visitId: string, day: number): Visit[] {
  const visit = visits.find(item => item.id === visitId);
  if (!visit) throw new DataError("That visit is not a visit of this patient.");
  if (visit.day !== null) throw new DataError(DAY_ALREADY_SET);
  if (!dayPending(patientCode, visit.day)) throw new DataError(DONOR_NO_DAY);
  if (visit.tubeToken && (day < 0 || day > 999)) throw new DataError(TOKEN_DAY_RANGE);
  if (visits.some(other => other.id !== visit.id && other.patientId === visit.patientId && other.day === day)) throw new DataError(dayTaken(day));
  return visits.map(item => item.id === visitId ? { ...item, day } : item);
}

// 0084 (ASTR6), as admin.merge_visits (0083): the tube merged away keeps no place and left in no shipment (sentOn: the
// date sent of a live shipment holding it). Checked before mergeDemoVisits.
export function mergeAwayProblem(drop: Pick<Visit, "location">, sentOn: string | null): string | null {
  if (drop.location) return `The tube merged away is in box ${drop.location.box} position ${drop.location.position}: clear its place (or merge the other way) before merging.`;
  if (sentOn) return `The tube merged away left in the shipment to the partner centre sent on ${sentOn}: it cannot be merged away (merge the other way).`;
  return null;
}
// 0084 (ASTR9): the trigger on visit.received_on.
export const receptionAfterShipment = (sentOn: string) =>
  `This tube (or an aliquot of it) left in the shipment to the partner centre sent on ${sentOn}: its reception date cannot be after that.`;

// admin.merge_visits over the demo's visits: the kept visit takes what it lacks (day, reception date, label, time of
// draw, order, comment, conditions, requests), the dropped one leaves the demo's list (the database archives it). The
// samples' links are moved by the caller. A donor's kept tube takes no day (ASTR6).
export function mergeDemoVisits(visits: readonly Visit[], keepId: string, dropId: string, patientCode = ""): Visit[] {
  if (keepId === dropId) throw new DataError(SAME_TUBE);
  const keep = visits.find(item => item.id === keepId);
  const drop = visits.find(item => item.id === dropId);
  if (!keep || !drop || keep.patientId !== drop.patientId) throw new DataError("Only two tubes of the same patient can be merged");
  if (keep.day !== null && drop.day !== null) throw new DataError(TWO_DAYS);
  if (drop.tubeToken && !keep.tubeToken) throw new DataError(KEEP_TOKEN);
  if (drop.tubeToken && drop.day !== null) throw new DataError(KEEP_DATED);
  const day = dayPending(patientCode, null) ? keep.day ?? drop.day : keep.day;
  if (keep.tubeToken && day !== null && (day < 0 || day > 999)) throw new DataError(TOKEN_DAY_RANGE);
  if (keep.conditions?.length && drop.conditions?.length && keep.conditions.join("_") !== drop.conditions.join("_")) throw new DataError(OTHER_CONDITIONS);
  if (keep.comment && drop.comment && keep.comment !== drop.comment) throw new DataError(COMMENTS_TWO);
  if (keep.partnerRecipient && drop.partnerRecipient && keep.partnerRecipient !== drop.partnerRecipient) throw new DataError(PARTNERS_DIFFER);
  if (isExcluded(drop.atlasExclusions)) throw new DataError(EXCLUDED_DROP);
  let comment = keep.comment ?? null;
  let commentBy = keep.commentBy ?? null;
  let commentAt = keep.commentAt ?? null;
  if (drop.comment && !comment) ({ comment, commentBy, commentAt } = { comment: drop.comment, commentBy: drop.commentBy ?? null, commentAt: drop.commentAt ?? null });
  const cleared = keep.requestClearedAt && !(keep.requestedFor ?? []).includes("behaviour_atlas");
  const requestedFor = [...new Set([...(keep.requestedFor ?? []), ...(drop.requestedFor ?? []).filter(item => !(item === "behaviour_atlas" && cleared))])].sort();
  const merged: Visit = {
    ...keep, day, receivedOn: keep.receivedOn ?? drop.receivedOn ?? null, label: keep.label ?? drop.label,
    collectionTime: keep.collectionTime ?? drop.collectionTime ?? null, orderCode: keep.orderCode ?? drop.orderCode ?? null,
    comment, commentBy, commentAt, conditions: keep.conditions?.length ? keep.conditions : drop.conditions ?? null,
    requestedFor, requestedBy: keep.requestedBy ?? drop.requestedBy ?? null, partnerRecipient: keep.partnerRecipient ?? drop.partnerRecipient ?? null,
    lipidomicsRequestedBy: keep.lipidomicsRequestedBy ?? drop.lipidomicsRequestedBy ?? null, lipidomicsRequestedAt: keep.lipidomicsRequestedAt ?? drop.lipidomicsRequestedAt ?? null,
  };
  return visits.filter(item => item.id !== dropId).map(item => item.id === keepId ? merged : item);
}
