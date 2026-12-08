// What the study and patient pages show (phase 2C, 0047): the Behaviour Atlas code of a draw, the study's coverage matrix
// (patients × days, built from the study's orders' samples → their visits → their patients) and one patient's tubes,
// each with its derived samples grouped by study and order. Pure functions over a StudyOverview or a PatientOverview;
// the data layer (data/studies.ts) reads them from the database or the demo store. The Atlas mark is
// admin.sample_destination (0044).
import { atlasLabel, looksLikeRecordNumber, shownPatientTerm, shownTerm } from "./atlas-file-name";
import { otherPatientCodes, requestDemoAtlas, takenTokens } from "./atlas-request";
import { DataError } from "./samples";
import { pseudonymOf } from "./pseudonym";
import { dayPending, donorWithoutDay } from "./study-intake";
import { demoStudyDrawsWithoutDay, demoStudySamples, visitDay, type DemoStudyState, type Patient, type Study, type Visit } from "./study";

// One derived sample (plasma, neutrophils...) of an order, the visit (tube) it came from, and its order's study.
// patientTerm, timePointTerm: as shown (ASTR7): a protected term is already replaced by RECORD_NUMBER_HIDDEN.
export type DerivedSample = {
  code: string; orderCode: string; matrix: string | null; visitId: string | null;
  patientTerm: string | null; timePointTerm: string | null; atlas: boolean; studyId?: string | null;
};
// patients and visits: those the study's samples (and the tubes received with its orders) come from. unsplit: the
// client's other patients with tubes received without an order and not split yet (withUnsplitTubes).
// pseudonyms (0058, lab staff only): patient id → its client pseudonym in every published workbook of the client (PX-01
// ...), for the patients a build has named so far.
export type StudyOverview = { study: Study; patients: Patient[]; visits: Visit[]; samples: DerivedSample[]; unsplit?: UnsplitTubes[]; pseudonyms?: Record<string, string> };
export type UnsplitTubes = { patient: Pick<Patient, "id" | "code">; tubes: number };
// One patient of a client: its tubes (visits) and every sample derived from them, in whichever study; studies: those
// samples' orders' studies.
export type PatientOverview = { clientId: string; clientName: string; patient: Patient; visits: Visit[]; samples: DerivedSample[]; studies: Study[] };

// ---------------------------------------------------------------- Behaviour Atlas code

// The Atlas reads a draw as letters, digits, "-D" and the day (Yale-012-D5, Yale012-D5). Same as admin.set_sample_destination.
export const ATLAS_PATTERN = /^([A-Za-z]+)-?(\d+)-D(\d+)$/;
export type AtlasCode = { code: string; error: null } | { code: string | null; error: string };

// "<patient pseudonym>-D<day>", computed from the visit, never typed; or why the draw has no Atlas code.
export function atlasCode(pseudonym: string | null | undefined, day: number | null | undefined): AtlasCode {
  const name = (pseudonym ?? "").trim();
  if (!name) return { code: null, error: "No patient pseudonym: the sample is not linked to a visit." };
  if (day === null || day === undefined || !Number.isInteger(day)) return { code: null, error: "No study day: the sample is not linked to a visit." };
  if (looksLikeRecordNumber(name)) return { code: null, error: "The patient code looks like a record number, so the draw has no Atlas code." };
  // 0064: el código del Atlas usa la etiqueta (un donante antiguo D-7 sale como Donor-7-D<día>); sin etiqueta, el código.
  // Revisión 0063/0064: la etiqueta sale del código guardado tal cual, como en la base de datos (un código con espacios
  // alrededor no se convierte antes en otro código de puente); el recorte solo sirve para ver si está vacío.
  const code = `${atlasLabel(pseudonym) ?? name}-D${day}`;
  if (day < 0) return { code, error: `The Atlas has no days before 0 (${code}).` };
  if (!ATLAS_PATTERN.test(code)) return { code, error: `The pseudonym ${name} is not letters then digits (as Yale-012), so ${code} is not an Atlas code.` };
  // 0051: only a BRIDGE CODE is ever sent to the Atlas (never the donor prefix D, a code without its hyphen or one that
  // looks like a record number), with a day from 0 to 999; the database refuses the request otherwise.
  if (atlasLabel(name) === null) return { code: null, error: `The patient code ${name} is not an Atlas bridge code (letters, a hyphen and digits; not the donor prefix D), so the draw has no Atlas code.` };
  if (day > 999) return { code: null, error: "The Atlas visit day must be between 0 and 999." };
  return { code, error: null };
}

