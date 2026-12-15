"use server";

import { revalidatePath } from "next/cache";
import { editTubeLabel, mergeVisits, setVisitDay } from "@/lib/data/studies";
import { getAppSession } from "@/lib/session";
import { patientHref } from "@/lib/study-view";
import { readLabelEdit, RENAME_ROLE, type LabelFields } from "@/lib/tube-label-edit";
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

// "Edit label" (0095, admin.edit_tube_label): only the fields the form sends changed; they are saved together, with a
// reason. A new name is the whole patient's (lab Owner or Admin; the database checks the role again). Back to the tube,
// under the patient's name as stored, with the new label offered for printing (edited=<tube>).
export async function editTubeLabelAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const fields: LabelFields = {};
  for (const key of ["code", "day", "receivedOn", "conditions"] as const) {
    const value = form.get(key);
    if (typeof value === "string") fields[key] = value;
  }
  const read = readLabelEdit(fields);
  if (!read.ok) return { error: read.error };
  const reason = String(form.get("reason") ?? "");
  const problem = reasonProblem(reason);
  if (problem) return { error: problem };
  if (read.edit.code !== undefined) {
    const role = (await getAppSession())?.role;
    if (role !== "Owner" && role !== "Admin") return { error: RENAME_ROLE };
  }
  return visitAction(form, async (client, patient, visit) => {
    const name = await editTubeLabel(client, patient, visit, read.edit, reason);
    revalidatePath("/patients");
    return `${patientHref(client, name)}&edited=${encodeURIComponent(visit)}#visit-${visit}`;
  });
}
