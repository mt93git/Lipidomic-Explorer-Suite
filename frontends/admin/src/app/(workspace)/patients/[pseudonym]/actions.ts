"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { ALREADY_EXCLUDED, exclusionProblem, NOT_EXCLUDED, type AtlasExclusion } from "@/lib/atlas-exclusion";
import { CORRECTION_NEEDS_DATE } from "@/lib/atlas-request";
import { correctPatientClinical, getAtlasExclusionHistory, requestLipidomics, setAtlasExclusion, setAtlasMark, setTubeComment, setVisitAtlasRequest, setVisitReceivedOn } from "@/lib/data/studies";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { commentProblem, type TubeComment } from "@/lib/study-intake";
import { patientHref } from "@/lib/study-view";
import { VISIT, visitAction, type VisitState } from "./visit-action";

export type AtlasState = { error?: string };
const SAMPLE = /^ORD\d{3,}-S\d{3,}$/;

// "Send to Atlas" on the patient page (0044): mark or unmark a derived sample (admin.set_sample_destination; any lab
// writer, the database checks the role again and refuses a draw without a valid Atlas code), then back to the page.
export async function setAtlasAction(_previous: AtlasState, form: FormData): Promise<AtlasState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const sample = String(form.get("sample") ?? "");
  const client = String(form.get("client") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  if (!SAMPLE.test(sample) || !session.clients.some(item => item.id === client) || !patient) return { error: "That sample is not valid." };
  // Only an explicit "true" or "false": a missing or malformed value never unmarks a sample, since an unmark also stops
  // the automatic path from marking it again (review round 2, A32).
  const on = form.get("on");
  if (on !== "true" && on !== "false") return { error: "Say whether the sample goes to the Atlas." };
  try {
    // The store writes only a sample of this patient of this client (review round 2, A20).
    await setAtlasMark(client, patient, sample, on === "true");
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  // Next would otherwise serve the page as it was before the mark (seen once the session had written something).
  revalidatePath(`/patients/${encodeURIComponent(patient)}`);
  revalidatePath("/studies/[code]", "page");
  return redirectAfterAction(`${patientHref(client, patient)}#${sample}`);
}

export type { VisitState };

// The visit's actions on the patient page (0051): request it for the Atlas or remove the request
// (admin.set_visit_atlas_request; the token stays), and correct its reception date (admin.set_visit_received_on).
// Lab writers; the database checks the role again and says why it refuses. visitAction: ./visit-action.ts.

// Only an explicit "true" or "false" changes the request: a missing or malformed value never removes one (review A11),
// since a removal also stops the automatic path from adding it back.
export async function setVisitRequestAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const on = form.get("on");
  if (on !== "true" && on !== "false") return { error: "Say whether the visit is requested for the Atlas." };
  return visitAction(form, (client, patient, visit) => setVisitAtlasRequest(client, patient, visit, on === "true"));
}

// A correction without a date (the field missing or empty) is refused: it never erases the date (review round 2, A33).
export async function setVisitReceivedOnAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const value = form.get("receivedOn");
  if (typeof value !== "string" || !value.trim()) return { error: CORRECTION_NEEDS_DATE };
  return visitAction(form, (client, patient, visit) => setVisitReceivedOn(client, patient, visit, value.trim()));
}

// "Request for Lipidomics" (0055, admin.request_visit_lipidomics): who and when are stamped once; it only records the
// request. The signed-in user is the requester in the demo, as auth.uid() is in the database.
export async function requestLipidomicsAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  return visitAction(form, (client, patient, visit, userId) => requestLipidomics(client, patient, visit, userId));
}