// The Atlas code of a visit (draw) of the overview.
export function visitAtlasCode(overview: Pick<StudyOverview, "patients" | "visits">, visitId: string | null): AtlasCode {
  const visit = visitId ? overview.visits.find(item => item.id === visitId) : undefined;
  const patient = visit && overview.patients.find(item => item.id === visit.patientId);
  return atlasCode(patient?.code, visit?.day);
}

// One line of "Copy Atlas codes": a sample of the order marked for the Atlas, with its visit's Atlas code and matrix.
export type AtlasLine = { code: string; sample: string; matrix: string | null };
// The order's samples marked for the Atlas whose visit gives a VALID Atlas code (a bridge code and a day from 0 to 999),
// sorted by code then sample. A code with an error (P1_A-D0 for a patient renamed after the mark, a negative day) is
// never copied as an Atlas code (review round 2, A35).
function atlasLines(overview: StudyOverview, samples: DerivedSample[]): AtlasLine[] {
  const numeric = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  return samples.filter(item => item.atlas)
    .flatMap(item => { const atlas = visitAtlasCode(overview, item.visitId); return atlas.error === null ? [{ code: atlas.code, sample: item.code, matrix: item.matrix }] : []; })
    .sort((a, b) => numeric(a.code, b.code) || numeric(a.sample, b.sample));
}
export function orderAtlasLines(overview: StudyOverview, orderCode: string): AtlasLine[] {
  return atlasLines(overview, overview.samples.filter(item => item.orderCode === orderCode));
}
export function studyAtlasCodes(overview: StudyOverview): string[] {
  const codes = atlasLines(overview, overview.samples).map(line => line.code);
  return [...new Set(codes.filter(code => ATLAS_PATTERN.test(code)))];
}
// The study's Atlas codes with their visit's token and issue (0051; null for a visit marked before tokens existed and
// not requested since).
export type AtlasDrawLine = { code: string; token: string | null; issue: string | null };
export function studyAtlasDraws(overview: StudyOverview): AtlasDrawLine[] {
  const visitOf = new Map(atlasLines(overview, overview.samples).map(line => [line.code, overview.samples.find(item => item.code === line.sample)?.visitId ?? null]));
  return studyAtlasCodes(overview).map(code => {
    const visit = overview.visits.find(item => item.id === visitOf.get(code));
    return { code, token: visit?.tubeToken ?? null, issue: visit?.tubeIssue ?? null };
  });
}
// "<Atlas code>\t<sample ID>\t<matrix>", one line per sample, as the clipboard gets it (pastes into three columns).
export const atlasClipboard = (lines: readonly AtlasLine[]): string => lines.map(line => `${line.code}\t${line.sample}\t${line.matrix ?? ""}`).join("\n");

// ---------------------------------------------------------------- coverage matrix and timeline

const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code, "en", { numeric: true });
const byMatrix = (a: DerivedSample, b: DerivedSample) => (a.matrix ?? "").localeCompare(b.matrix ?? "") || byCode(a, b);

export type CoverageCell = { day: number; visit: Visit | null; samples: DerivedSample[] };
// A draw whose time point gives no day: its samples are in the study's orders but on no visit.
export type DrawWithoutDay = { patientTerm: string | null; timePointTerm: string | null; samples: string[] };
// pending: the visits received with "Day pending" (0045), by patient; they have no column until the workbook dates them.
// noDay (A3-18): a donor's visits, which have no day and are never pending, by donor.
export type Coverage = { days: number[]; rows: { patient: Patient; cells: CoverageCell[] }[]; withoutDay: DrawWithoutDay[]; pending: { patient: Patient; visits: number }[];
  noDay: { patient: Patient; visits: number }[] };

