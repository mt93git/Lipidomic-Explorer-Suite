import "server-only";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { isUuid, readRefusalMessage, refusalMessage, SAVE_NOT_CONFIRMED, type Requester } from "../atlas-request";
import { demoPeopleSeed } from "../people";
import { patientCodeKey, personKey } from "../sample-label";
import { getAppSession } from "../session";
import { seedDemoStudies, type DemoStudyState } from "../study";
import { CodeTakenError, intakeDraws, LABEL_TWIN_CHANGED, intakePatients, NewPersonConfirmError, patientKind, PersonChoiceError, receiveTubeInDemo, refuseTakenCode, rosterPatients, storedPatientCode, tubeComment, usualGap, ZERO_VARIANT_UNNAMED, ZeroVariantError, type ClientIntake, type ClientRoster, type RosterPatient, type TubeInput, type TubeResult } from "../study-intake";
import { createAdminClient } from "../supabase/server";
import { demoShippedVisits, readDemoPeople, readDemoState, readDemoStudies, writeDemoStudies } from "./demo-store";
import { demoFreezerList, readTubeLocations } from "./tube-location";
import { slotRefusal } from "../tube-location";

// "Receive a tube" (0045, 0047) for /receive: a client's tube, no study. Live mode reads admin.order, patient and visit
// through the signed-in user's client (RLS applies) and writes only through admin.receive_tube; demo mode keeps this
// browser's records in the demo store (seeded with the synthetic studies), as data/studies.ts does.
const live = () => !getEnvironment().mock;
const RECENT_ORDERS = 30;

type DbError = { code?: string; message: string };
export async function adminDb() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}
// A read refused: permission, or a sentence of ours; never the raw message (review round 2, A31).
export function refusal(error: DbError): DataError {
  return new DataError(readRefusalMessage(error));
}
export async function demoStudyState(): Promise<DemoStudyState> {
  return (await readDemoStudies()) ?? seedDemoStudies();
}

// The client's recent live orders (newest first, for "Arrived with order") and its patients with their tubes' days.
// Live mode reads the client's patients and tubes by client_id, page by page (as getPatientRoster); the archived
// patients' codes come apart (archived): the suggested code never offers one.
export async function getClientIntake(client: { id: string; name: string }): Promise<ClientIntake> {
  if (live()) {
    const db = await adminDb();
    const [orders, patients, visits] = await Promise.all([
      db.from("order").select("code, title").eq("client_id", client.id).is("archived_at", null).order("order_number", { ascending: false }).limit(RECENT_ORDERS),
      clientPatients(db, client.id),
      // Oldest first: the last one gives the kind preselected on Receive a tube (U2).
      readPaged<{ patient_id: string; day: number | null; received_on: string | null }>(() =>
        db.from("visit").select("patient_id, day, received_on").eq("client_id", client.id).is("archived_at", null).order("created_at").order("id")),
    ]);
    if (orders.error) throw refusal(orders.error);
    const patientRows = patients.filter(row => !row.archived_at);
    const tubes = visits.map(row => ({ patientId: row.patient_id, day: row.day, receivedOn: row.received_on }));
    const list = intakePatients(patientRows, tubes);
    return {
      client, patients: list, usualGap: usualGap(list), requesters: await getRequesters(client.id), draws: intakeDraws(patientRows, tubes),
      archived: patients.filter(row => row.archived_at).map(row => row.code),
      orders: ((orders.data ?? []) as { code: string; title: string | null }[]).map(row => ({ code: row.code, title: row.title ?? "" })),
    };
  }
  const state = await demoStudyState();
  const orders = applyDemoState(demoOrders, await readDemoState())
    .filter(order => order.clientId === client.id)
    .sort((a, b) => b.code.localeCompare(a.code))
    .slice(0, RECENT_ORDERS)
    .map(order => ({ code: order.code, title: order.description }));
  const own = state.patients.filter(patient => patient.clientId === client.id);
  const list = intakePatients(own, state.visits);
  return { client, orders, patients: list, usualGap: usualGap(list), requesters: await getRequesters(client.id), draws: intakeDraws(own, state.visits), archived: [] };
}

