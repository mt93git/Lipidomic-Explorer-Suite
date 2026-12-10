// Shipments to the partner centre (0082, risk 16): what left, when and how (the partner centre, date sent, carrier,
// tracking number, the tubes and aliquots it contained, who packed it) and the partner's confirmation of receipt (date
// and who confirmed it, or "Not confirmed yet"). Lab staff only. Pure functions: the checks the page makes before the
// store (the database checks them again in admin.create_partner_shipment, admin.confirm_partner_shipment_receipt and
// admin.archive_partner_shipment, 0089) and the demo's version of each. Data layer: data/partner-shipments.ts.
import { looksLikeEmailAddress } from "./atlas-exclusion";
import { isCalendarDate } from "./atlas-file-name";
import { DataError } from "./samples";

export type PartnerShipment = {
  id: string; partner: string; sentOn: string; carrier: string; trackingNumber: string | null; packedBy: string;
  receiptConfirmedOn: string | null; receiptConfirmedBy: string | null;
  // The contents as the lab reads them: each tube as "<patient> · day <n>" (with its client), each aliquot by its code.
  tubes: string[]; aliquots: string[];
  // The tubes' visit ids (the candidates offered exclude them).
  visitIds: string[];
};
// A tube asked for the partner centre (0051) that has not left yet, offered by Record a shipment.
export type ShipmentCandidate = { visitId: string; label: string; clientName: string; partnerRecipient: string | null };
export type ShipmentInput = {
  partner: string; sentOn: string; carrier: string; trackingNumber: string; packedBy: string; visitIds: string[]; aliquotCodes: string[];
};

const MAX_PARTNER = 200;
const MAX_CARRIER = 80;
const MAX_ITEMS = 500;
const TRACKING = /^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$/;
const ALIQUOT = /^ORD\d{3,}-S\d{3,}-A\d+$/;

// As admin.atlas_partner_recipient_has_mrn (0051): seven decimal digits of any script anywhere in the text.
export const hasRecordNumberDigits = (text: string | null | undefined) => ((text ?? "").normalize("NFKC").match(/\p{Nd}/gu) ?? []).length >= 7;
// 0084 (ASTR11), as admin.names_a_clinical_record: an explicit clinical prefix followed by a number. MRN, NHC, NHI, HCN, EHR,
// EMR, SSN, MR, HC, PT and Pat may have spaces, hyphens or dots between their letters ("M-R-N 0042"); Patient, Chart and
// Record are whole words; then optionally No, Num, Number or ID, then a digit. The prefix starts the text or follows a
// separator, so a postal number's country suffix ("EA 123456785 PT") is not a prefix. The same cases are tested on
// both sides (db/admin/test/tube_location_partner_shipments_round2.test.js).
const CLINICAL_PREFIX = new RegExp("(^|[^A-Z0-9])(" +
  "M[^A-Z0-9]*R[^A-Z0-9]*N|N[^A-Z0-9]*H[^A-Z0-9]*[CI]|H[^A-Z0-9]*C[^A-Z0-9]*N|E[^A-Z0-9]*[HM][^A-Z0-9]*R|S[^A-Z0-9]*S[^A-Z0-9]*N" +
  "|PATIENT|CHART|RECORD|PAT|M[^A-Z0-9]*R|H[^A-Z0-9]*C|P[^A-Z0-9]*T" +
  ")[^A-Z0-9]*((NO|NUM|NUMBER|ID)[^A-Z0-9]*)?[0-9]");
export const namesAClinicalRecord = (text: string | null | undefined) => CLINICAL_PREFIX.test((text ?? "").normalize("NFKC").toUpperCase());

// 0084 (ASTR19), as admin.partner_recipient_refused: one rule for the partner recipient at reception and in a shipment.
export const partnerRecipientRefused = (text: string | null | undefined) =>
  hasRecordNumberDigits(text) || looksLikeEmailAddress(text ?? "") || namesAClinicalRecord(text);
// A stored recipient the rules refuse (written before them) is never shown.
export const RECIPIENT_HIDDEN = "a partner centre recorded in a way the current rules refuse";
export const shownRecipient = (text: string | null | undefined) => text && partnerRecipientRefused(text) ? RECIPIENT_HIDDEN : text ?? null;

const freeText = (value: string, label: string, max: number, required: string): string | null => {
  const text = value.trim();
  if (!text) return required;
  if (text.length > max) return `${label} is ${max} characters at most.`;
  if (hasRecordNumberDigits(text)) return `${label} must not contain a medical record number.`;
  // 0083 (ASTR11): nor an email address (admin.looks_like_email_address, 0076).
  if (looksLikeEmailAddress(text)) return `${label} must not contain an email address.`;
  // 0084 (ASTR11): nor an explicit clinical prefix ("MRN 0042" in who confirmed).
  return namesAClinicalRecord(text) ? `${label} must not name a medical record or a patient.` : null;
};

// As admin.tracking_names_a_record (0084: admin.names_a_clinical_record).
export const trackingNamesARecord = (text: string) => namesAClinicalRecord(text);

// The aliquot codes typed, one per line (or separated by commas or spaces), upper case, each once.
export const aliquotCodes = (text: string) => [...new Set(text.split(/[\s,;]+/).map(code => code.trim().toUpperCase()).filter(Boolean))];

