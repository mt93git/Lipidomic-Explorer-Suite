// A visit's requests (0051, docs/integration/admin-atlas-bridge.md): who asked for the tube, what it is for (the
// Behaviour Atlas, a partner centre and its recipient) and its reception date; the Atlas token is issued the first time
// the visit is requested for the Atlas. Pure functions: the checks "Receive a tube" makes before the store, the labels
// the pages show, and the demo's stand-ins for admin.guard_atlas_visit with the same refusals.
import { atlasLabel, atlasLabelCollision, isCalendarDate, looksLikeRecordNumber } from "./atlas-file-name";
import { partnerRecipientRefused, shownRecipient } from "./partner-shipments";
import { DataError } from "./samples";
import type { Patient, Visit } from "./study";

// lipidomics (0055, U3): the tube is wanted for Lipidomics; it only records the request (the derived samples are still
// registered in an order through the Sample registry).
export const REQUEST_DESTINATIONS = ["behaviour_atlas", "partner_centre", "lipidomics"] as const;
export type RequestDestination = (typeof REQUEST_DESTINATIONS)[number];
export const destinationLabels: Record<RequestDestination, string> = { behaviour_atlas: "Behaviour Atlas", partner_centre: "Partner centre", lipidomics: "Lipidomics" };
const ATLAS: RequestDestination = "behaviour_atlas";
const PARTNER: RequestDestination = "partner_centre";
const LIPIDOMICS: RequestDestination = "lipidomics";

// The new arguments of admin.receive_tube (p_requested_by, p_requested_for, p_partner_recipient, p_received_on).
export type RequestInput = { requestedBy: string | null; requestedFor: string[]; partnerRecipient: string | null; receivedOn: string | null };
// Someone who may ask for a tube: lab staff, or a live member of the tube's client.
export type Requester = { userId: string; name: string; kind: "lab_staff" | "client_member" };

export const RECIPIENT_REQUIRED = "A partner recipient is required for a partner centre request";
export const RECIPIENT_RECORD_NUMBER = "The partner recipient must not contain a medical record number";
// 0084 (ASTR19): the rule of a shipment's partner centre (admin.partner_recipient_refused), never repeating the text.
export const RECIPIENT_REFUSED = "The partner recipient must not contain a medical record number, a patient record or an email address";
const MAX_RECIPIENT = 200;

// What "Receive a tube" refuses before reaching the store (the database checks it all again).
export function receptionProblem(input: RequestInput): string | null {
  if (input.requestedBy !== null && !/^[A-Za-z0-9-]{1,64}$/.test(input.requestedBy)) return "Choose who asked for the tube from the list.";
  if (!input.requestedFor.every(item => (REQUEST_DESTINATIONS as readonly string[]).includes(item))) return "Choose what the tube is for from the list.";
  if (input.receivedOn !== null && !isCalendarDate(input.receivedOn)) return "Enter the reception date as a calendar date.";
  const recipient = input.partnerRecipient?.trim() ?? "";
  if (input.requestedFor.includes(PARTNER) && !recipient) return RECIPIENT_REQUIRED;
  if (looksLikeRecordNumber(recipient)) return RECIPIENT_RECORD_NUMBER;
  if (partnerRecipientRefused(recipient)) return RECIPIENT_REFUSED;
  if (recipient.length > MAX_RECIPIENT) return `The partner recipient must be ${MAX_RECIPIENT} characters at most.`;
  return null;
}

// The partner centre of a request as shown: a recipient stored before a check could catch it (typographic dashes,
// full-width digits) is never shown.
export const partnerText = (recipient: string | null | undefined) =>
  recipient && looksLikeRecordNumber(recipient) ? "recipient hidden: it looks like a record number" : shownRecipient(recipient);
// "Behaviour Atlas · Partner centre (Synthetic centre)", or "Nothing requested".
export function requestedForLabel(requestedFor: readonly string[] | undefined, recipient: string | null | undefined): string {
  const shown = partnerText(recipient);
  const labels = REQUEST_DESTINATIONS.filter(item => requestedFor?.includes(item))
    .map(item => item === PARTNER && shown ? `${destinationLabels[item]} (${shown})` : destinationLabels[item]);
  return labels.length ? labels.join(" · ") : "Nothing requested";
}
export const isAtlasRequested = (visit: Pick<Visit, "requestedFor">) => Boolean(visit.requestedFor?.includes(ATLAS));

