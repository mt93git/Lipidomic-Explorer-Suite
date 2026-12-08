"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { answerOrderRequest } from "@/lib/data/order-requests";
import { confirmDeliverable, retireDeliverable, setDeliverableVisibility } from "@/lib/data/deliverables";
import { revalidatePath } from "next/cache";
import { addOrderToStudy, assignOrderVisits } from "@/lib/data/studies";
import { parseDeclineReason } from "@/lib/order-request";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { relinkMessage } from "@/lib/study";

export type AnswerState = { error?: string; reason?: string; title?: string };
const CODE = /^ORD\d{3,}$/;

// The lab's answer to a client request: accept (admin.accept_order, with the panel as agreed) or decline with the
// reason the client reads (admin.decline_order). The database checks the role again (any lab writer).
async function answer(form: FormData, decide: (code: string) => Promise<string>, values: AnswerState = {}): Promise<AnswerState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const code = String(form.get("code") ?? "");
  if (!CODE.test(code)) return { error: "That order code is not valid.", ...values };
  let next: string;
  try {
    next = await decide(code);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message, ...values };
    throw error;
  }
  return redirectAfterAction(next);
}

export async function acceptRequestAction(_previous: AnswerState, form: FormData): Promise<AnswerState> {
  return answer(form, async code => {
    await answerOrderRequest(code, { accept: true, panelId: String(form.get("panelId") ?? "") || null });
    return `/orders/${code}?answered=accepted`;
  });
}

export async function declineRequestAction(_previous: AnswerState, form: FormData): Promise<AnswerState> {
  const parsed = parseDeclineReason(form);
  if (!parsed.ok) return { error: parsed.error, reason: String(form.get("reason") ?? "") };
  return answer(form, async code => {
    await answerOrderRequest(code, { accept: false, reason: parsed.reason });
    // Declined is archived: it leaves the pipeline, so the answer is confirmed there.
    return `/pipeline?declined=${code}`;
  }, { reason: parsed.reason });
}

// ---------------------------------------------------------------- deliverables (F4)
// Show, hide or retire a file the lab added (admin.set_deliverable_visibility / retire_deliverable; lab writers).
// Uploads go through the route next to this page (orders/[code]/deliverables), which takes files over 6 MB.
const DELIVERABLE_ID = /^[A-Za-z0-9-]{1,64}$/;
async function changeDeliverable(form: FormData, change: (id: string) => Promise<void>, done: string): Promise<AnswerState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const code = String(form.get("code") ?? "");
  const id = String(form.get("deliverableId") ?? "");
  if (!CODE.test(code) || !DELIVERABLE_ID.test(id)) return { error: "That file is not valid." };
  try {
    await change(id);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  return redirectAfterAction(`/orders/${code}?deliverable=${done}#deliverables`);
}

export async function setDeliverableVisibilityAction(_previous: AnswerState, form: FormData): Promise<AnswerState> {
  const visible = form.get("visible") === "true";
  return changeDeliverable(form, id => setDeliverableVisibility(id, visible), visible ? "shown" : "hidden");
}

// 0059 (Review 9): the lab's own check of a file on a dataset version (admin.confirm_deliverable; lab writers).
export async function confirmDeliverableAction(_previous: AnswerState, form: FormData): Promise<AnswerState> {
  return changeDeliverable(form, id => confirmDeliverable(id), "confirmed");
}

export async function retireDeliverableAction(_previous: AnswerState, form: FormData): Promise<AnswerState> {
  return changeDeliverable(form, id => retireDeliverable(id, String(form.get("reason") ?? "")), "retired");
}

// Add to study (0043): one of the client's studies when chosen, else a new study with the title typed (admin.create_study
// then admin.set_order_study). The database checks the role again (any lab writer).
export type StudyState = AnswerState;
export async function addToStudyAction(_previous: StudyState, form: FormData): Promise<StudyState> {
  const studyId = String(form.get("studyId") ?? "").trim();
  const title = String(form.get("title") ?? "");
  return answer(form, async code => {
    await addOrderToStudy(code, studyId ? { studyId } : { title });
    return `/orders/${code}?added=study`;
  }, { title });
}

// "Link again" (0066, risk 13): the order's samples not linked to a visit (a link that failed after a save, or a refused
// sample) are linked again with admin.assign_order_visits for this order (lab writers; the database checks the role
// again). The answer says what the link did; the list on the page is read again.
export type RelinkState = { error?: string; done?: string };
export async function relinkOrderAction(_previous: RelinkState, form: FormData): Promise<RelinkState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const code = String(form.get("code") ?? "");
  if (!CODE.test(code)) return { error: "That order code is not valid." };
  try {
    const report = await assignOrderVisits(code);
    if (!report) return { error: `Order ${code} is not in a study: there is nothing to link.` };
    revalidatePath(`/orders/${code}`);
    return { done: relinkMessage(report) };
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
}
