// Where a received tube (the mother tube, a visit) is (0082, risk 15): an optional freezer, box and position, in the
// freezer and box catalog of Storage (0041). Set at "Receive a tube" or on the tube's page (set, change, clear with a
// reason). Pure functions: the checks the pages make before the store (the database checks them again: one tube per
// position across Storage, Receive shipment and received tubes; an archived freezer refused; a box kept in another
// freezer refused) and the demo's version of admin.set_visit_location. Data layer: data/studies.ts, data/tube-location.ts.
import { looksLikeRecordNumber } from "./atlas-file-name";
import { looksLikeEmailAddress } from "./atlas-exclusion";
import { namesAClinicalRecord } from "./partner-shipments";
import { DataError } from "./samples";
import type { Visit } from "./study";
import { cellKey, normalPosition } from "./visual-map";

// freezerName: as the catalog names it when read; null when the freezer is no longer listed.
export type TubeLocation = { freezerId: string; freezerName: string | null; box: string; position: string };
export type LocationInput = { freezerId: string; box: string; position: string };

export const LOCATION_PARTIAL = "Choose the freezer, the box and the position, or none of them.";
export const LOCATION_NEEDED = "Choose the freezer, the box and the position.";
// 0084 (ASTR21): the places could not be read; nothing is offered to change until a read succeeds.
export const LOCATION_UNREAD = "Not read right now: reload the page before changing where this tube is.";
const MAX_BOX = 120;
const MAX_POSITION = 40;

// 0084 (ASTR20): a box or position that names a patient record or an email address (admin.storage_label_refused).
export const storageLabelRefused = (text: string) => namesAClinicalRecord(text) || looksLikeEmailAddress(text);
export const BOX_LABEL_REFUSED = "A box label must not name a patient record or an email address: choose another label.";
export const POSITION_REFUSED = "A position must not name a patient record or an email address: choose another position.";

// All three (trimmed) or none: { location: null } for none.
export function readLocation(input: { freezerId?: unknown; box?: unknown; position?: unknown } | null | undefined):
  { ok: true; location: LocationInput | null } | { ok: false; error: string } {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const freezerId = text(input?.freezerId), box = text(input?.box), position = text(input?.position);
  const given = [freezerId, box, position].filter(Boolean).length;
  if (given === 0) return { ok: true, location: null };
  if (given < 3) return { ok: false, error: LOCATION_PARTIAL };
  if (box.length > MAX_BOX) return { ok: false, error: `The box is ${MAX_BOX} characters at most.` };
  if (position.length > MAX_POSITION) return { ok: false, error: `The position is ${MAX_POSITION} characters at most.` };
  // 0084 (ASTR20): as admin.storage_label_refused, never repeated.
  if (storageLabelRefused(box)) return { ok: false, error: BOX_LABEL_REFUSED };
  if (storageLabelRefused(position)) return { ok: false, error: POSITION_REFUSED };
  // 0084 (ASTR3): the position as Storage writes a grid cell (c-04 → C4), the key every holder is compared by.
  return { ok: true, location: { freezerId, box, position: normalPosition(position) } };
}

// "Freezer F1 · box MOTHER-1 · position B3".
export const locationText = (location: Pick<TubeLocation, "freezerName" | "box" | "position">) =>
  `${location.freezerName ?? "Freezer no longer listed"} · box ${location.box} · position ${location.position}`;

const sameSlot = (a: Pick<LocationInput, "box" | "position">, b: Pick<LocationInput, "box" | "position">) =>
  a.box.trim().toUpperCase() === b.box.trim().toUpperCase() && cellKey(a.position) === cellKey(b.position);

// admin.set_visit_location over the demo's tubes: a live freezer of the catalog, a position no other live tube holds (any
// case); the same place again changes nothing. The demo does not check Storage's aliquots (the database does).
// shippedOn: the date sent of a live shipment holding the tube, if any (0084, ASTR5: what left has no place).
export function placeDemoTube(visits: readonly Visit[], visitId: string, input: LocationInput,
  freezers: readonly { id: string; name: string }[], shippedOn: string | null = null): Visit[] {
  if (shippedOn) throw new DataError(`This tube left in the shipment to the partner centre sent on ${shippedOn}: it has no place in the lab.`);
  const freezer = freezers.find(item => item.id === input.freezerId);
  if (!freezer) throw new DataError("Choose a freezer from the list.");
  const holder = visits.find(item => item.id !== visitId && item.location && sameSlot(item.location, input));
  if (holder) throw new DataError(`Box ${input.box} position ${input.position} holds a received tube (Receive a tube); choose another position.`);
  return visits.map(item => item.id !== visitId ? item
    : item.location && sameSlot(item.location, input) ? item
    : { ...item, location: { freezerId: freezer.id, freezerName: freezer.name, box: input.box, position: input.position } });
}

// A position another holder took (PT409, admin.refuse_shared_slot): the database's own sentence (it names the box, the
// position and an aliquot or sample code, never a patient), unless it reads like a record number; null otherwise.
export function slotRefusal(error: { code?: string; message: string } | null | undefined): string | null {
  if (error?.code !== "PT409" || looksLikeRecordNumber(error.message) || error.message.length > 300) return null;
  return /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
}
