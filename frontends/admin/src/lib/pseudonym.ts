// Client pseudonyms (0058; project owner's decisions 2026-12-05, "Seudónimo y día" and "Sí, también pedidos"): a
// published workbook (an order dataset or a study workbook) names each person by one pseudonym per CLIENT, PX-01, PX-02
// ... PX-99, PX-100, the same in every workbook of that client, never by the patient's term or code. The day / time point and
// every other column stay as they are. admin.assign_client_pseudonyms gives them (lab writers, insert-only) and
// admin.client_pseudonym keeps them (lab staff read only). Pure: no React, no server imports.
//
// A person is one of:
// - "patient:<admin.patient id>": the lab's patient, for a sample with a visit (sample.visit_id → visit.patient_id);
// - "term:<key>": the client's own patient term, for a sample without a visit, normalised as the app compares patient
//   terms (sample-label.ts personKey): "P-31", "p31" and "P-031" are one person ("patient:31"), "Yale-012" and
//   "yale 012" another; any other term in lower case. An empty or NA term is no person.
import { registryEntryFor, type RegistryEntry } from "./release";
import { personKey } from "./sample-label";

// PX-01 ... PX-99, then PX-100: two digits at least, as admin.client_pseudonym.pseudonym. PX is a namespace no intake
// code uses (third review of 2026-12-05, finding 6): intake is never refused because of a pseudonym.
export const pseudonymOf = (n: number) => `PX-${String(n).padStart(2, "0")}`;

// admin.client_pseudonym.term_key: trimmed, not empty, at most 200 characters.
export const TERM_KEY_MAX = 200;
const isNA = (value: string) => /^n\/?a$/i.test(value.trim());

// The key of a client's patient term, or null when the term names no person (empty or NA).
export function termKeyOf(term: string | null | undefined): string | null {
  const text = term?.trim();
  if (!text || isNA(text)) return null;
  return personKey(text).trim() || null;
}

// The person a sample names: its visit's patient, else its own term's key; null for none.
export type PersonSample = { patient_id?: string | null; patient_term: string | null };
export function personOf(sample: PersonSample): string | null {
  if (sample.patient_id) return `patient:${sample.patient_id}`;
  const key = termKeyOf(sample.patient_term);
  return key ? `term:${key}` : null;
}

// The person an ORDER sample names: only a sample whose PatientTerm the client filled in (not empty, not NA) names one,
// so a PatientTerm the client left empty stays empty (Nexo refuses a design column blank for some samples only,
// frontends/nexo-api/datasets.R api_dataset_read); then its visit's patient, else its own term.
export const orderPersonOf = (sample: PersonSample): string | null => termKeyOf(sample.patient_term) ? personOf(sample) : null;

// What admin.assign_client_pseudonyms is asked for: each person once, in the order first seen. patientTerms (0059,
// Review 7): [patient id, term key] for each visit-linked sample whose own patient term names a person, so the database
// gives that patient the term's earlier number, or refuses when the two were numbered apart.
export type PseudonymRequest = { patientIds: string[]; termKeys: string[]; patientTerms?: [string, string][] };
export function requestOf(people: (string | null)[]): PseudonymRequest {
  const seen = [...new Set(people.filter((person): person is string => Boolean(person)))];
  return {
    patientIds: seen.filter(person => person.startsWith("patient:")).map(person => person.slice("patient:".length)),
    termKeys: seen.filter(person => person.startsWith("term:")).map(person => person.slice("term:".length)),
  };
}

// admin.client_pseudonym's rows (patient_id or term_key, pseudonym) as person → pseudonym.
export type PseudonymRow = { patient_id: string | null; term_key: string | null; pseudonym: string };
export const pseudonymMap = (rows: PseudonymRow[]) =>
  new Map(rows.map(row => [row.patient_id ? `patient:${row.patient_id}` : `term:${row.term_key}`, row.pseudonym]));
// admin.assign_client_pseudonyms' answer: ONE JSON value, the whole map {"patient:<id>": "PX-01", "term:<key>": "PX-02"}
// (0058; a set of rows would be cut at PostgREST's max-rows). Anything else is no answer.
export function pseudonymAnswer(data: unknown): Map<string, string> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return new Map();
  return new Map(Object.entries(data as Record<string, unknown>).flatMap(([person, pseudonym]) => typeof pseudonym === "string" ? [[person, pseudonym] as const] : []));
}

