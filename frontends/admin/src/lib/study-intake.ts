// "Receive a tube" (0045, 0047): a tube of a CLIENT's patient carries only the patient ID; the lab picks the day at the
// confirm step, or "Day pending". No study is chosen: on Confirm the patient is created for the client if new
// (pending_clinical) and the visit (the mother sample) for that day, as admin.receive_tube does. The samples derived from
// the tube later go to orders of any of the client's studies. Pure functions; the data layer is data/study-intake.ts.
import { looksLikeRecordNumber, refusesPatientCode } from "./atlas-file-name";
import { mergeDemoRequests, otherPatientCodes, takenTokens, type Requester, type RequestInput } from "./atlas-request";
import { DataError, plural } from "./samples";
import { labToday } from "./lab-time";
import { findStoredPerson, patientCodeKey, personKey, personParts, prefixKind, readSampleLabel, STANDARD_PREFIX, standardName, type PatientKind } from "./sample-label";
import type { DemoStudyState, Patient, Visit } from "./study";
import { placeDemoTube, type LocationInput, type TubeLocation } from "./tube-location";

// admin.receive_tube's refusal of a record-number-like patient code (0050), word for word.
export const PATIENT_RECORD_NUMBER = "Use a patient pseudonym without a medical record number";

// A patient of the client with the days of its dated tubes, and its pending ones.
export type IntakePatient = { code: string; days: number[]; pending: number };
export type IntakeOrder = { code: string; title: string };
// requesters: who may ask for a tube of this client (lab staff and the client's live members, 0051).
// draws: the client's tubes (visits), oldest first, for the kind of the last reception and the notice of a draw already
// received (U2, 2026-12-04).
export type IntakeDraw = { code: string; day: number | null; receivedOn: string | null };
// archived: the codes of the client's archived patients, taken for the suggested code (never offered again).
export type ClientIntake = {
  client: { id: string; name: string }; orders: IntakeOrder[]; patients: IntakePatient[]; usualGap: number | null; requesters?: Requester[];
  draws?: IntakeDraw[]; archived?: string[];
};
// The requests of 0051 are optional: today's call (patient, day, order) keeps working. createOnly: the code was the
// suggested one ("Use suggested: X"): it must still be new for the client when the tube is saved, else nothing is
// recorded (two tabs, two people). kind: Patient or Donor as chosen, for a patient written as a bare number. chosen: the
// stored person picked in "Which person is this tube?" (second review): only it picks one among several stored people.
// requestKey: the confirmation's idempotency key (0061): the database records a repeat of it (a lost answer) only once.
// confirmNew: the operator confirmed a new person although a live patient of the client is stored only as the bare
// number (review_u16 item 4).
// label (ASTR29, 0071): the label text the page split into this person and day (P31D05 read as P-31, day 5), sent only
// when nobody chose between readings: the database checks it again inside the write (admin.receive_tube_label).
export type TubeInput = { patient: string; day: number | null; orderCode: string | null; createOnly?: boolean; kind?: PatientKind | null; chosen?: string | null; requestKey?: string | null; confirmNew?: boolean; conditions?: string[]; label?: string | null; location?: LocationInput | null } & Partial<RequestInput>;
// ASTR29 (0071): another live patient of the client is recorded as the whole label (admin.receive_tube_label).
export const LABEL_TWIN_CHANGED = "Another patient of this client is now recorded as this whole label. Nothing was recorded: read the label again and choose.";
// comment: the tube's comment as stored (0054), read back with the rest; a second reception shows the one already there.
// patient: the code as stored, read back after saving; null when it could not be read (the receipt then names no code,
// never the typed one: review round 2, A4). visitCreated false: a second reception of the same
// draw (its reception date stays). token and issue: the visit's Atlas token, once it was requested for the Atlas (by
// this reception or an earlier one). storedCode and requestedFor: what the database stored, read back after saving;
// readBack false (and both null) when that read failed: the receipt then offers no file name (review A4, S4).
export type TubeResult = {
  patient: string | null; day: number | null; patientCreated: boolean; visitCreated: boolean;
  visitId?: string; receivedOn?: string | null; token?: string | null; issue?: string | null; requestedFor?: string[] | null;
  readBack?: boolean; storedCode?: string | null; comment?: TubeComment | null;
  // Step 4 (0065): the conditions stored for the tube (a second reception keeps the first ones); null when they were
  // sent but could not be saved (the tube is saved); absent when none were sent.
  conditions?: string[] | null;
  // 0082 (risk 15): where the tube is, read back after saving (a repeated reception shows where the first one put it);
  // absent when no place was sent.
  location?: TubeLocation | null;
  // ASTR2 (0067): a retried reception (same request key) whose tube was merged or archived since: no token, no tube
  // (visitId absent), nothing to print or name; the page says RECEPTION_ARCHIVED.
  archived?: boolean;
};
export const RECEPTION_ARCHIVED = "This reception was already recorded, but its tube was merged or archived since: its token is no longer valid. Check the patient page.";

