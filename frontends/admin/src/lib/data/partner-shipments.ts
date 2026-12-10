import "server-only";
import { looksLikeRecordNumber, shownPatientTerm } from "../atlas-file-name";
import { readRefusalMessage, refusalMessage, type Requester } from "../atlas-request";
import { getEnvironment } from "../environment";
import { labToday } from "../lab-time";
import { demoPeopleSeed } from "../people";
import {
  archiveDemoShipment, archiveProblem, confirmDemoReceipt, createDemoShipment, receiptProblem, shipmentProblem,
  type PartnerShipment, type ShipmentCandidate, type ShipmentInput,
} from "../partner-shipments";
import { DataError } from "../samples";
import { dayHeading } from "../study-view";
import type { DemoState } from "../samples-demo";
import { readDemoPeople, readDemoState, writeDemoState, writeDemoStudies } from "./demo-store";
import { adminDb, demoStudyState, LAB_STAFF_ROLES, readPaged } from "./study-intake";

// Shipments to the partner centre (0082, risk 16), for /partner-shipments (lab staff). Live mode reads
// admin.partner_shipment and admin.partner_shipment_item (RLS: lab staff only) with the tubes' patients and the
// aliquots' codes, and writes only through admin.create_partner_shipment, admin.confirm_partner_shipment_receipt and
// admin.archive_partner_shipment (0089) (the roles that receive tubes; the database checks the role, the dates, the
// contents and the record-number rule again).
// Demo mode keeps this browser's shipments in the demo store.
const live = () => !getEnvironment().mock;
type Clients = readonly { id: string; name: string }[];
export type PartnerShipmentsView = { shipments: PartnerShipment[]; candidates: ShipmentCandidate[]; packers: Requester[] };

type DemoShipments = DemoState & { partnerShipments?: PartnerShipment[] };
async function demoShipments(): Promise<PartnerShipment[]> {
  return (await readDemoState() as DemoShipments).partnerShipments ?? [];
}
async function writeDemoShipments(partnerShipments: PartnerShipment[]) {
  await writeDemoState({ ...await readDemoState(), partnerShipments } as DemoShipments);
}

// 0083 (ASTR10): a stored patient code the patient rule refuses (0050's legacy record-number-shaped codes, a long bare
// number) is never shown: shownPatientTerm, as every patient term a page shows.
const tubeLabel = (code: string, day: number | null, clientName: string) =>
  `${shownPatientTerm(code) ?? code} · ${day === null ? "Day pending" : dayHeading(day)} · ${clientName}`;

type ShipmentRow = { id: string; partner: string; sent_on: string; carrier: string; tracking_number: string | null; packed_by: string;
  receipt_confirmed_on: string | null; receipt_confirmed_by: string | null };
type ItemRow = { id: string; shipment_id: string; visit_id: string | null; aliquot_id: string | null };
type VisitRow = { id: string; client_id: string; day: number | null; partner_recipient?: string | null; patient: { code: string } | { code: string }[] | null };

// The lab staff who may have packed it (admin.is_lab_staff: Owner, Admin, Operator), by name.
async function packers(): Promise<Requester[]> {
  const byName = (a: Requester, b: Requester) => a.name.localeCompare(b.name);
  if (live()) {
    const db = await adminDb();
    const staff = await db.from("lab_staff").select("user_id, display_name").in("role", [...LAB_STAFF_ROLES]).is("archived_at", null);
    if (staff.error) return [];
    return ((staff.data ?? []) as { user_id: string; display_name: string | null }[])
      .map((row): Requester => ({ userId: row.user_id, name: row.display_name || `User ${row.user_id.slice(0, 8)}`, kind: "lab_staff" })).sort(byName);
  }
  const people = ((await readDemoPeople()) ?? demoPeopleSeed()).people;
  return people.filter(person => !person.archivedAt && person.kind === "lab_staff" && (LAB_STAFF_ROLES as readonly string[]).includes(person.role))
    .map((person): Requester => ({ userId: person.userId, name: person.name, kind: "lab_staff" })).sort(byName);
}