// One rule for Receive a tube and the patient page (point 6): the file name is offered for a visit with a token while its
// Atlas request is active, and only from what the database stored. Null when it is offered, else why it is not.
export const REQUEST_REMOVED = "The Atlas request was removed: no file name is offered.";
export const NOT_READ_BACK = "The stored patient code and requests of this tube could not be read back: no file name is offered.";
export function fileNameWithheld(visit: { requestedFor: readonly string[] | null | undefined; readBack?: boolean }): string | null {
  if (visit.readBack === false || !visit.requestedFor) return NOT_READ_BACK;
  return visit.requestedFor.includes(ATLAS) ? null : REQUEST_REMOVED;
}

// ---------------------------------------------------------------- what a refusal of the database may say

// A date correction always carries a date (review round 2, A33).
export const CORRECTION_NEEDS_DATE = "A correction requires a valid reception date: the date is never emptied.";
export const PENDING_DATE_TAKEN = "This patient already has a visit with the day pending received on that date.";
const PERMISSION = "You do not have permission to do this for this client.";
const GENERIC = "The database refused the change. Nothing was saved.";
// The answer of a write did not arrive (no SQLSTATE and no PostgREST code: the network, a gateway, a timeout): the
// database may have committed it, so the page never says that nothing was saved (review round 2, A28).
export const SAVE_NOT_CONFIRMED = "The save could not be confirmed. Look at the patient's page before trying again.";
const ANSWERED = /^(?:[0-9A-Z]{5}|PGRST\d+)$/;
// The codes our functions raise with a sentence written for the page (0047, 0050, 0051). Anything else (a type error, a
// constraint, a crash) is said in our words: a raw message would repeat the value received or name an index.
const OWN_MESSAGES = new Set(["22023", "55000", "P0001", "P0002", "23514"]);
const INTERNAL = /relation|constraint|index|violates|syntax|invalid input|column|function|schema|\buuid\b|"|[0-9a-f]{8}-[0-9a-f]{4}-/i;
export function refusalMessage(error: { code?: string; message: string }): string {
  if (error.code === "42501" || /permission denied|row-level security/i.test(error.message)) return PERMISSION;
  if (!error.code || !ANSWERED.test(error.code)) return SAVE_NOT_CONFIRMED;
  if (error.code === "23505" && /visit_pending_reception/.test(error.message)) return PENDING_DATE_TAKEN;
  if (/not found/i.test(error.message) && (error.code === "P0002" || INTERNAL.test(error.message))) return "That record was not found. Reload the page.";
  if (OWN_MESSAGES.has(error.code) && !INTERNAL.test(error.message) && !looksLikeRecordNumber(error.message)) return error.message;
  return GENERIC;
}
// A read of these screens that failed: never its raw message (a schema-cache error names an internal table, review
// round 2, A31).
export const READ_FAILED = "The records could not be read. Reload the page.";
export const readRefusalMessage = (error: { code?: string; message: string }): string =>
  error.code === "42501" || /permission denied|row-level security/i.test(error.message) ? PERMISSION : READ_FAILED;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

// ---------------------------------------------------------------- demo (admin.guard_atlas_visit, merge_visit_requests)

const ALPHABET = "BCDFGHJKLMNPQRSTVWXZ23456789";
// T- and five of the 28 characters, each equally likely (bytes 252 to 255 are drawn again, as the database does).
export function newAtlasToken(): string {
  let token = "T-";
  while (token.length < 7) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < 252) token += ALPHABET[byte % 28];
  }
  return token;
}

// taken: the tokens other visits already hold (the database's UNIQUE retries on a collision; so does the demo).
// author: the signed-in user, who the database stamps as the Lipidomics requester (auth.uid(), 0055).
// others (0064): los códigos de los demás pacientes del cliente del paciente (otherPatientCodes), para el choque de etiquetas.
export type DemoIssuance = { token?: () => string; id: () => string; now?: string; taken?: ReadonlySet<string>; author?: string | null; others?: readonly string[] };
export const takenTokens = (visits: readonly Pick<Visit, "tubeToken">[]): Set<string> => new Set(visits.flatMap(visit => visit.tubeToken ? [visit.tubeToken] : []));
// Los códigos de los demás pacientes del mismo cliente (el demo no archiva pacientes: todos están vivos).
export const otherPatientCodes = (patients: readonly Pick<Patient, "id" | "clientId" | "code">[], patient: Pick<Patient, "id" | "clientId">): string[] =>
  patients.filter(item => item.clientId === patient.clientId && item.id !== patient.id).map(item => item.code);