// The client's usual gap between two visits of a patient: the most frequent difference between consecutive dated visits
// (the smaller one on a tie), or null while no patient has two dated visits.
export function usualGap(patients: readonly IntakePatient[]): number | null {
  const counts = new Map<number, number>();
  for (const patient of patients) {
    const days = [...new Set(patient.days)].sort((a, b) => a - b);
    for (let i = 1; i < days.length; i++) counts.set(days[i] - days[i - 1], (counts.get(days[i] - days[i - 1]) ?? 0) + 1);
  }
  let best: [number, number] | null = null;
  for (const [gap, n] of counts) if (!best || n > best[1] || (n === best[1] && gap < best[0])) best = [gap, n];
  return best ? best[0] : null;
}

// The day the confirm step offers ("Use suggested: 21 (last visit 14 + usual gap 7)"): the patient's last visit day plus
// the usual gap; none for a new patient, a patient without a dated visit, or a client without a usual gap yet.
export function suggestDay(code: string, patients: readonly IntakePatient[], gap: number | null): { day: number | null; note: string } {
  const patient = patients.find(item => item.code.toLowerCase() === code.toLowerCase());
  // A donor is named as a donor (the project owner, 2026-12-05); the kind comes from the code, as everywhere.
  const who = patientKind(code) === "donor" ? "donor" : "patient";
  if (!patient) return { day: null, note: `New ${who} for this client: enter the day of this visit.` };
  if (!patient.days.length) return { day: null, note: `This ${who} has no visit with a day yet: enter the day of this visit.` };
  const last = Math.max(...patient.days);
  if (gap === null) return { day: null, note: `Last visit: day ${last}. No usual gap yet: enter the day.` };
  return { day: last + gap, note: `(last visit ${last} + usual gap ${gap})` };
}

// The intake's view of a client's patients and visits.
export function intakePatients(patients: readonly Pick<Patient, "id" | "code">[], visits: readonly Pick<Visit, "patientId" | "day">[]): IntakePatient[] {
  return patients.map(patient => {
    const own = visits.filter(visit => visit.patientId === patient.id);
    return { code: patient.code, days: own.flatMap(visit => visit.day === null ? [] : [visit.day]), pending: own.filter(visit => visit.day === null).length };
  }).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
}

// A patient of the Patients page (U1, 2026-12-04): the side panel's days and tubes, and the clinical status.
// lastReceived: the latest reception date of the patient's tubes (YYYY-MM-DD), or null (step 3 of the prototype plan).
export type RosterPatient = IntakePatient & { status: Patient["status"]; lastReceived: string | null };
export type ClientRoster = { client: { id: string; name: string }; patients: RosterPatient[] };
export function rosterPatients(patients: readonly Pick<Patient, "id" | "code" | "status">[], visits: readonly (Pick<Visit, "patientId" | "day"> & { receivedOn?: string | null })[]): RosterPatient[] {
  const status = new Map(patients.map(patient => [patient.code, patient.status]));
  const ids = new Map(patients.map(patient => [patient.code, patient.id]));
  const last = new Map<string, string>();
  for (const visit of visits) if (visit.receivedOn && (last.get(visit.patientId) ?? "") < visit.receivedOn) last.set(visit.patientId, visit.receivedOn);
  return intakePatients(patients, visits).map(patient => ({ ...patient, status: status.get(patient.code) ?? "pending_clinical", lastReceived: last.get(ids.get(patient.code) ?? "") ?? null }));
}