// The number a client's patient code or patient term spells as a pseudonym ("PX-01", "px1", "P.X 001" → 1), or null;
// admin.assign_client_pseudonyms never gives it (0058, admin.pseudonym_number_in).
export function pseudonymNumberIn(text: string | null | undefined): number | null {
  const match = (text ?? "").toLowerCase().replace(/[\s._\u2010-\u2015\u2212-]+/g, "").match(/^px0*(\d{1,5})$/);
  return match ? Number(match[1]) : null;
}

// The pre-attestation check of every build (third review of 2026-12-05, finding 6). Intake may record a code or term
// spelling a pseudonym after the allocator gave it (intake is never refused), so before a workbook is attested: which of
// its pseudonyms one of the client's patient codes or patient terms spells, with the texts that spell it. Empty: none.
export function pseudonymCollisions(pseudonyms: Iterable<string>, codesAndTerms: Iterable<string | null | undefined>): { pseudonym: string; spelledBy: string[] }[] {
  const spelled = new Map<number, string[]>();
  for (const text of codesAndTerms) {
    const n = pseudonymNumberIn(text);
    if (n !== null && text) spelled.set(n, [...new Set([...(spelled.get(n) ?? []), text])]);
  }
  return [...new Set(pseudonyms)].flatMap(pseudonym => {
    const n = pseudonymNumberIn(pseudonym);
    const by = n === null ? undefined : spelled.get(n);
    return by ? [{ pseudonym, spelledBy: by }] : [];
  }).sort((a, b) => pseudonymNumberIn(a.pseudonym)! - pseudonymNumberIn(b.pseudonym)!);
}
// The lab's wording of those collisions, or null.
export function collisionProblem(collisions: { pseudonym: string; spelledBy: string[] }[]): string | null {
  if (!collisions.length) return null;
  const list = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  const shown = collisions.slice(0, 5);
  const names = list([...shown.map(item => item.pseudonym), ...(collisions.length > 5 ? [`${collisions.length - 5} more`] : [])]);
  const texts = shown.flatMap(item => item.spelledBy).slice(0, 5).join(", ");
  return `${names} ${collisions.length === 1 ? "is" : "are"} how this client also writes a patient code or patient term of its own (${texts}): the client could take one person for another. Change that code or term in Admin (Patients or the order's sample registry) and build again.`;
}

// What admin.assign_client_pseudonyms does to one client's numbers (person → number), for the demo and the tests: a
// person keeps its number; new ones get the highest number + 1, patients first in registration order (registered: a
// patient id's rank), then terms in the order given, skipping a number a patient code or term of the client spells
// (taken: those codes and terms); a number is never reused. One person, one number (second review of 2026-12-05,
// finding 5): a patient whose code's person key (keyOf) is a term's key shares that term's number, whichever came
// first, unless another patient already holds the key (a duplicate code: its own number, never guessed between).
export function assignClientPseudonyms(numbers: Record<string, number>, request: PseudonymRequest, registered: (patientId: string) => number = () => 0, taken: string[] = [],
  keyOf: (patientId: string) => string | null = () => null): Record<string, number> {
  const out = { ...numbers };
  const skip = new Set(taken.map(pseudonymNumberIn).filter((n): n is number => n !== null));
  let next = Math.max(0, ...Object.values(out));
  const fresh = () => { do next++; while (skip.has(next)); return next; };
  // Whether a term's number already belongs to a patient (the key is linked).
  const linked = (n: number) => Object.entries(out).some(([person, m]) => m === n && person.startsWith("patient:"));
  const patients = [...new Set(request.patientIds)].map((id, i) => ({ id, i })).sort((a, b) => registered(a.id) - registered(b.id) || a.i - b.i).map(item => item.id);
  for (const id of patients) {
    const person = `patient:${id}`, key = keyOf(id), term = key ? `term:${key}` : null;
    // 0059 (Review 7): the visit-linked samples' own terms, as admin.assign_client_pseudonyms reads them.
    const own = [...new Set((request.patientTerms ?? []).filter(([pid, k]) => pid === id && k !== key).map(([, k]) => `term:${k}`))];
    let link: string | null = null;
    for (const t of own) {
      if (!(t in out)) continue;
      if (person in out ? out[t] === out[person] : false) continue;
      if (!(person in out) && linked(out[t])) throw new Error(`one person would carry two pseudonyms: a sample of ${id} is written by the client as ${t.slice(5)}, which is already ${pseudonymOf(out[t])}, the pseudonym of another person; nothing was built`);
      if (person in out || (link && out[link] !== out[t])) throw new Error(`one person would carry two pseudonyms: ${id} is ${pseudonymOf(out[person] ?? out[link!])}, and the client's own term ${t.slice(5)} of one of its samples is already ${pseudonymOf(out[t])}; nothing was built`);
      link = t;
    }
    // 0059 (Review 7 follow-up): a sample's own term not numbered yet that this request also numbers on its own (an
    // unlinked sample) is recorded against the patient's number before any term-only entry is numbered (a later patient
    // whose sample carries it is then refused above), as admin.assign_client_pseudonyms records it.
    const wanted = own.filter(t => request.termKeys.includes(t.slice(5)));
    const record = () => { for (const t of [term, ...wanted]) if (t && !(t in out)) out[t] = out[person]; };
    if (person in out) { record(); continue; }
    if (term && term in out && !linked(out[term])) {
      if (link && out[link] !== out[term]) throw new Error(`one person would carry two pseudonyms: the code of ${id} is already ${pseudonymOf(out[term])} and the client's own term ${link.slice(5)} of one of its samples is already ${pseudonymOf(out[link])}; nothing was built`);
      link = term;
    }
    out[person] = link ? out[link] : fresh();
    record();
  }
  for (const key of request.termKeys) {
    const person = `term:${key}`;
    if (!(person in out)) out[person] = fresh();
  }
  return out;
}
export const pseudonymsFrom = (numbers: Record<string, number>, people: string[]) =>
  new Map(people.flatMap(person => numbers[person] ? [[person, pseudonymOf(numbers[person])] as const] : []));