export async function getPartnerShipments(clients: Clients): Promise<PartnerShipmentsView> {
  const clientName = (id: string) => clients.find(client => client.id === id)?.name ?? "Another client";
  if (live()) {
    const db = await adminDb();
    const rows = await readPaged<ShipmentRow>(() => db.from("partner_shipment")
      .select("id, partner, sent_on, carrier, tracking_number, packed_by, receipt_confirmed_on, receipt_confirmed_by").is("archived_at", null).order("id"), { byId: true });
    const lines = await readPaged<ItemRow>(() => db.from("partner_shipment_item").select("id, shipment_id, visit_id, aliquot_id").is("archived_at", null).order("id"), { byId: true });
    // The tubes asked for the partner centre (0051), live, with their patients; and the ones the shipments hold.
    const asked = await readPaged<VisitRow>(() => db.from("visit").select("id, client_id, day, partner_recipient, patient!inner(code, archived_at)")
      .contains("requested_for", ["partner_centre"]).is("archived_at", null).is("patient.archived_at", null).order("id"), { byId: true });
    // 0083 (ASTR12): only the lines of live shipments (an archived shipment's tubes may leave again, as the database lets
    // them).
    const liveShipments = new Set(rows.map(row => row.id));
    const items = lines.filter(item => liveShipments.has(item.shipment_id));
    const shippedVisits = [...new Set(items.flatMap(item => item.visit_id ? [item.visit_id] : []))];
    const known = new Map(asked.map(row => [row.id, row]));
    const missing = shippedVisits.filter(id => !known.has(id));
    for (let i = 0; i < missing.length; i += 100) {
      const more = await db.from("visit").select("id, client_id, day, patient(code)").in("id", missing.slice(i, i + 100));
      if (more.error) throw new DataError(readRefusalMessage(more.error));
      for (const row of (more.data ?? []) as VisitRow[]) known.set(row.id, row);
    }
    const aliquotIds = [...new Set(items.flatMap(item => item.aliquot_id ? [item.aliquot_id] : []))];
    const codes = new Map<string, string>();
    for (let i = 0; i < aliquotIds.length; i += 100) {
      const more = await db.from("aliquot").select("id, aliquot_code").in("id", aliquotIds.slice(i, i + 100));
      if (more.error) throw new DataError(readRefusalMessage(more.error));
      for (const row of (more.data ?? []) as { id: string; aliquot_code: string }[]) codes.set(row.id, row.aliquot_code);
    }
    const label = (visitId: string) => {
      const row = known.get(visitId);
      const patient = row && (Array.isArray(row.patient) ? row.patient[0] : row.patient);
      return row && patient ? tubeLabel(patient.code, row.day, clientName(row.client_id)) : "A tube no longer listed";
    };
    const shipments = rows.map((row): PartnerShipment => {
      const own = items.filter(item => item.shipment_id === row.id);
      const visitIds = own.flatMap(item => item.visit_id ? [item.visit_id] : []);
      return {
        id: row.id, partner: row.partner, sentOn: row.sent_on, carrier: row.carrier, trackingNumber: row.tracking_number, packedBy: row.packed_by,
        receiptConfirmedOn: row.receipt_confirmed_on, receiptConfirmedBy: row.receipt_confirmed_by,
        tubes: visitIds.map(label), aliquots: own.flatMap(item => item.aliquot_id ? [codes.get(item.aliquot_id) ?? "An aliquot no longer listed"] : []), visitIds,
      };
    }).sort((a, b) => b.sentOn.localeCompare(a.sentOn));
    const shipped = new Set(shippedVisits);
    const candidates = asked.filter(row => !shipped.has(row.id)).map((row): ShipmentCandidate => ({
      visitId: row.id, label: label(row.id), clientName: clientName(row.client_id), partnerRecipient: row.partner_recipient ?? null,
    }));
    return { shipments, candidates, packers: await packers() };
  }
  const [shipments, state] = await Promise.all([demoShipments(), demoStudyState()]);
  const shipped = new Set(shipments.flatMap(item => item.visitIds));
  const candidates = demoTubes(state, clients).filter(tube => !shipped.has(tube.visitId));
  return { shipments: [...shipments].sort((a, b) => b.sentOn.localeCompare(a.sentOn)), candidates, packers: await packers() };
}

// The demo's tubes asked for the partner centre (live patients of the session's clients).
function demoTubes(state: Awaited<ReturnType<typeof demoStudyState>>, clients: Clients): ShipmentCandidate[] {
  return state.visits.flatMap(visit => {
    const patient = state.patients.find(item => item.id === visit.patientId);
    const client = patient && clients.find(item => item.id === patient.clientId);
    return patient && client && visit.requestedFor?.includes("partner_centre")
      ? [{ visitId: visit.id, label: tubeLabel(patient.code, visit.day, client.name), clientName: client.name, partnerRecipient: visit.partnerRecipient ?? null }] : [];
  });
}