function freshToken(issuance: DemoIssuance): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const token = (issuance.token ?? newAtlasToken)();
    if (!issuance.taken?.has(token)) return token;
  }
  throw new DataError("No free Atlas token could be drawn. Try again.");
}

// Request the visit for the Atlas: a token and its issue the first time (refused, with the database's words, for a
// patient code that is not a bridge code, a visit without a reception date or a day outside 0 to 999).
// 0064: decide la etiqueta del Atlas (un donante antiguo D-7 se envía como Donor-7), y se rechaza, como en la base de
// datos, cuando otro paciente vivo del cliente ya se envía con esa etiqueta.
export function requestDemoAtlas(visit: Visit, patientCode: string, issuance: DemoIssuance): Visit {
  if (isAtlasRequested(visit)) return visit;
  if (atlasLabel(patientCode) === null) throw new DataError("The patient code is not an Atlas bridge code");
  const clash = atlasLabelCollision(patientCode, issuance.others ?? []);
  if (clash) throw new DataError(`Another patient of this client is sent to the Atlas as ${clash}`);
  if (!isCalendarDate(visit.receivedOn)) throw new DataError("Enter a valid reception date before requesting the Atlas");
  if (visit.day !== null && (visit.day < 0 || visit.day > 999)) throw new DataError("The Atlas visit day must be between 0 and 999");
  const fresh = !visit.tubeToken;
  return {
    ...visit,
    requestedFor: [...new Set([...(visit.requestedFor ?? []), ATLAS])].sort(),
    tubeToken: fresh ? freshToken(issuance) : visit.tubeToken,
    tubeIssue: fresh ? issuance.id() : visit.tubeIssue,
    atlasRequestedAt: visit.atlasRequestedAt ?? issuance.now ?? new Date().toISOString(),
  };
}

// Remove the Atlas request (admin.set_visit_atlas_request(false)): the token stays, the time of the removal is kept.
export function clearDemoAtlasRequest(visit: Visit, now = new Date().toISOString()): Visit {
  if (!isAtlasRequested(visit)) return visit;
  return { ...visit, requestedFor: (visit.requestedFor ?? []).filter(item => item !== ATLAS), requestClearedAt: now };
}

// A reception's requests merged into its visit: what it is for is the union, the first requester stays, a new recipient
// replaces the old one; asking for the Atlas issues the token as requestDemoAtlas does.
export function mergeDemoRequests(visit: Visit, patientCode: string, input: Omit<RequestInput, "receivedOn">, issuance: DemoIssuance): Visit {
  const merged: Visit = {
    ...visit,
    requestedBy: visit.requestedBy ?? input.requestedBy,
    requestedFor: [...new Set([...(visit.requestedFor ?? []), ...input.requestedFor.filter(item => item !== ATLAS)])].sort(),
    partnerRecipient: input.partnerRecipient?.trim() || visit.partnerRecipient || null,
  };
  if (merged.requestedFor?.includes(PARTNER) && !merged.partnerRecipient) throw new DataError(RECIPIENT_REQUIRED);
  if (looksLikeRecordNumber(merged.partnerRecipient)) throw new DataError(RECIPIENT_RECORD_NUMBER);
  // 0084 (ASTR19): checked when it changes (an older recipient stays readable until it is corrected).
  if (merged.partnerRecipient !== visit.partnerRecipient && partnerRecipientRefused(merged.partnerRecipient)) throw new DataError(RECIPIENT_REFUSED);
  const stamped = stampDemoLipidomics(visit, merged, issuance.author ?? null, issuance.now);
  return input.requestedFor.includes(ATLAS) ? requestDemoAtlas(stamped, patientCode, issuance) : stamped;
}

// admin.stamp_lipidomics_request (0055): who asked for Lipidomics and when, the first time it appears; never again.
function stampDemoLipidomics(before: Visit, after: Visit, author: string | null, now = new Date().toISOString()): Visit {
  if (before.requestedFor?.includes(LIPIDOMICS) || !after.requestedFor?.includes(LIPIDOMICS)) return after;
  return { ...after, lipidomicsRequestedBy: author, lipidomicsRequestedAt: now };
}

// admin.request_visit_lipidomics over the demo's visit: added once, with who and when; asking again changes nothing.
export function requestDemoLipidomics(visit: Visit, author: string | null, now?: string): Visit {
  if (visit.requestedFor?.includes(LIPIDOMICS)) return visit;
  return stampDemoLipidomics(visit, { ...visit, requestedFor: [...(visit.requestedFor ?? []), LIPIDOMICS].sort() }, author, now);
}