// A tube's comment (0054), saved from the patient page and from Receive a tube's finished state: the same stored text.
// Called directly (not a form), so the field keeps what was typed when it is refused; a refusal never repeats it.
export type CommentInput = { client: string; patient: string; visit: string; comment: string };
export type CommentState = ({ ok: true } & TubeComment) | { ok: false; error: string };
export async function saveTubeCommentAction(input: CommentInput): Promise<CommentState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const client = String(input.client ?? "");
  const patient = String(input.patient ?? "").trim();
  const visit = String(input.visit ?? "");
  const comment = typeof input.comment === "string" ? input.comment : "";
  if (!VISIT.test(visit) || !session.clients.some(item => item.id === client) || !patient) return { ok: false, error: "That visit is not valid." };
  const problem = commentProblem(comment);
  if (problem) return { ok: false, error: problem };
  try {
    const saved = await setTubeComment(client, patient, visit, comment, session.userId);
    revalidatePath(`/patients/${encodeURIComponent(patient)}`);
    return { ok: true, ...saved };
  } catch (error) {
    if (error instanceof DataError) return { ok: false, error: error.message };
    throw error;
  }
}

// Exclude a tube from the Atlas or include it again (0055, admin.set_visit_atlas_exclusion): a reason from the list when
// excluding and a note either way, checked here and again by the database. The Atlas reads it as a warning (0075, contract
// v1.8: admin_exclusion), never as an exclusion. Called directly
// (not a form): the panel keeps what was typed when it is refused; a refusal never repeats the note.
// noteForAtlas (0077, round 2, ASTR1): the person chose to show the exclusion's note in the Atlas (false when absent).
export type ExclusionActionInput = { client: string; patient: string; visit: string; excluded: boolean; reason: string | null; note: string; noteForAtlas?: boolean };
// history: with "already excluded" or "not excluded" only (someone wrote first): the stored marks, read again, for the
// panel to show with its editor closed.
export type ExclusionState = ({ ok: true } & AtlasExclusion) | { ok: false; error: string; history?: AtlasExclusion[] };
export async function saveAtlasExclusionAction(input: ExclusionActionInput): Promise<ExclusionState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const client = String(input.client ?? "");
  const patient = String(input.patient ?? "").trim();
  const visit = String(input.visit ?? "");
  if (!VISIT.test(visit) || !session.clients.some(item => item.id === client) || !patient) return { ok: false, error: "That visit is not valid." };
  if (typeof input.excluded !== "boolean") return { ok: false, error: "Say whether the tube is excluded from the Atlas." };
  const request = { excluded: input.excluded, reason: typeof input.reason === "string" ? input.reason : null, note: typeof input.note === "string" ? input.note : "",
    noteForAtlas: input.noteForAtlas === true };
  const problem = exclusionProblem(request);
  if (problem) return { ok: false, error: problem };
  try {
    const saved = await setAtlasExclusion(client, patient, visit, request, session.userId);
    revalidatePath(`/patients/${encodeURIComponent(patient)}`);
    return { ok: true, ...saved };
  } catch (error) {
    if (!(error instanceof DataError)) throw error;
    if (error.message !== ALREADY_EXCLUDED && error.message !== NOT_EXCLUDED) return { ok: false, error: error.message };
    // The tube's state changed under the page: the stored marks as they are now (the refusal alone if they cannot be read).
    const history = await getAtlasExclusionHistory(client, patient, visit).catch(() => null);
    return history ? { ok: false, error: error.message, history } : { ok: false, error: error.message };
  }
}

// "Correct" next to a clinical field (0069, admin.correct_patient_clinical): lab Owner and Admin only (the database checks
// the role again); the value typed (empty clears it) and a required reason, kept in the audit log with the old and the
// new value. Back to the patient's clinical data.
export type ClinicalCorrectionState = { error?: string };
export async function correctClinicalAction(_previous: ClinicalCorrectionState, form: FormData): Promise<ClinicalCorrectionState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  if (session.role !== "Owner" && session.role !== "Admin") return { error: "Only a lab Owner or Admin can correct clinical data." };
  const client = String(form.get("client") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  if (!session.clients.some(item => item.id === client) || !patient) return { error: "That patient is not valid." };
  try {
    await correctPatientClinical(client, patient, String(form.get("field") ?? ""), String(form.get("value") ?? "").slice(0, 500), String(form.get("reason") ?? "").slice(0, 2000));
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/patients/${encodeURIComponent(patient)}`);
  revalidatePath("/patients");
  return redirectAfterAction(`${patientHref(client, patient)}#patient-facts`);
}