// A patient's tubes as Receive a tube's side panel writes them: "Days 0, 14 · 3 tubes · 1 day pending", or "No tube yet".
// A3-18: los tubos sin día de un donante no están pendientes: "1 with no day".
export function tubeSummary(patient: IntakePatient): string {
  const tubes = patient.days.length + patient.pending;
  if (!tubes) return "No tube yet";
  return [patient.days.length ? `Days ${[...patient.days].sort((a, b) => a - b).join(", ")}` : null, plural(tubes, "tube"),
    patient.pending ? (patientKind(patient.code) === "donor" ? `${patient.pending} with no day` : `${plural(patient.pending, "day")} pending`) : null].filter(Boolean).join(" · ");
}

// admin.receive_tube over the demo's records: the same patient (case-insensitive), a dated draw reused, a pending draw
// reused on the same reception date; a new visit's reception date defaults to today in New York, a reused visit keeps
// its own. The reception's requests are merged into the visit (an Atlas request issues its token, or is refused).
export function receiveTubeInDemo(state: DemoStudyState, clientId: string, input: TubeInput, nextId: () => string,
  options: { today?: string; token?: () => string; author?: string | null; freezers?: readonly { id: string; name: string }[]; shipped?: ReadonlyMap<string, string> } = {}): { state: DemoStudyState; result: TubeResult } {
  // admin.receive_tube (0050) refuses a record-number-like code, with or without a request (review round 2, A24).
  if (looksLikeRecordNumber(input.patient)) throw new DataError(PATIENT_RECORD_NUMBER);
  const patients = [...state.patients];
  const visits = [...state.visits];
  const own = patients.filter(item => item.clientId === clientId).map(item => item.code);
  // A suggested code (create-only) that exists by now, in any spelling: nothing is recorded, and the next one is offered.
  if (input.createOnly) refuseTakenCode(input, own.map(code => ({ code, archived: false })));
  // The standard name again, on the stored person if there is one (its stored spelling), as the live data layer does.
  const code = storedPatientCode(input, own);
  // A3-18 (revisión u21): el tubo de un donante no tiene día, sea cual sea el día enviado, como en vivo.
  const day = patientKind(code) === "donor" ? null : input.day;
  let patient = patients.find(item => item.clientId === clientId && item.code.toLowerCase() === code.toLowerCase());
  const patientCreated = !patient;
  if (!patient) {
    // 0069 (risk 6): as the database, a new code that is a live patient's code up to leading zeros is refused.
    const twin = patients.find(item => item.clientId === clientId && patientCodeKey(item.code) === patientCodeKey(code));
    // ASTR34 (0070): a stored code that looks like a record number is never named.
    if (twin && refusesPatientCode(twin.code)) throw new DataError(ZERO_VARIANT_UNNAMED);
    if (twin) throw new ZeroVariantError(twin.code, code);
    patient = { id: nextId(), clientId, code, status: "pending_clinical", diseaseCategory: null };
    patients.push(patient);
  }
  const receivedOn = input.receivedOn ?? options.today ?? labToday();
  const index = visits.findIndex(visit => visit.patientId === patient.id
    && (day === null ? visit.day === null && visit.receivedOn === receivedOn : visit.day === day));
  const visitCreated = index < 0;
  const visit: Visit = visitCreated
    ? { id: nextId(), patientId: patient.id, day, label: null, orderCode: input.orderCode, receivedOn, requestedFor: [] }
    : visits[index];
  const merged = mergeDemoRequests(visit, patient.code,
    { requestedBy: input.requestedBy ?? null, requestedFor: input.requestedFor ?? [], partnerRecipient: input.partnerRecipient ?? null },
    { id: nextId, token: options.token, taken: takenTokens(visits.filter(other => other.id !== visit.id)), author: options.author ?? null,
      others: otherPatientCodes(patients, patient) });
  // Step 4 (0065): the first conditions of a visit stay, as admin.set_visit_conditions keeps them.
  const conditioned = input.conditions?.length && !merged.conditions?.length ? { ...merged, conditions: [...input.conditions] } : merged;
  if (visitCreated) visits.push(conditioned); else visits[index] = conditioned;
  // 0082 (risk 15): the tube's place, in the same save (a taken position records nothing), as admin.receive_tube.
  // 0083 (ASTR4): only for a tube without a place; a reception never moves a placed tube (the tube's page does).
  const placed = input.location && !conditioned.location ? placeDemoTube(visits, conditioned.id, input.location, options.freezers ?? [], options.shipped?.get(conditioned.id) ?? null) : visits;
  const location = placed.find(item => item.id === conditioned.id)?.location ?? null;
  return {
    state: { ...state, patients, visits: placed },
    result: {
      patient: patient.code, day, patientCreated, visitCreated, visitId: merged.id, receivedOn: merged.receivedOn ?? null,
      token: merged.tubeToken ?? null, issue: merged.tubeIssue ?? null, requestedFor: merged.requestedFor ?? [], readBack: true, storedCode: patient.code,
      comment: tubeComment(merged),
      ...(input.conditions ? { conditions: conditioned.conditions ?? null } : {}),
      ...(input.location ? { location } : {}),
    },
  };
}