// La portada del personal (A3-16, revisión u20): los tubos de un cliente que cuenta, los de día pendiente y los recibidos
// desde `since` (un día del laboratorio, AAAA-MM-DD), vivos y de pacientes vivos, con el id del tubo y el código del
// paciente. En vivo, una sola consulta por cliente (página a página), no el cargador entero de Receive a tube. Solo hay
// día de recepción (admin.visit.received_on, 0051), no un instante.
export type RecentTube = { visitId: string; code: string; day: number | null; receivedOn: string | null };
type RecentTubeRow = { id: string; day: number | null; received_on: string | null; patient: { code: string } | { code: string }[] | null };
export async function getRecentTubes(client: { id: string }, since: string): Promise<RecentTube[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return [];
  if (live()) {
    const db = await adminDb();
    const rows = await readPaged<RecentTubeRow>(() => db.from("visit").select("id, day, received_on, patient!inner(code, archived_at)")
      .eq("client_id", client.id).is("archived_at", null).is("patient.archived_at", null).or(`day.is.null,received_on.gte.${since}`).order("id"), { byId: true });
    return rows.flatMap(row => {
      const patient = Array.isArray(row.patient) ? row.patient[0] : row.patient;
      return patient ? [{ visitId: row.id, code: patient.code, day: row.day, receivedOn: row.received_on }] : [];
    });
  }
  const state = await demoStudyState();
  const own = new Map(state.patients.filter(patient => patient.clientId === client.id).map(patient => [patient.id, patient.code]));
  return state.visits.flatMap(visit => own.has(visit.patientId) && (visit.day === null || (visit.receivedOn ?? "") >= since)
    ? [{ visitId: visit.id, code: own.get(visit.patientId)!, day: visit.day, receivedOn: visit.receivedOn ?? null }] : []);
}

// Every patient of the client, archived ones included (their codes stay taken), page by page by client_id.
type Db = Awaited<ReturnType<typeof adminDb>>;
function clientPatients(db: Db, clientId: string) {
  return readPaged<{ id: string; code: string; archived_at: string | null }>(() =>
    db.from("patient").select("id, code, archived_at").eq("client_id", clientId).order("id"), { byId: true });
}

// PostgREST answers RANGE_PAGE rows at most (its max-rows, 1000 by default): a read that can pass that goes page by
// page, in a stable order, as data/audit.ts's readIn does. Also the patient page's Atlas marks (0055, data/studies.ts).
// A page may come back shorter than asked when the server's cap is lower (review of 2026-12-05): the next page starts
// after the rows received, until a page is empty. A backend that answers a non-empty page it already answered (the
// same rows by their stable keys: the id, else the whole row) would make that loop endless: it fails loudly instead
// (second review, finding 8).
// byId (ASTR49, 0071): for a query ordered by id alone, each page starts after the last id read (id > last) instead
// of at an offset: a row archived between two pages no longer shifts the next page and skips a row.
const RANGE_PAGE = 1000;
type Page = PromiseLike<{ data: unknown; error: DbError | null }>;
type Ranged = { range: (from: number, to: number) => Page; gt?: (column: string, value: string) => { range: (from: number, to: number) => Page } };
const rowKey = (row: unknown) => row && typeof row === "object" && "id" in row ? `id:${String((row as { id: unknown }).id)}` : JSON.stringify(row);
export async function readPaged<T>(query: () => Ranged, options: { byId?: boolean } = {}): Promise<T[]> {
  const out: T[] = [];
  const pages = new Set<string>();
  for (let from = 0; ;) {
    const last = options.byId && out.length ? String((out[out.length - 1] as { id: unknown }).id) : null;
    const q = query();
    if (last !== null && !q.gt) throw new DataError("This read needs a query that can start after an id.");
    const { data, error } = await (last !== null ? q.gt!("id", last).range(0, RANGE_PAGE - 1) : q.range(from, from + RANGE_PAGE - 1));
    if (error) throw refusal(error);
    const rows = (data ?? []) as T[];
    if (!rows.length) return out;
    const page = JSON.stringify(rows.map(rowKey));
    if (pages.has(page)) throw new DataError("The database answered the same page twice while reading page by page; nothing was read. Try again.");
    pages.add(page);
    out.push(...rows);
    from += rows.length;
  }
}