// ---------------------------------------------------------------- order datasets

// A registered sample of an order with its visit's patient (lab-only; never written to a workbook).
export type OrderRegistryEntry = RegistryEntry & { patient_id?: string | null };

// The people of the samples an export holds (the registry rule of matchSamples), to ask their pseudonyms. Throws when a
// term is too long to be a key (the lab shortens it in the registry).
export function orderPseudonymRequest(sciexNames: string[], registry: OrderRegistryEntry[], pinned?: ReadonlyMap<string, string> | null): PseudonymRequest {
  const entries = [...new Set(sciexNames.flatMap(name => registryEntryFor(name, registry, pinned) ?? []))];
  const long = entries.filter(entry => !entry.patient_id && (termKeyOf(entry.patient_term)?.length ?? 0) > TERM_KEY_MAX).map(entry => entry.code);
  if (long.length) throw new Error(`The PatientTerm of ${long.slice(0, 5).join(", ")}${long.length > 5 ? ` and ${long.length - 5} more` : ""} is longer than ${TERM_KEY_MAX} characters; shorten it in the sample registry. Nothing was built.`);
  return { ...requestOf(entries.map(orderPersonOf)), patientTerms: patientTermsOf(entries.map(entry => ({ patientId: entry.patient_id ?? null, term: entry.patient_term }))) };
}

// 0059 (Review 7): each visit-linked sample's own patient term, by its patient ([patient id, term key], once each, in
// the order first seen); a term that names no person or is too long to key is left out.
export function patientTermsOf(samples: { patientId: string | null; term: string | null | undefined }[]): [string, string][] {
  const seen = new Map<string, [string, string]>();
  for (const { patientId, term } of samples) {
    const key = patientId ? termKeyOf(term) : null;
    if (patientId && key && key.length <= TERM_KEY_MAX) seen.set(`${patientId}\u0000${key}`, [patientId, key]);
  }
  return [...seen.values()];
}

// The registry the order dataset is built from: each sample's PatientTerm is its person's pseudonym (a sample that names
// no person keeps its PatientTerm: empty stays empty, NA stays NA); FullName, TimePointTerm and the other columns as
// registered (FullName is the client's own sample name, how it matches results to its samples). Throws when a sample of
// the export has a person without a pseudonym, so a patient term can never go out by mistake.
export function withPseudonyms(sciexNames: string[], registry: OrderRegistryEntry[], pseudonyms: Map<string, string>, pinned?: ReadonlyMap<string, string> | null): RegistryEntry[] {
  const held = new Set(sciexNames.flatMap(name => registryEntryFor(name, registry, pinned) ?? []));
  const missing: string[] = [];
  const out = registry.map(original => {
    const { patient_id: _visitPatient, ...entry } = original;
    const person = orderPersonOf(original);
    if (!person) return entry;
    const pseudonym = pseudonyms.get(person) ?? null;
    if (!pseudonym && held.has(original)) missing.push(entry.code);
    return { ...entry, patient_term: pseudonym };
  });
  if (missing.length) throw new Error(`${missing.length} sample(s) have no pseudonym (${missing.slice(0, 5).join(", ")}); nothing was built.`);
  return out;
}