// "Yale-012 · day pending" or "SYN-001 · day 21" for "Last recorded: …" after Confirm (the side panel shows a new patient);
// "Tube saved · day pending" when the stored code could not be read back.
export function tubeMessage(result: TubeResult): string {
  if (result.archived) return RECEPTION_ARCHIVED;
  const visit = result.day === null ? (result.patient && donorWithoutDay(result.patient, null) ? "no day" : "day pending") : `day ${result.day}${result.visitCreated ? "" : " (visit already there)"}`;
  return `${result.patient ?? "Tube saved"} · ${visit}`;
}

// ---------------------------------------------------------------- U2 (2026-12-04): kind, suggested code, same draw

// The client's tubes as Receive a tube needs them, oldest first (the caller's order): the patient's code, the day and
// the reception date.
export function intakeDraws(patients: readonly Pick<Patient, "id" | "code">[], visits: readonly Pick<Visit, "patientId" | "day" | "receivedOn">[]): IntakeDraw[] {
  const code = new Map(patients.map(patient => [patient.id, patient.code]));
  return visits.flatMap(visit => code.has(visit.patientId) ? [{ code: code.get(visit.patientId)!, day: visit.day, receivedOn: visit.receivedOn ?? null }] : []);
}

// No column says whether a patient is a donor: the code's prefix does. "Donor" in any case is a donor, and so is the
// single letter D, as migration 0051 defines a donor code (0051_atlas_bridge.sql line 55, admin.is_atlas_bridge_code:
// p_code !~ '^[Dd]-', the Atlas's healthy donor); anything else is a patient. The kinds and their standard names
// (P-<n>, Donor-<n>) are lib/sample-label.ts's.
export type { PatientKind } from "./sample-label";
export const patientKind = (code: string): PatientKind => personParts(code)?.kind === "donor" ? "donor" : "patient";
export const kindLabel = (kind: PatientKind) => kind === "donor" ? "Donor" : "Patient";
// A3-18 (auditoría del 2026-12-04, decisión del coordinador): un donante no tiene curso clínico, así que su tubo no tiene
// día; se guarda con day null como hoy (sin inventar un valor) y no es "Day pending". El donante se reconoce por el
// código, como en todas partes (patientKind), también uno guardado a la antigua (D-7, Donor_007). Sin migración.
export const NO_DAY_DONOR = "No day (donor)";
export const donorWithoutDay = (code: string, day: number | null | undefined) => day === null && patientKind(code) === "donor";
// Lo que cuenta o lista "day pending": un tubo sin día que no es de un donante.
export const dayPending = (code: string, day: number | null | undefined) => day === null && patientKind(code) !== "donor";
// The kind of the client's last reception, or null without one.
export const lastKind = (draws: readonly IntakeDraw[]): PatientKind | null => draws.length ? patientKind(draws[draws.length - 1].code) : null;