// The Patients page and the client page (U1, 2026-12-04): each client's patients with their tubes' days and clinical
// status, in the side panel's order. Live mode reads the client's patients and visits by client_id, by id, page by
// page (no in() over patient ids: its URL fails for a large client); demo mode reads the demo store.
export async function getPatientRoster(clients: readonly { id: string; name: string }[]): Promise<ClientRoster[]> {
  if (live()) {
    const db = await adminDb();
    return Promise.all(clients.map(async (client): Promise<ClientRoster> => {
      const [rows, visits] = await Promise.all([
        readPaged<{ id: string; code: string; status: RosterPatient["status"] }>(() =>
          db.from("patient").select("id, code, status").eq("client_id", client.id).is("archived_at", null).order("id"), { byId: true }),
        readPaged<{ id: string; patient_id: string; day: number | null; received_on: string | null }>(() =>
          db.from("visit").select("id, patient_id, day, received_on").eq("client_id", client.id).is("archived_at", null).order("id"), { byId: true }),
      ]);
      const tubes = visits.map(row => ({ patientId: row.patient_id, day: row.day, receivedOn: row.received_on }));
      return { client: { id: client.id, name: client.name }, patients: rosterPatients(rows, tubes) };
    }));
  }
  const state = await demoStudyState();
  return clients.map(client => ({
    client: { id: client.id, name: client.name },
    patients: rosterPatients(state.patients.filter(patient => patient.clientId === client.id), state.visits),
  }));
}

// Clients' Patients column: the number of live patients of each client (a count per client, no rows read).
export async function patientCounts(clientIds: readonly string[]): Promise<Record<string, number>> {
  if (live()) {
    const db = await adminDb();
    const counts = await Promise.all(clientIds.map(async id => {
      const { count, error } = await db.from("patient").select("id", { count: "exact", head: true }).eq("client_id", id).is("archived_at", null);
      if (error) throw refusal(error);
      return [id, count ?? 0] as const;
    }));
    return Object.fromEntries(counts);
  }
  const state = await demoStudyState();
  return Object.fromEntries(clientIds.map(id => [id, state.patients.filter(patient => patient.clientId === id).length]));
}

// Who may ask for a tube of this client (0051, requested_by): the lab's staff as admin.is_lab_staff counts them (live,
// role owner, admin or operator: a lab "member" is not), then the live members of THIS client, by name (review A8).
// Live mode reads them through the signed-in user's client (RLS applies); a refusal leaves the list empty (the field is
// optional), never the page broken.
export const LAB_STAFF_ROLES = ["owner", "admin", "operator"] as const;
export async function getRequesters(clientId: string): Promise<Requester[]> {
  const byName = (a: Requester, b: Requester) => a.kind !== b.kind ? (a.kind === "lab_staff" ? -1 : 1) : a.name.localeCompare(b.name);
  if (live()) {
    const db = await adminDb();
    const [staff, members] = await Promise.all([
      db.from("lab_staff").select("user_id, display_name").in("role", [...LAB_STAFF_ROLES]).is("archived_at", null),
      db.from("client_member").select("user_id, display_name").eq("client_id", clientId).is("archived_at", null),
    ]);
    const name = (row: { user_id: string; display_name: string | null }) => row.display_name || `User ${row.user_id.slice(0, 8)}`;
    type Row = { user_id: string; display_name: string | null };
    return [
      ...(staff.error ? [] : (staff.data ?? []) as Row[]).map((row): Requester => ({ userId: row.user_id, name: name(row), kind: "lab_staff" })),
      ...(members.error ? [] : (members.data ?? []) as Row[]).map((row): Requester => ({ userId: row.user_id, name: name(row), kind: "client_member" })),
    ].sort(byName);
  }
  const people = ((await readDemoPeople()) ?? demoPeopleSeed()).people;
  return people.filter(person => !person.archivedAt
    && (person.kind === "lab_staff" ? (LAB_STAFF_ROLES as readonly string[]).includes(person.role) : person.clientId === clientId))
    .map((person): Requester => ({ userId: person.userId, name: person.name, kind: person.kind })).sort(byName);
}