// Rows = patients, columns = the days seen in the study, cell = the visit's derived samples (empty: no draw).
export function coverage(overview: StudyOverview): Coverage {
  const live = new Set(overview.patients.map(item => item.id));
  const visits = overview.visits.filter(item => live.has(item.patientId));
  const days = [...new Set(visits.map(item => item.day).filter((day): day is number => day !== null))].sort((a, b) => a - b);
  const rows = [...overview.patients].sort(byCode).map(patient => ({
    patient,
    cells: days.map(day => {
      const visit = visits.find(item => item.patientId === patient.id && item.day === day) ?? null;
      return { day, visit, samples: visit ? overview.samples.filter(item => item.visitId === visit.id).sort(byMatrix) : [] };
    }),
  }));
  const draws = new Map<string, DrawWithoutDay>();
  for (const item of overview.samples) {
    if (item.visitId || visitDay(item.timePointTerm) !== null) continue;
    const key = `${(item.patientTerm ?? "").trim().toLowerCase()}\u0000${(item.timePointTerm ?? "").trim().toLowerCase()}`;
    const draw = draws.get(key) ?? { patientTerm: item.patientTerm?.trim() || null, timePointTerm: item.timePointTerm?.trim() || null, samples: [] };
    draw.samples.push(item.code);
    draws.set(key, draw);
  }
  const byPatient = (test: (code: string, day: number | null) => boolean) => [...overview.patients].sort(byCode)
    .map(patient => ({ patient, visits: visits.filter(item => item.patientId === patient.id && test(patient.code, item.day)).length }))
    .filter(item => item.visits > 0);
  return { days, rows, withoutDay: [...draws.values()], pending: byPatient(dayPending), noDay: byPatient(donorWithoutDay) };
}

// A tube received without an order and not split yet (no derived sample in any order) is tied to no study yet. tubes:
// the client's such tubes; a patient already in the study shows them in its row ("Tube received · not split yet"), the
// client's other patients are counted under the matrix with a link to their page.
export function withUnsplitTubes(overview: StudyOverview, patients: readonly Patient[], tubes: readonly Visit[]): StudyOverview {
  const inStudy = new Set(overview.patients.map(item => item.id));
  const known = new Set(overview.visits.map(item => item.id));
  const fresh = tubes.filter(item => !known.has(item.id));
  const unsplit = patients.filter(item => !inStudy.has(item.id)).sort(byCode)
    .map(patient => ({ patient: { id: patient.id, code: patient.code }, tubes: fresh.filter(item => item.patientId === patient.id).length }))
    .filter(item => item.tubes > 0);
  return { ...overview, visits: [...overview.visits, ...fresh.filter(item => inStudy.has(item.patientId))], unsplit };
}

// A tube's derived samples of one order (and its study, or none when the order is in no study).
export type TubeGroup = { study: Study | null; orderCode: string; samples: DerivedSample[] };
export type PatientTube = { visit: Visit; atlas: AtlasCode; groups: TubeGroup[] };
// One patient's tubes by day (Day pending last), each with its Atlas code and its samples grouped by study then order.
export function patientTubes(overview: PatientOverview): PatientTube[] {
  const studies = new Map(overview.studies.map(item => [item.id, item]));
  return overview.visits.filter(item => item.patientId === overview.patient.id)
    .sort((a, b) => (a.day ?? Number.MAX_SAFE_INTEGER) - (b.day ?? Number.MAX_SAFE_INTEGER))
    .map(visit => {
      const groups = new Map<string, TubeGroup>();
      for (const item of overview.samples.filter(sample => sample.visitId === visit.id).sort(byMatrix)) {
        const study = item.studyId ? studies.get(item.studyId) ?? null : null;
        const key = `${study?.code ?? "~"}\u0000${item.orderCode}`;
        const group = groups.get(key) ?? { study, orderCode: item.orderCode, samples: [] };
        group.samples.push(item);
        groups.set(key, group);
      }
      return { visit, atlas: atlasCode(overview.patient.code, visit.day), groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([, group]) => group) };
    });
}

export const patientHref = (clientId: string, pseudonym: string) => `/patients/${encodeURIComponent(pseudonym)}?client=${encodeURIComponent(clientId)}`;

export const dayHeading = (day: number | null) => day === null ? "Day pending" : `D${day}`;
export const statusLabel = (status: Patient["status"]) => status === "complete" ? "Complete" : "Pending clinical";

// ---------------------------------------------------------------- demo

// A demo sample the study pages can show: the synthetic study's samples and the ones this browser registered.
export type PoolSample = { code: string; orderCode: string; matrix: string | null; patient_term: string | null; time_point_term: string | null };

// The synthetic studies' samples (STD001, STD002), with their order and matrix.
export const demoStudyPool = (): PoolSample[] => [...Object.values(demoStudySamples).flat(), ...demoStudyDrawsWithoutDay]
  .map(item => ({ code: item.code, orderCode: item.code.replace(/-S\d+$/, ""), matrix: item.matrix, patient_term: item.patient_term, time_point_term: item.time_point_term }));

