"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { receiveTube } from "@/lib/data/study-intake";
import { MAX_PHOTO_BYTES, readLabelPhoto } from "@/lib/label-vision";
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
  const parsed = parsePatientId(String(input.patient ?? ""), { keepCase: true });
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

// "Take photo" (only shown when lib/label-vision.ts is configured: a local model or the OpenAI API): the photo is read in
// memory by the vision model and only the text it read comes back, to go through the same confirm step. Nothing of the photo is kept or logged.
export async function readLabelPhotoAction(form: FormData): Promise<{ text: string } | { error: string }> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const image = form.get("image");
  if (!(image instanceof Blob) || !image.size) return { error: "Choose a photo of the label." };
  if (image.size > MAX_PHOTO_BYTES) return { error: "The photo must be 5 MB at most." };
  const result = await readLabelPhoto({ bytes: new Uint8Array(await image.arrayBuffer()), type: image.type });
  return "error" in result ? { error: result.error } : { text: result.text };
}