export function shipmentProblem(input: ShipmentInput, today: string): string | null {
  const partner = freeText(input.partner, "The partner centre", MAX_PARTNER, "Enter the partner centre.");
  if (partner) return partner;
  if (!isCalendarDate(input.sentOn)) return "Enter the date it was sent.";
  if (input.sentOn > today) return "The date sent cannot be in the future.";
  const carrier = freeText(input.carrier, "The carrier", MAX_CARRIER, "Enter the carrier.");
  if (carrier) return carrier;
  if (input.trackingNumber.trim() && !TRACKING.test(input.trackingNumber.trim())) return "A tracking number is letters, digits, spaces and hyphens, 40 at most.";
  if (input.trackingNumber.trim() && trackingNamesARecord(input.trackingNumber.trim())) return "A tracking number must not name a medical record or a patient.";
  if (!input.packedBy) return "Choose who packed it from the lab staff.";
  const bad = input.aliquotCodes.find(code => !ALIQUOT.test(code));
  if (bad) return `${bad} is not an aliquot code (like ORD041-S001-A1).`;
  const items = new Set(input.visitIds).size + input.aliquotCodes.length;
  if (items === 0) return "Choose the tubes or aliquots it contained.";
  if (items > MAX_ITEMS) return `A shipment holds ${MAX_ITEMS} tubes and aliquots at most.`;
  return null;
}

export function receiptProblem(receivedOn: string, confirmedBy: string, sentOn: string | null, today: string): string | null {
  if (!isCalendarDate(receivedOn)) return "Enter the date it was received.";
  if (receivedOn > today) return "The date received cannot be in the future.";
  if (sentOn && receivedOn < sentOn) return `The date received is before the date sent (${sentOn}).`;
  return freeText(confirmedBy, "Who confirmed it", MAX_PARTNER, "Enter who confirmed the receipt.");
}

// 0089: archiving a shipment recorded by mistake needs a reason, under the rules of the shipment's other texts.
export const archiveProblem = (reason: string): string | null =>
  freeText(reason, "The reason", MAX_PARTNER, "Enter why the shipment is archived.");

// The shipments whose receipt is not confirmed yet, oldest first.
export const unconfirmed = (shipments: readonly PartnerShipment[]) =>
  shipments.filter(item => !item.receiptConfirmedOn).sort((a, b) => a.sentOn.localeCompare(b.sentOn) || a.partner.localeCompare(b.partner));

// The demo's admin.create_partner_shipment: a tube or aliquot already in another shipment is refused.
// recipients: the partner centre each tube was asked for (0051), checked as the database does (0083, ASTR8: in any case).
export function createDemoShipment(shipments: readonly PartnerShipment[], input: ShipmentInput, tubes: ReadonlyMap<string, string>, id: string,
  recipients: ReadonlyMap<string, string | null> = new Map()): PartnerShipment[] {
  const visitIds = [...new Set(input.visitIds)];
  const unknown = visitIds.find(visit => !tubes.has(visit));
  if (unknown) throw new DataError("A tube chosen was not found.");
  for (const visit of visitIds) {
    const label = tubes.get(visit)!;
    const recipient = recipients.get(visit)?.trim();
    if (recipient && recipient.toLowerCase() !== input.partner.trim().toLowerCase()) {
      throw new DataError(partnerRecipientRefused(recipient)
        ? `Tube ${label} was asked for ${RECIPIENT_HIDDEN}: receive it again with the right partner centre, then record it.`
        : `Tube ${label} was asked for the partner centre "${recipient}": record it in a shipment to that centre.`);
    }
    const left = shipments.find(item => item.visitIds.includes(visit));
    if (left) throw new DataError(`Tube ${label} already left in the shipment sent on ${left.sentOn}.`);
  }
  for (const code of input.aliquotCodes) {
    const left = shipments.find(item => item.aliquots.includes(code));
    if (left) throw new DataError(`Aliquot ${code} already left in the shipment sent on ${left.sentOn}.`);
  }
  return [...shipments, {
    id, partner: input.partner.trim(), sentOn: input.sentOn, carrier: input.carrier.trim(), trackingNumber: input.trackingNumber.trim() || null,
    packedBy: input.packedBy, receiptConfirmedOn: null, receiptConfirmedBy: null,
    tubes: visitIds.map(visit => tubes.get(visit)!), aliquots: [...input.aliquotCodes], visitIds,
  }];
}

// The demo's admin.confirm_partner_shipment_receipt: once.
export function confirmDemoReceipt(shipments: readonly PartnerShipment[], id: string, receivedOn: string, confirmedBy: string): PartnerShipment[] {
  const shipment = shipments.find(item => item.id === id);
  if (!shipment) throw new DataError("Shipment not found.");
  if (shipment.receiptConfirmedOn) throw new DataError(`The receipt of this shipment was already confirmed on ${shipment.receiptConfirmedOn}.`);
  return shipments.map(item => item.id === id ? { ...item, receiptConfirmedOn: receivedOn, receiptConfirmedBy: confirmedBy.trim() } : item);
}

// The demo's admin.archive_partner_shipment (0089): a live shipment not confirmed yet leaves the list, so its tubes may
// leave again (the demo keeps live shipments only).
export function archiveDemoShipment(shipments: readonly PartnerShipment[], id: string): PartnerShipment[] {
  const shipment = shipments.find(item => item.id === id);
  if (!shipment) throw new DataError("Shipment not found.");
  if (shipment.receiptConfirmedOn) throw new DataError("The partner confirmed the receipt of this shipment: it cannot be archived.");
  return shipments.filter(item => item.id !== id);
}