// A tube or aliquot already in another shipment (23505): the database's sentence (a patient code and day, or an aliquot
// code, and the date), unless what precedes the date reads like a record number.
const LEFT = /^(.*) already left in the shipment sent on \d{4}-\d{2}-\d{2}$/;
const writeRefusal = (error: { code?: string; message: string }) => {
  const named = error.code === "23505" ? LEFT.exec(error.message) : null;
  return new DataError(named && !looksLikeRecordNumber(named[1]) ? `${error.message}.` : refusalMessage(error));
};

export async function createPartnerShipment(clients: Clients, input: ShipmentInput): Promise<void> {
  const problem = shipmentProblem(input, labToday());
  if (problem) throw new DataError(problem);
  if (!(await packers()).some(person => person.userId === input.packedBy)) throw new DataError("Choose who packed it from the lab staff.");
  if (live()) {
    const db = await adminDb();
    let aliquotIds: string[] = [];
    if (input.aliquotCodes.length) {
      // 0084 (ASTR7): 100 codes per read (a short URL) and page by page in id order (PostgREST's row cap), so no code
      // that exists is reported missing.
      const rows: { id: string; aliquot_code: string }[] = [];
      for (let i = 0; i < input.aliquotCodes.length; i += 100) {
        const chunk = input.aliquotCodes.slice(i, i + 100);
        rows.push(...await readPaged<{ id: string; aliquot_code: string }>(() => db.from("aliquot").select("id, aliquot_code").in("aliquot_code", chunk).order("id"), { byId: true }));
      }
      const unknown = input.aliquotCodes.find(code => !rows.some(row => row.aliquot_code === code));
      if (unknown) throw new DataError(`Aliquot ${unknown} was not found.`);
      aliquotIds = rows.map(row => row.id);
    }
    const { error } = await db.rpc("create_partner_shipment", {
      p_partner: input.partner, p_sent_on: input.sentOn, p_carrier: input.carrier, p_tracking_number: input.trackingNumber.trim() || null,
      p_packed_by: input.packedBy, p_visit_ids: [...new Set(input.visitIds)], p_aliquot_ids: aliquotIds,
    });
    if (error) throw writeRefusal(error);
    return;
  }
  const state = await demoStudyState();
  const offered = demoTubes(state, clients);
  const tubes = new Map(offered.map(tube => [tube.visitId, tube.label]));
  // 0084 (ASTR8): the partner centre each tube was asked for, as the database checks it.
  const recipients = new Map(offered.map(tube => [tube.visitId, tube.partnerRecipient]));
  await writeDemoShipments(createDemoShipment(await demoShipments(), input, tubes, crypto.randomUUID(), recipients));
  // 0083 (ASTR5): what left holds no place, as admin.create_partner_shipment archives it.
  const shipped = new Set(input.visitIds);
  if (state.visits.some(visit => shipped.has(visit.id) && visit.location)) {
    await writeDemoStudies({ ...state, visits: state.visits.map(visit => shipped.has(visit.id) && visit.location ? { ...visit, location: null } : visit) });
  }
}

export async function confirmPartnerShipmentReceipt(id: string, receivedOn: string, confirmedBy: string): Promise<void> {
  if (live()) {
    const problem = receiptProblem(receivedOn, confirmedBy, null, labToday());
    if (problem) throw new DataError(problem);
    const { error } = await (await adminDb()).rpc("confirm_partner_shipment_receipt", { p_shipment_id: id, p_received_on: receivedOn, p_confirmed_by: confirmedBy });
    if (error) throw writeRefusal(error);
    return;
  }
  const shipments = await demoShipments();
  const problem = receiptProblem(receivedOn, confirmedBy, shipments.find(item => item.id === id)?.sentOn ?? null, labToday());
  if (problem) throw new DataError(problem);
  await writeDemoShipments(confirmDemoReceipt(shipments, id, receivedOn, confirmedBy));
}
// 0089: a shipment recorded by mistake, not confirmed yet, is archived with a reason; its tubes and aliquots may leave
// again. The places they held when it was recorded are not restored: a tube is placed again from its tube page, an
// aliquot waits for a box in Storage.
export async function archivePartnerShipment(id: string, reason: string): Promise<void> {
  const problem = archiveProblem(reason);
  if (problem) throw new DataError(problem);
  if (live()) {
    const { error } = await (await adminDb()).rpc("archive_partner_shipment", { p_shipment_id: id, p_reason: reason });
    if (error) throw writeRefusal(error);
    return;
  }
  await writeDemoShipments(archiveDemoShipment(await demoShipments(), id));
}