// admin.receive_tube: the client's patient (created if new) and the visit for that day, or a pending visit (day null).
export async function receiveTube(clientId: string, input: TubeInput): Promise<TubeResult> {
  if (live()) {
    const db = await adminDb();
    let orderId: string | null = null;
    if (input.orderCode) {
      const order = await db.from("order").select("id").eq("code", input.orderCode).eq("client_id", clientId).maybeSingle();
      if (order.error) throw refusal(order.error);
      if (!order.data) throw new DataError(`Order ${input.orderCode} is not an order of this client.`);
      orderId = (order.data as { id: string }).id;
    }
    // 0051: who asked, what for, the reception date (null: today in New York for a new visit; a reused visit keeps its own).
    // The requester goes to a uuid parameter: checked before the call (review A12).
    if (input.requestedBy != null && !isUuid(input.requestedBy)) throw new DataError("Choose who asked for the tube from the list.");
    // The standard name again (2026-12-04), never the browser's word: a person already stored in an old spelling
    // (Patient-31, D-24, P42) is recorded on that person, sent with its stored spelling; a new one gets P-<n> or
    // Donor-<n>. Two stored people the text names are refused before the call unless the page sent the one picked
    // (chosen, second review). Only that pick goes by its id, with p_patient_chosen (0061: the database checks it against
    // the client and the text and never renames it); a person only inferred from this read goes without an id, so the
    // database resolves it again inside the write and refuses when two people have the ID by then (review_u16 item 3).
    // confirmNew: the operator confirmed a new person beside a patient stored only as the bare number (item 4).
    // A text that is no person's ID by itself (P31D5) may be a stored code: it is looked up.
    // A suggested code is create-only (U2's review): the database decides it inside the write (0061: refused, before any
    // visit or token, when any patient of the client is that person), so two tabs cannot both create it; its refusal
    // offers the next free code from a fresh read. requestKey: a repeat of this confirmation (a lost answer) returns the
    // first answer and records nothing (0061).
    const readPeople = () => clientPatients(db, clientId);
    const rows = input.createOnly ? [] : await readPeople();
    const patientCode = storedPatientCode(input, rows.map(row => row.code));
    // A3-18 (revisión u21): el tubo de un donante no tiene día, sea cual sea el día enviado; se decide con la persona ya
    // resuelta (su ortografía guardada, D-7 incluido).
    const day = patientKind(patientCode) === "donor" ? null : input.day;
    const patientId = input.createOnly || !input.chosen || input.chosen !== patientCode ? null : rows.find(row => row.code === patientCode)?.id ?? null;
    let answer: { data: unknown; error: (DbError & { hint?: string | null; details?: string | null }) | null };
    try {
      // ASTR29 (0071): with the label it split, through admin.receive_tube_label (the same arguments, plus p_label).
      answer = await db.rpc(input.label ? "receive_tube_label" : "receive_tube", {
        ...(input.label ? { p_label: input.label } : {}),
        p_client_id: clientId, p_code: patientCode, p_day: day, p_order_id: orderId,
        p_requested_by: input.requestedBy ?? null, p_requested_for: input.requestedFor ?? [], p_partner_recipient: input.partnerRecipient ?? null,
        p_received_on: input.receivedOn ?? null, p_patient_id: patientId, p_create_only: input.createOnly === true,
        p_request_key: input.requestKey && isUuid(input.requestKey) ? input.requestKey : null,
        p_patient_chosen: patientId !== null, p_confirm_new: input.confirmNew === true,
        // 0082 (risk 15): the tube's place only when one was chosen, so a reception without one sends what it sent before.
        ...(input.location ? { p_freezer_id: input.location.freezerId, p_box: input.location.box, p_position: input.location.position } : {}),
      });
    } catch {
      throw new DataError(SAVE_NOT_CONFIRMED); // the answer was lost: the tube may be saved (review round 2, A28)
    }
    if (answer.error?.hint === "person_taken" || answer.error?.hint === "person_ambiguous") {
      // The roster changed since the page read it: the fresh choices (the next free code, or the people to choose from).
      const fresh = await readPeople();
      if (answer.error.hint === "person_taken") {
        refuseTakenCode(input, fresh.map(row => ({ code: row.code, archived: row.archived_at !== null })));
        throw new CodeTakenError(patientCode, null);
      }
      const key = personKey(patientCode);
      const choices = fresh.filter(row => !row.archived_at && personKey(row.code) === key).map(row => row.code);
      if (choices.length > 1) throw new PersonChoiceError(patientCode, choices);
    }
    // 0069 (risk 6): a live patient of the client has this code up to leading zeros: its stored code (the detail) is
    // offered as "Use <code>" on the page; nothing was recorded.
    if (answer.error?.hint === "person_zero_variant" && typeof answer.error.details === "string" && answer.error.details) {
      throw new ZeroVariantError(answer.error.details, patientCode, answer.error.message);
    }
    // ASTR34 (0070): the stored code looks like a record number, so the database named none: its fixed words, no button.
    if (answer.error?.hint === "person_zero_variant") throw new DataError(ZERO_VARIANT_UNNAMED);
    // A live patient stored only as the bare number: the database's own words, and Confirm a new person on the page.
    if (answer.error?.hint === "person_bare_number") throw new NewPersonConfirmError(answer.error.message);
    // ASTR29, ASTR34 (0071): the database's fixed words (a hidden code is never named).
    if (answer.error?.hint === "person_label_twin") throw new DataError(answer.error.details ? answer.error.message : LABEL_TWIN_CHANGED);
    if (answer.error?.hint === "person_bare_number_hidden") throw new DataError(answer.error.message);
    // 0082 (risk 15): the position chosen is taken: the database's sentence (nothing was recorded).
    if (slotRefusal(answer.error)) throw new DataError(slotRefusal(answer.error)!);
    if (answer.error) throw new DataError(refusalMessage(answer.error));
    const row = answer.data as { patient_id: string; visit_id: string; patient_created: boolean; visit_created: boolean; received_on?: string | null; tube_token?: string | null; tube_issue?: string | null; archived?: boolean };
    // ASTR2 (0067): the first answer of a retried reception whose tube was merged or archived since, or a tube no longer
    // live when read back: its token and label are never offered, and nothing more is written on it.
    const gone = (): TubeResult => ({ patient: null, day, patientCreated: row.patient_created, visitCreated: row.visit_created, archived: true,
      receivedOn: null, token: null, issue: null, requestedFor: null, readBack: false, storedCode: null });
    if (row.archived === true) return gone();
    // The receipt comes from ONE read of what the database stored: the visit's date, token, issue and requests with its
    // patient's code as stored (review round 2, A22: never the date of the call mixed with requests read later). When
    // that read fails, the receipt has only the call's own answer: no patient code (never the typed one), no requests,
    // no file name, and it says the tube was saved (review A4, S4).
    // ASTR2: only a live tube (archived_at null); a read that answers no row means it was merged or archived since.
    const read = await db.from("visit").select("received_on, tube_token, tube_issue, requested_for, patient:patient(code)").eq("id", row.visit_id).is("archived_at", null).maybeSingle()
      .then(result => result, () => ({ data: null, error: { message: "unreadable" } }));
    if (!read.error && !read.data) return gone();
    const stored = (read.error ? null : read.data) as { received_on?: unknown; tube_token?: unknown; tube_issue?: unknown; requested_for?: unknown; patient?: { code?: unknown } | null } | null;
    // The comment already on the visit (a second reception): the lab-only admin.visit_comment (0054); unreadable, none.
    const noted = await db.from("visit_comment").select("comment, comment_by, comment_at").eq("visit_id", row.visit_id).maybeSingle()
      .then(result => result, () => ({ data: null, error: { message: "unreadable" } }));
    const note = (noted.error ? null : noted.data) as { comment?: unknown; comment_by?: unknown; comment_at?: unknown } | null;
    const text = (value: unknown) => typeof value === "string" ? value : null;
    const storedCode = text(stored?.patient?.code);
    const requestedFor = Array.isArray(stored?.requested_for) && stored.requested_for.every(item => typeof item === "string") ? stored.requested_for as string[] : null;
    const readBack = stored !== null && storedCode !== null && requestedFor !== null;
    const source = readBack
      ? { receivedOn: text(stored.received_on), token: text(stored.tube_token), issue: text(stored.tube_issue) }
      : { receivedOn: row.received_on ?? null, token: row.tube_token ?? null, issue: row.tube_issue ?? null };
    return {
      patient: readBack ? storedCode : null, day, patientCreated: row.patient_created, visitCreated: row.visit_created,
      visitId: row.visit_id, ...source, requestedFor: readBack ? requestedFor : null, readBack, storedCode: readBack ? storedCode : null,
      comment: readBack && note ? tubeComment({ comment: text(note.comment), commentBy: text(note.comment_by), commentAt: text(note.comment_at) }) : null,
      ...(input.conditions ? { conditions: await saveConditions(db, row.visit_id, input.conditions) } : {}),
      // 0082: where the tube is now, read back (a repeated reception shows the first one's place); unreadable: null.
      ...(input.location ? { location: (await readTubeLocations(db, [row.visit_id]))?.get(row.visit_id) ?? null } : {}),
    };
  }
  const state = await demoStudyState();
  if (input.orderCode && !applyDemoState(demoOrders, await readDemoState()).some(order => order.code === input.orderCode && order.clientId === clientId)) {
    throw new DataError(`Order ${input.orderCode} is not an order of this client.`);
  }
  // The receiver is stamped as who asked for Lipidomics, as the database does with auth.uid() (0055).
  const author = await (async () => (await getAppSession())?.userId ?? null)().catch(() => null);
  const { state: next, result } = receiveTubeInDemo(state, clientId, input, () => crypto.randomUUID(), { author, ...(input.location ? { freezers: await demoFreezerList(), shipped: await demoShippedVisits() } : {}) });
  // ASTR29 (0071): as admin.receive_tube_label, another stored patient that is the whole label undoes the reception.
  if (input.label) {
    const received = (result.storedCode ?? result.patient ?? "").toLowerCase();
    if (next.patients.some(patient => patient.clientId === clientId && patient.code.toLowerCase() !== received && patientCodeKey(patient.code) === patientCodeKey(input.label!))) {
      throw new DataError(LABEL_TWIN_CHANGED);
    }
  }
  await writeDemoStudies(next);
  return result;
}

// Step 4 (0065): the tube's conditions, through admin.set_visit_conditions once the tube is saved; the answer is what is
// stored (a second reception keeps the first ones). The tube is already saved, so a refusal or a lost answer never
// undoes it: the receipt says the conditions were not saved (null).
async function saveConditions(db: Awaited<ReturnType<typeof adminDb>>, visitId: string, conditions: string[]): Promise<string[] | null> {
  try {
    const answer = await db.rpc("set_visit_conditions", { p_visit_id: visitId, p_conditions: conditions });
    const stored = (answer.data as { conditions?: unknown } | null)?.conditions;
    return !answer.error && Array.isArray(stored) && stored.every(item => typeof item === "string") ? stored as string[] : null;
  } catch {
    return null;
  }
}