// The next code of that kind: the client's prefix most used for it by its LIVE patients (its most used spelling; a tie
// goes to the first in alphabetical order), the highest number recorded with it plus one, with the client's zero
// padding. The two spellings of a kind (P and Patient, D and Donor) are one prefix, offered as its standard name
// without padding (P-31, Donor-25; 2026-12-04), so a donor is always offered as Donor-<n>. taken: the client's archived
// codes; they never give the prefix but their numbers count, so an archived code is never offered. Null without a live
// code of that kind, or when the label reader would not read the code back as itself (a record-number-like number).
// Every code is read with sample-label.ts's personParts, the parser of the save-time check (second review): an
// archived Patient_031 beside a live P-30 makes P-31 taken, so P-32 is offered.
const prefixGroup = (prefix: string) => { const standard = prefixKind(prefix); return standard ? STANDARD_PREFIX[standard].toLowerCase() : prefix.toLowerCase(); };
export function suggestCode(kind: PatientKind, codes: readonly string[], taken: readonly string[] = []): string | null {
  const prefixes = new Map<string, { count: number; spellings: Map<string, number>; highest: number; width: number }>();
  for (const code of codes) {
    const parts = personParts(code);
    if (!parts || patientKind(code) !== kind) continue;
    const key = prefixGroup(parts.prefix);
    const entry = prefixes.get(key) ?? { count: 0, spellings: new Map(), highest: -1, width: 0 };
    entry.count++;
    entry.spellings.set(parts.prefix, (entry.spellings.get(parts.prefix) ?? 0) + 1);
    entry.highest = Math.max(entry.highest, Number(parts.number));
    entry.width = Math.max(entry.width, parts.number.length);
    prefixes.set(key, entry);
  }
  const most = <T,>(items: Iterable<[T, number]>, name: (item: T) => string) =>
    [...items].sort((a, b) => b[1] - a[1] || name(a[0]).localeCompare(name(b[0]), "en"))[0]?.[0];
  const best = most([...prefixes].map(([key, entry]) => [key, entry.count] as [string, number]), key => key);
  if (best === undefined) return null;
  const entry = prefixes.get(best)!;
  for (const code of taken) {
    const parts = personParts(code);
    if (parts && prefixGroup(parts.prefix) === best) entry.highest = Math.max(entry.highest, Number(parts.number));
  }
  const standard = prefixKind(best);
  const code = standard ? `${STANDARD_PREFIX[standard]}-${entry.highest + 1}` : `${most(entry.spellings, spelling => spelling)}-${String(entry.highest + 1).padStart(entry.width, "0")}`;
  const read = readSampleLabel(code).label;
  return read && read.patient === code && read.day === undefined && read.tube === undefined ? code : null;
}

// A suggested code that is no longer new when the tube is saved (create-only): nothing was recorded; next: the next free
// code of the same kind (null without one), offered on the page.
export class CodeTakenError extends DataError {
  readonly next: string | null;
  constructor(code: string, next: string | null) {
    super(`${code} was just used for this client: nothing was recorded. ${next ? `The next free code is ${next}.` : "Read the label again."}`);
    this.next = next;
  }
}

// A new person refused because a live patient of the client has the same code up to the leading zeros of its number
// (0069, risk 6: admin.receive_tube, hint person_zero_variant, the stored code in its detail): the page offers
// "Use <existing>", never a second person.
// ASTR34 (0070): admin.resolve_person's words when the stored code is record-number-like (no detail, no Use <code>).
export const ZERO_VARIANT_UNNAMED = "A patient of this client already has this ID up to leading zeros. Nothing was recorded: ask a lab Owner or Admin which patient this is.";
export class ZeroVariantError extends DataError {
  readonly existing: string;
  constructor(existing: string, asked: string, message?: string) {
    super(message ?? `Patient ${existing} is already recorded for this client (${asked} differs only by leading zeros): use ${existing}. Nothing was recorded.`);
    this.existing = existing;
  }
}