// ASTR7: the terms as a page may show them (shownPatientTerm, shownTerm), as the live read does.
const derived = (state: DemoStudyState, item: PoolSample): DerivedSample => ({
  code: item.code, orderCode: item.orderCode, matrix: item.matrix, visitId: state.sampleVisit[item.code] ?? null,
  patientTerm: shownPatientTerm(item.patient_term), timePointTerm: shownTerm(item.time_point_term), atlas: (state.atlas ?? []).includes(item.code), studyId: state.orderStudy[item.orderCode] ?? null,
});

// The overview of one study over the demo's records (its orders' samples → their visits → their patients); null when
// the demo has no study with that code.
export function demoOverview(state: DemoStudyState, code: string, pool: PoolSample[]): StudyOverview | null {
  const study = state.studies.find(item => item.code.toLowerCase() === code.toLowerCase());
  if (!study) return null;
  const orders = new Set(Object.entries(state.orderStudy).filter(([, id]) => id === study.id).map(([order]) => order));
  const samples = pool.filter(item => orders.has(item.orderCode)).map(item => derived(state, item));
  const visitIds = new Set(samples.map(item => item.visitId).filter(Boolean));
  const visits = state.visits.filter(item => visitIds.has(item.id) || (item.orderCode && orders.has(item.orderCode)));
  const patientIds = new Set(visits.map(item => item.patientId));
  const clientPatients = state.patients.filter(item => item.clientId === study.clientId);
  const ofClient = new Set(clientPatients.map(item => item.id));
  const split = new Set(Object.values(state.sampleVisit));
  const tubes = state.visits.filter(item => !item.orderCode && !split.has(item.id) && ofClient.has(item.patientId));
  const pseudonyms = Object.fromEntries(Object.entries(state.pseudonyms?.[study.clientId] ?? {}).flatMap(([person, n]) =>
    person.startsWith("patient:") ? [[person.slice("patient:".length), pseudonymOf(n)]] : []));
  return withUnsplitTubes({ study, patients: state.patients.filter(item => patientIds.has(item.id)), visits, samples, pseudonyms }, clientPatients, tubes);
}

// One patient of a client over the demo's records; null when the client has no such patient.
export function demoPatientOverview(state: DemoStudyState, client: { id: string; name: string }, pseudonym: string, pool: PoolSample[]): PatientOverview | null {
  const patient = state.patients.find(item => item.clientId === client.id && item.code.toLowerCase() === pseudonym.trim().toLowerCase());
  if (!patient) return null;
  const visits = state.visits.filter(item => item.patientId === patient.id);
  const visitIds = new Set(visits.map(item => item.id));
  const samples = pool.filter(item => visitIds.has(state.sampleVisit[item.code])).map(item => derived(state, item));
  const studyIds = new Set(samples.map(item => item.studyId).filter(Boolean));
  return { clientId: client.id, clientName: client.name, patient, visits, samples, studies: state.studies.filter(item => studyIds.has(item.id)) };
}

// admin.set_sample_destination over the demo's records: marking needs the sample's visit to give a valid Atlas code.
// 0051: marking also requests the sample's visit for the Atlas (its token the first time); unmarking never removes the
// request. A pending day refuses the mark, as the database does.
export function markDemoAtlas(state: DemoStudyState, sampleCode: string, on: boolean, nextId: () => string = () => crypto.randomUUID()): { state: DemoStudyState } | { error: string } {
  const marked = new Set(state.atlas ?? []);
  const unmarked = new Set(state.atlasUnmarked ?? []);
  let visits = state.visits;
  if (on) {
    const visit = state.visits.find(item => item.id === state.sampleVisit[sampleCode]);
    if (visit && visit.day === null) return { error: `The visit day is pending for sample ${sampleCode}; set the day before marking it for the Atlas` };
    const atlas = visitAtlasCode(state, state.sampleVisit[sampleCode] ?? null);
    if (atlas.error !== null) return { error: atlas.error };
    const patient = state.patients.find(item => item.id === visit!.patientId);
    try {
      const requested = requestDemoAtlas(visit!, patient?.code ?? "", { id: nextId, taken: takenTokens(state.visits.filter(item => item.id !== visit!.id)),
        others: patient ? otherPatientCodes(state.patients, patient) : [] });
      visits = state.visits.map(item => item.id === requested.id ? requested : item);
    } catch (error) {
      if (error instanceof DataError) return { error: error.message };
      throw error;
    }
    marked.add(sampleCode);
    unmarked.delete(sampleCode);
  } else if (marked.delete(sampleCode)) unmarked.add(sampleCode);
  return { state: { ...state, visits, atlas: [...marked], atlasUnmarked: [...unmarked] } };
}
