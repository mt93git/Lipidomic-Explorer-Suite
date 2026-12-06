import "server-only";
import { assignClientPseudonyms, orderPersonOf, pseudonymAnswer, pseudonymMap, pseudonymOf, pseudonymsFrom, termKeyOf, type PseudonymRequest, type PseudonymRow } from "../pseudonym";
import type { DemoStudyState } from "../study";
import { readPaged, type adminDb } from "./study-intake";

// Client pseudonyms (0058) on both sides of the data seam. Live: admin.assign_client_pseudonyms gives them (the build
// paths: order datasets in data/release.ts, study workbooks in data/study-datasets.ts) and admin.client_pseudonym is
// read by lab staff only (the lab pages show a pseudonym next to the patient term). Demo: one numbering per client in
// DemoStudyState.pseudonyms (client id → person → number), shared by the demo order and study builds.

type DbError = { code?: string; message: string };
type Db = Awaited<ReturnType<typeof adminDb>>;

// The pseudonyms of these people of the client, given now to those without one (person → pseudonym). refusal: the
// caller's wording of a database error. Each patient goes with its code's person key (lab staff read admin.patient,
// 0056), so the database gives a patient and the client's term for the same person one pseudonym (second review of
// 2026-12-05, finding 5).
export async function assignLivePseudonyms(db: Db, clientId: string, request: PseudonymRequest, refusal: (error: DbError) => Error): Promise<Map<string, string>> {
  if (!request.patientIds.length && !request.termKeys.length) return new Map();
  const codes = new Map<string, string>();
  for (let i = 0; i < request.patientIds.length; i += 100) {
    const slice = request.patientIds.slice(i, i + 100);
    for (const patient of await readPaged<{ id: string; code: string }>(() => db.from("patient").select("id, code").in("id", slice).order("id"))) codes.set(patient.id, patient.code);
  }
  const keys = request.patientIds.map(id => termKeyOf(codes.get(id)) ?? null);
  // 0059 (Review 7): each patient again with each of its samples' own terms, after its code's key (admin.assign_client_
  // pseudonyms reads a patient's first entry as its code's key and every later one as one of its samples' terms).
  const terms = (request.patientTerms ?? []).filter(([id]) => request.patientIds.includes(id));
  const { data, error } = await db.rpc("assign_client_pseudonyms", {
    p_client_id: clientId, p_patient_ids: [...request.patientIds, ...terms.map(([id]) => id)], p_patient_keys: [...keys, ...terms.map(([, key]) => key)], p_term_keys: request.termKeys,
  });
  if (error) throw refusal(error);
  return pseudonymAnswer(data);
}

// The patient of each of these visits (visit id → patient id); lab staff read admin.visit (0056). In slices (PostgREST
// takes the ids in the URL), each read page by page by id (its max-rows).
export async function visitPatients(db: Db, visitIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(visitIds)];
  for (let i = 0; i < ids.length; i += 100) {
    const slice = ids.slice(i, i + 100);
    for (const visit of await readPaged<{ id: string; patient_id: string }>(() => db.from("visit").select("id, patient_id").in("id", slice).order("id"))) out.set(visit.id, visit.patient_id);
  }
  return out;
}

// Every pseudonym the client has so far (person → pseudonym), for the lab pages; page by page (PostgREST max-rows).
export async function readLivePseudonyms(db: Db, clientId: string): Promise<Map<string, string>> {
  return pseudonymMap(await readPaged<PseudonymRow>(() => db.from("client_pseudonym").select("patient_id, term_key, pseudonym").eq("client_id", clientId).order("number")));
}

// The demo's admin.assign_client_pseudonyms over one client's numbers: patients in registration order (their order in
// state.patients), then terms as given. changed(): whether a build gave a new one (to save).
export function demoClientPseudonyms(state: DemoStudyState, clientId: string) {
  const before = state.pseudonyms?.[clientId] ?? {};
  let numbers = before;
  const rank = new Map(state.patients.map((patient, i) => [patient.id, i]));
  const taken = state.patients.filter(patient => patient.clientId === clientId).map(patient => patient.code);
  const code = new Map(state.patients.map(patient => [patient.id, patient.code]));
  return {
    assign: (request: PseudonymRequest): Map<string, string> => {
      numbers = assignClientPseudonyms(numbers, request, id => rank.get(id) ?? Number.MAX_SAFE_INTEGER, taken, id => termKeyOf(code.get(id)));
      return pseudonymsFrom(numbers, [...request.patientIds.map(id => `patient:${id}`), ...request.termKeys.map(key => `term:${key}`)]);
    },
    changed: () => Object.keys(numbers).length !== Object.keys(before).length,
    save: (into: DemoStudyState): DemoStudyState => ({ ...into, pseudonyms: { ...into.pseudonyms, [clientId]: numbers } }),
  };
}
// Every pseudonym a demo client has so far (person → pseudonym).
export const demoPseudonyms = (state: DemoStudyState, clientId: string) =>
  new Map(Object.entries(state.pseudonyms?.[clientId] ?? {}).map(([person, n]) => [person, pseudonymOf(n)]));

// The pseudonym of each order sample (by sample id) that names a person who has one (as the order dataset build names
// them): for the lab's registry page.
export function samplePseudonyms(samples: { id: string; patient_term: string | null; patient_id?: string | null }[], pseudonyms: Map<string, string>): Record<string, string> {
  return Object.fromEntries(samples.flatMap(sample => {
    const person = orderPersonOf(sample);
    const pseudonym = person ? pseudonyms.get(person) : undefined;
    return pseudonym ? [[sample.id, pseudonym]] : [];
  }));
}