// A suggested code (create-only) is taken when a stored code of the client, archived or not, is the same person under
// sample-label.ts's personKey (any spelling of the kind and number, the parser of the suggestion): nothing is recorded
// and the next code is offered, never the refused one again (second review).
export function refuseTakenCode(input: Pick<TubeInput, "patient" | "kind">, codes: readonly { code: string; archived: boolean }[]): void {
  const asked = standardName(input.patient, input.kind ?? null)?.code ?? input.patient.trim();
  const key = personKey(asked);
  const used = codes.find(row => row.code === input.patient.trim() || personKey(row.code) === key);
  if (!used) return;
  const next = suggestCode(patientKind(used.code), codes.filter(row => !row.archived).map(row => row.code), codes.filter(row => row.archived).map(row => row.code));
  throw new CodeTakenError(used.code, next && personKey(next) !== key ? next : null);
}

// The code a reception is recorded under (2026-12-04), on the server, never trusting the browser: the standard name of
// what was sent (lib/sample-label.ts), or the stored spelling of the client's person it names (no record is renamed).
// codes: every code of the client, archived ones included. Two stored people that the text names are never guessed
// between (PersonChoiceError), even when the text is exactly one stored spelling: only input.chosen, the person picked
// in "Which person is this tube?", picks one (second review). The only stored person the text names is that person.
export const NOT_A_PATIENT_ID = "A patient ID is letters and a number, like Yale-012.";
export class PersonChoiceError extends DataError {
  readonly choices: string[];
  constructor(code: string, choices: string[]) {
    super(`${choices.join(" and ")} are both ${code} for this client: choose which one. Nothing was recorded.`);
    this.choices = choices;
  }
}
// A new P-<n> or Donor-<n> refused because a live patient of the client is stored only as the bare number <n>
// (admin.receive_tube, hint person_bare_number, review_u16 item 4): choose that person, or confirm a new one.
export class NewPersonConfirmError extends DataError {}
export function storedPatientCode(input: Pick<TubeInput, "patient" | "kind" | "chosen">, codes: readonly string[]): string {
  const found = findStoredPerson(input.patient, codes, input.kind ?? null, input.chosen ?? null);
  if (!found) throw new DataError(NOT_A_PATIENT_ID);
  if ("choices" in found) throw new PersonChoiceError(standardName(input.patient, input.kind ?? null)?.code ?? input.patient, found.choices);
  return found.code;
}

// The confirm step's notice of a second reception, before Confirm: the same patient (any case) and day, or the same
// pending draw (day pending, same reception date), as admin.receive_tube reuses a visit. Null when it is a new draw.
export const SAME_DRAW = "this records a second tube of the same draw.";
export function sameDrawNotice(patient: string, day: number | null, draws: readonly IntakeDraw[], receptionDate: string, today: string): string | null {
  const same = draws.find(draw => draw.code.toLowerCase() === patient.toLowerCase()
    && (day === null ? draw.day === null && draw.receivedOn === receptionDate : draw.day === day));
  if (!same) return null;
  return same.receivedOn === today ? `Already received today: ${SAME_DRAW}` : same.receivedOn ? `Already received on ${same.receivedOn}: ${SAME_DRAW}` : `Already received: ${SAME_DRAW}`;
}

// ---------------------------------------------------------------- the tube's comment (0054)

export type TubeComment = { comment: string | null; commentBy: string | null; commentAt: string | null };
export const COMMENT_MAX = 280;
// admin.set_visit_comment's refusals, word for word.
export const COMMENT_RECORD_NUMBER = "A comment must not contain a medical record number";
export const COMMENT_TOO_LONG = "A comment is 280 characters at most";
// The comment's problem before it is sent (the database checks the same), never repeating the text.
export function commentProblem(text: string): string | null {
  const clean = text.trim();
  if (clean.length > COMMENT_MAX) return COMMENT_TOO_LONG;
  return looksLikeRecordNumber(clean) ? COMMENT_RECORD_NUMBER : null;
}
export const tubeComment = (visit: Pick<Visit, "comment" | "commentBy" | "commentAt">): TubeComment | null =>
  visit.comment ? { comment: visit.comment, commentBy: visit.commentBy ?? null, commentAt: visit.commentAt ?? null } : null;
