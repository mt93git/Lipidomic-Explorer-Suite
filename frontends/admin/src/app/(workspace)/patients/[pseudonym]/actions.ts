"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { CORRECTION_NEEDS_DATE } from "@/lib/atlas-request";
import { setAtlasMark, setTubeComment, setVisitAtlasRequest, setVisitReceivedOn } from "@/lib/data/studies";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { commentProblem, type TubeComment } from "@/lib/study-intake";
import { patientHref } from "@/lib/study-view";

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

export type VisitState = { error?: string };
const VISIT = /^[A-Za-z0-9-]{1,64}$/;

// The visit's actions on the patient page (0051): request it for the Atlas or remove the request
// (admin.set_visit_atlas_request; the token stays), and correct its reception date (admin.set_visit_received_on).
// Lab writers; the database checks the role again and says why it refuses.
// The store writes only a visit of this patient of this client (review A1, S5), and says nothing raw (review A12).
async function visitAction(form: FormData, write: (client: string, patient: string, visit: string) => Promise<void>): Promise<VisitState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const client = String(form.get("client") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  const visit = String(form.get("visit") ?? "");
  if (!VISIT.test(visit) || !session.clients.some(item => item.id === client) || !patient) return { error: "That visit is not valid." };
  try {
    await write(client, patient, visit);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/patients/${encodeURIComponent(patient)}`);
  revalidatePath("/studies/[code]", "page");
  return redirectAfterAction(`${patientHref(client, patient)}#visit-${visit}`);
}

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
