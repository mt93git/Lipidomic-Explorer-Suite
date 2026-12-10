"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { archivePartnerShipment, confirmPartnerShipmentReceipt, createPartnerShipment } from "@/lib/data/partner-shipments";
import { aliquotCodes, type ShipmentInput } from "@/lib/partner-shipments";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

// Shipments to the partner centre (0082, risk 16): record one (what left, when, how, who packed it) and confirm its
// receipt, or archive one recorded by mistake (0089). Lab staff only; the data seam and the database check the role,
// the dates, the contents and the record-number rule again. A refusal comes back with the typed values and the tubes
// ticked (0083, ASTR7); on success the page reopens with a confirmation.
export type PartnerShipmentState = { error?: string; values?: Record<string, string>; visitIds?: string[] };
const ID = /^[A-Za-z0-9-]{1,64}$/;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").slice(0, 2000);

async function staff() {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  return session;
}

export async function createPartnerShipmentAction(_previous: PartnerShipmentState, form: FormData): Promise<PartnerShipmentState> {
  const session = await staff();
  const names = ["partner", "sentOn", "carrier", "trackingNumber", "packedBy"];
  const values: Record<string, string> = Object.fromEntries(names.map(name => [name, text(form, name)]));
  // 0083 (ASTR7): the aliquot list whole, never cut (a cut list confirmed a shipment without its last codes); the 500
  // limit is checked on all of it (shipmentProblem, then the database).
  values.aliquots = String(form.get("aliquots") ?? "");
  const visitIds = [...new Set(form.getAll("tube").map(String).filter(id => ID.test(id)))];
  const input: ShipmentInput = {
    partner: values.partner, sentOn: values.sentOn, carrier: values.carrier, trackingNumber: values.trackingNumber, packedBy: values.packedBy,
    visitIds, aliquotCodes: aliquotCodes(values.aliquots),
  };
  try {
    await createPartnerShipment(session.clients, input);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message, values, visitIds };
    throw error;
  }
  revalidatePath("/partner-shipments");
  return redirectAfterAction("/partner-shipments?done=recorded");
}

export async function confirmPartnerReceiptAction(_previous: PartnerShipmentState, form: FormData): Promise<PartnerShipmentState> {
  await staff();
  const id = text(form, "shipment");
  const values = { receivedOn: text(form, "receivedOn"), confirmedBy: text(form, "confirmedBy") };
  if (!ID.test(id)) return { error: "That shipment is not valid. Reload the page.", values };
  try {
    await confirmPartnerShipmentReceipt(id, values.receivedOn, values.confirmedBy);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message, values };
    throw error;
  }
  revalidatePath("/partner-shipments");
  return redirectAfterAction("/partner-shipments?done=confirmed");
}

export async function archivePartnerShipmentAction(_previous: PartnerShipmentState, form: FormData): Promise<PartnerShipmentState> {
  await staff();
  const id = text(form, "shipment");
  const values = { reason: text(form, "reason") };
  if (!ID.test(id)) return { error: "That shipment is not valid. Reload the page.", values };
  try {
    await archivePartnerShipment(id, values.reason);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message, values };
    throw error;
  }
  revalidatePath("/partner-shipments");
  return redirectAfterAction("/partner-shipments?done=archived");
}
