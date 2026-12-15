"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { movePatient } from "@/lib/data/studies";
import { MOVE_CHOOSE, MOVE_CONFIRM, MOVE_ROLE } from "@/lib/move-patient";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { patientHref } from "@/lib/study-view";
import { reasonProblem } from "@/lib/visit-fix";
import type { VisitState } from "./visit-action";

// "Move to another client" (0096, admin.move_patient_to_client): the whole patient, from a client of the session to
// another one of it, only after the form's confirm step and with a reason. Lab Owner or Admin; the database checks the
// role again and says why it refuses. Then the patient's page under the new client.
export async function movePatientAction(_previous: VisitState, form: FormData): Promise<VisitState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  if (session.role !== "Owner" && session.role !== "Admin") return { error: MOVE_ROLE };
  const client = String(form.get("client") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  const to = String(form.get("to") ?? "");
  const reason = String(form.get("reason") ?? "");
  const known = (id: string) => session.clients.some(item => item.id === id);
  if (!known(client) || !patient) return { error: "That patient is not valid." };
  if (!known(to) || to === client) return { error: MOVE_CHOOSE };
  const problem = reasonProblem(reason);
  if (problem) return { error: problem };
  if (form.get("confirm") !== "yes") return { error: MOVE_CONFIRM };
  try {
    await movePatient(client, patient, to, reason);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  revalidatePath("/patients");
  revalidatePath(`/patients/${encodeURIComponent(patient)}`);
  return redirectAfterAction(patientHref(to, patient));
}
