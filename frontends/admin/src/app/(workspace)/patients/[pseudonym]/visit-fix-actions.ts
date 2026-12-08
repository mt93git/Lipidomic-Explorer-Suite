"use server";

import { mergeVisits, setVisitDay } from "@/lib/data/studies";
import { DAY_INVALID, parseDay, reasonProblem } from "@/lib/visit-fix";
import { VISIT, visitAction, type VisitState } from "./visit-action";

// "Set day" (0066, admin.set_visit_day): a tube whose day is pending gets its study day by hand, with a reason. The day
// and the reason are checked here and again by the database, which refuses a day the patient already has (its answer
// points to "Merge into...").
export async function setVisitDayAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const day = String(form.get("day") ?? "");
  const reason = String(form.get("reason") ?? "");
  if (parseDay(day) === null) return { error: DAY_INVALID };
  const problem = reasonProblem(reason);
  if (problem) return { error: problem };
  return visitAction(form, (client, patient, visit) => setVisitDay(client, patient, visit, day, reason));
}

// "Merge into..." (0066, admin.merge_visits): this tube (visit) is a duplicate of another tube of the same patient (keep),
// which takes its samples, comment, conditions and requests; this one is archived. Only after the form's confirm step
// (confirm=yes) and with a reason. Back to the tube that stays.
export async function mergeVisitsAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const keep = String(form.get("keep") ?? "");
  const reason = String(form.get("reason") ?? "");
  if (!VISIT.test(keep) || keep === String(form.get("visit") ?? "")) return { error: "Choose the tube that stays." };
  if (form.get("confirm") !== "yes") return { error: "Confirm the merge first." };
  const problem = reasonProblem(reason);
  if (problem) return { error: problem };
  return visitAction(form, (client, patient, visit) => mergeVisits(client, patient, visit, keep, reason), keep);
}
