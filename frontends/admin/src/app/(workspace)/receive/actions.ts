"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { receiveTube } from "@/lib/data/study-intake";
import { getEnvironment } from "@/lib/environment";
import { labelVisionEnabled, MAX_PHOTO_BYTES, readLabelPhoto } from "@/lib/label-vision";
import { DataError } from "@/lib/samples";
import { parsePatientId } from "@/lib/sample-label";
import { tubeMessage } from "@/lib/study-intake";
import { getAppSession } from "@/lib/session";

export type ReceiveTubeState = { ok: true; message: string } | { ok: false; error: string };
const ORDER = /^ORD\d{3,}$/;

async function staff() {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  return session;
}

// Confirm on "Receive a tube" (0047): the client's patient (created if new, pending_clinical) and the visit for the day
// picked, or a pending visit (day null), through admin.receive_tube. No study: the tube's derived samples go to the
// client's studies later, through their orders. The database checks the role again (lab writers).
export async function receiveTubeAction(input: { client: string; order: string | null; patient: string; day: number | null }): Promise<ReceiveTubeState> {
  const session = await staff();
  const parsed = parsePatientId(String(input.patient ?? ""), { keepCase: true });
  if (!session.clients.some(client => client.id === input.client)) return { ok: false, error: "Choose the client first." };
  if (input.order !== null && !ORDER.test(String(input.order))) return { ok: false, error: "That order code is not valid." };
  if (!parsed || parsed.day !== undefined) return { ok: false, error: "A patient ID is letters and a number, like Yale-012." };
  if (input.day !== null && !(Number.isInteger(input.day) && Math.abs(input.day) <= 99999)) return { ok: false, error: "The study day must be a whole number." };
  try {
    return { ok: true, message: tubeMessage(await receiveTube(input.client, { patient: parsed.patient, day: input.day, orderCode: input.order })) };
  } catch (error) {
    if (error instanceof DataError) return { ok: false, error: error.message };
    throw error;
  }
}

// "Take photo" (only shown when lib/label-vision.ts is configured: a local model or the OpenAI API): the photo is read in
// memory by the vision model and only the text it read comes back, to go through the same confirm step. Nothing of the photo is kept or logged.
// The demo without a vision model reads every photo as the example patient SYN-001 and sends the photo nowhere.
export async function readLabelPhotoAction(form: FormData): Promise<{ text: string } | { error: string }> {
  await staff();
  const image = form.get("image");
  if (!(image instanceof Blob) || !image.size) return { error: "Choose a photo of the label." };
  if (image.size > MAX_PHOTO_BYTES) return { error: "The photo must be 5 MB at most." };
  if (getEnvironment().mock && !labelVisionEnabled()) return { text: "SYN-001" };
  const result = await readLabelPhoto({ bytes: new Uint8Array(await image.arrayBuffer()), type: image.type });
  return "error" in result ? { error: result.error } : { text: result.text };
}
