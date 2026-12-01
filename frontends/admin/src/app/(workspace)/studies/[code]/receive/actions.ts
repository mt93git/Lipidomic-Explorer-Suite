"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { receiveTube } from "@/lib/data/study-intake";
import { DataError } from "@/lib/samples";
import { parsePatientId } from "@/lib/sample-label";
import { tubeMessage } from "@/lib/study-intake";
import { getAppSession } from "@/lib/session";

export type ReceiveTubeState = { ok: true; message: string } | { ok: false; error: string };
const STUDY = /^STD\d{3,}$/;
const ORDER = /^ORD\d{3,}$/;

// Confirm on "Receive a tube": the patient (created if new, pending_clinical) and the visit for the day picked, or a
// pending visit (day null), through admin.receive_tube. The database checks the role again (lab writers).
export async function receiveTubeAction(input: { study: string; order: string | null; patient: string; day: number | null }): Promise<ReceiveTubeState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const parsed = parsePatientId(String(input.patient ?? ""));
  if (!STUDY.test(String(input.study))) return { ok: false, error: "That study code is not valid." };
  if (input.order !== null && !ORDER.test(String(input.order))) return { ok: false, error: "That order code is not valid." };
  if (!parsed || parsed.day !== undefined) return { ok: false, error: "A patient ID is letters and a number, like Yale-012." };
  if (input.day !== null && !(Number.isInteger(input.day) && Math.abs(input.day) <= 99999)) return { ok: false, error: "The study day must be a whole number." };
  try {
    return { ok: true, message: tubeMessage(await receiveTube(input.study, { patient: parsed.patient, day: input.day, orderCode: input.order })) };
  } catch (error) {
    if (error instanceof DataError) return { ok: false, error: error.message };
    throw error;
  }
}

