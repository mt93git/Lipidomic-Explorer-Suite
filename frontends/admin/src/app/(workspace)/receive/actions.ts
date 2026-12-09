"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { getRequesters, receiveTube } from "@/lib/data/study-intake";
import { isUuid, receptionProblem } from "@/lib/atlas-request";
import { getEnvironment } from "@/lib/environment";
import { labelVisionEnabled, MAX_PHOTO_BYTES, readLabelPhoto } from "@/lib/label-vision";
import { DataError } from "@/lib/samples";
import type { PatientKind } from "@/lib/sample-label";
import { CodeTakenError, NewPersonConfirmError, NOT_A_PATIENT_ID, PATIENT_RECORD_NUMBER, tubeMessage, ZeroVariantError, type TubeResult } from "@/lib/study-intake";
import { looksLikeRecordNumber } from "@/lib/atlas-file-name";
import { readConditions } from "@/lib/tube-conditions";
import { getAppSession } from "@/lib/session";
import { readLocation } from "@/lib/tube-location";

// tube: what the page shows after saving (the token and its file name, or a second reception's notice). suggested: a
// suggested code was used meanwhile (create-only), and this is the next free one, offered on the page.
// confirmNew (refusal): a live patient of the client is stored only as the bare number; the page offers Confirm a new
// person (review_u16 item 4). existing (refusal, 0069 risk 6): a live patient has this code up to leading zeros; the page
// offers "Use <existing>".
export type ReceiveTubeState = { ok: true; message: string; tube?: TubeResult } | { ok: false; error: string; suggested?: string; confirmNew?: true; existing?: string };
// 0051: who asked for the tube, what it is for (behaviour_atlas, partner_centre and its recipient), its reception date.
// createOnly: the code is the page's suggestion, so it must still be new for the client when saved (U2's review).
// kind: Patient or Donor as chosen on the page, for a patient ID that is a bare number (2026-12-04). chosen: the stored
// person picked in "Which person is this tube?" (only that step sends it, second review). requestKey: the confirmation's
// idempotency key (a UUID; anything else is dropped): the database records a repeat of it only once (0061). confirmNew:
// the operator confirmed a new person beside a patient stored only as the bare number (only true counts, item 4).
export type ReceiveTubeInput = {
  client: string; order: string | null; patient: string; day: number | null; kind?: PatientKind | null; chosen?: string | null;
  requestedBy?: string | null; requestedFor?: string[]; partnerRecipient?: string | null; receivedOn?: string | null; createOnly?: boolean;
  requestKey?: string | null; confirmNew?: boolean; conditions?: string[]; label?: string | null;
  // 0082 (risk 15): where the tube is put (optional): a freezer of the list, a box and a position, all three or none.
  location?: { freezerId?: string; box?: string; position?: string } | null;
};
const ORDER = /^ORD\d{3,}$/;

async function staff() {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  return session;
}

// Confirm on "Receive a tube" (0047): the client's patient (created if new, pending_clinical) and the visit for the day
// picked, or a pending visit (day null), through admin.receive_tube. No study: the tube's derived samples go to the
// client's studies later, through their orders. The database checks the role again (lab writers) and the requests of
// 0051 (a requester of the lab or of the client, a bridge code and a reception date for the Atlas).
export async function receiveTubeAction(input: ReceiveTubeInput): Promise<ReceiveTubeState> {
  const session = await staff();
  // The standard name (lib/sample-label.ts), applied again here whatever the page sent: P-<n>, Donor-<n>, or a study's
  // code as before. The data layer applies it once more as it finds the stored person (a stored spelling picks one
  // person among several only with chosen, second review), so the text goes on as sent. A text that is not a person's
  // ID by itself (P31D5) may still be a stored code: the data layer looks it up, and refuses it when it is none.
  const kind = input.kind === "patient" || input.kind === "donor" ? input.kind : null;
  const chosen = typeof input.chosen === "string" && input.chosen ? input.chosen : null;
  if (!session.clients.some(client => client.id === input.client)) return { ok: false, error: "Choose the client first." };
  if (input.order !== null && !ORDER.test(String(input.order))) return { ok: false, error: "That order code is not valid." };
  // admin.receive_tube refuses a record-number-like code (0050); so does the page, before the store, without repeating it
  // (review round 2, A24).
  if (looksLikeRecordNumber(String(input.patient ?? ""))) return { ok: false, error: PATIENT_RECORD_NUMBER };
  if (!String(input.patient ?? "").trim()) return { ok: false, error: NOT_A_PATIENT_ID };
  if (input.day !== null && !(Number.isInteger(input.day) && Math.abs(input.day) <= 99999)) return { ok: false, error: "The study day must be a whole number." };
  const requests = {
    requestedBy: input.requestedBy ? String(input.requestedBy) : null,
    requestedFor: Array.isArray(input.requestedFor) ? [...new Set(input.requestedFor.map(String))].sort() : [],
    partnerRecipient: input.partnerRecipient ? String(input.partnerRecipient).trim() || null : null,
    receivedOn: input.receivedOn ? String(input.receivedOn) : null,
  };
  const problem = receptionProblem(requests);
  if (problem) return { ok: false, error: problem };
  if (!requests.requestedFor.includes("partner_centre")) requests.partnerRecipient = null;
  // Step 4 (0065): the conditions sent are read again with the page's rule, before anything is saved; the database
  // checks the same in admin.set_visit_conditions.
  let conditions: string[] | undefined;
  if (input.conditions !== undefined) {
    const read = readConditions(Array.isArray(input.conditions) ? input.conditions.map(String).join(" ") : "");
    if (!read.ok) return { ok: false, error: read.error };
    conditions = read.conditions;
  }
  // 0082: all three or none, read again here; the database checks the freezer, the box's freezer and the position.
  const place = readLocation(input.location);
  if (!place.ok) return { ok: false, error: place.error };
  if (place.location && !getEnvironment().mock && !isUuid(place.location.freezerId)) return { ok: false, error: "Choose a freezer from the list." };
  try {
    // Only someone of the list the page offers (lab staff and the live members of this client, review A8 and A12).
    if (requests.requestedBy !== null && !(await getRequesters(input.client)).some(person => person.userId === requests.requestedBy)) {
      return { ok: false, error: "Choose who asked for the tube from the list." };
    }
    const requestKey = isUuid(input.requestKey) ? input.requestKey : null;
    // ASTR29 (0071): the label split into this person and day, checked again inside the write; never a record number.
    const label = typeof input.label === "string" && input.label.trim() && input.label.length <= 200 && !looksLikeRecordNumber(input.label) ? input.label.trim() : null;
    const tube = await receiveTube(input.client, { patient: String(input.patient).trim(), kind, ...(chosen ? { chosen } : {}), day: input.day, orderCode: input.order, ...requests, ...(input.createOnly === true ? { createOnly: true } : {}), ...(requestKey ? { requestKey } : {}), ...(input.confirmNew === true ? { confirmNew: true } : {}), ...(conditions ? { conditions } : {}), ...(label ? { label } : {}), ...(place.location ? { location: place.location } : {}) });
    // ASTR2: a reception whose tube was merged or archived since is said in words only: no token, label or tube to use.
    return { ok: true, message: tubeMessage(tube), ...(tube.archived ? {} : { tube }) };
  } catch (error) {
    if (error instanceof CodeTakenError) return { ok: false, error: error.message, ...(error.next ? { suggested: error.next } : {}) };
    if (error instanceof NewPersonConfirmError) return { ok: false, error: error.message, confirmNew: true };
    if (error instanceof ZeroVariantError) return { ok: false, error: error.message, existing: error.existing };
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
