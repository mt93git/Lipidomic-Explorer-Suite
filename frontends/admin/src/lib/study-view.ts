// What the study pages show (phase 2C): the Behaviour Atlas code of a draw, the study's coverage matrix (patients ×
// days) and one patient's timeline of visits. Pure functions over a StudyOverview; the data layer (data/studies.ts)
// reads it from the database or the demo store. The Atlas mark itself is admin.sample_destination (0044).
import { demoStudyDrawsWithoutDay, demoStudySamples, visitDay, type DemoStudyState, type Patient, type Study, type Visit } from "./study";

// One sample of the study's orders (a derived sample: plasma, neutrophils...) and the visit (draw) it came from.
export type DerivedSample = {
  code: string; orderCode: string; matrix: string | null; visitId: string | null;
  patientTerm: string | null; timePointTerm: string | null; atlas: boolean;
};
export type StudyOverview = { study: Study; patients: Patient[]; visits: Visit[]; samples: DerivedSample[] };

// ---------------------------------------------------------------- Behaviour Atlas code

// The Atlas reads a draw as letters, digits, "-D" and the day (Yale-012-D5, Yale012-D5). Same as admin.set_sample_destination.
export const ATLAS_PATTERN = /^([A-Za-z]+)-?(\d+)-D(\d+)$/;
export type AtlasCode = { code: string; error: null } | { code: string | null; error: string };

// "<patient pseudonym>-D<day>", computed from the visit, never typed; or why the draw has no Atlas code.
export function atlasCode(pseudonym: string | null | undefined, day: number | null | undefined): AtlasCode {
  const name = (pseudonym ?? "").trim();
  if (!name) return { code: null, error: "No patient pseudonym: the sample is not linked to a visit." };
  if (day === null || day === undefined || !Number.isInteger(day)) return { code: null, error: "No study day: the sample is not linked to a visit." };
  const code = `${name}-D${day}`;
  if (ATLAS_PATTERN.test(code)) return { code, error: null };
  if (day < 0) return { code, error: `The Atlas has no days before 0 (${code}).` };
  return { code, error: `The pseudonym ${name} is not letters then digits (as Yale-012), so ${code} is not an Atlas code.` };
}

// The Atlas code of a visit (draw) of the overview.
export function visitAtlasCode(overview: Pick<StudyOverview, "patients" | "visits">, visitId: string | null): AtlasCode {
  const visit = visitId ? overview.visits.find(item => item.id === visitId) : undefined;
  const patient = visit && overview.patients.find(item => item.id === visit.patientId);
  return atlasCode(patient?.code, visit?.day);
}

// One line of "Copy Atlas codes": a sample of the order marked for the Atlas, with its visit's Atlas code and matrix.
export type AtlasLine = { code: string; sample: string; matrix: string | null };
// The order's samples marked for the Atlas (those whose visit gives an Atlas code), sorted by code then sample.
export function orderAtlasLines(overview: StudyOverview, orderCode: string): AtlasLine[] {
  const numeric = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  return overview.samples.filter(item => item.atlas && item.orderCode === orderCode)
    .flatMap(item => { const code = visitAtlasCode(overview, item.visitId).code; return code ? [{ code, sample: item.code, matrix: item.matrix }] : []; })
    .sort((a, b) => numeric(a.code, b.code) || numeric(a.sample, b.sample));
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
export type Coverage = { days: number[]; rows: { patient: Patient; cells: CoverageCell[] }[]; withoutDay: DrawWithoutDay[]; pending: { patient: Patient; visits: number }[] };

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
  const pending = [...overview.patients].sort(byCode)
    .map(patient => ({ patient, visits: visits.filter(item => item.patientId === patient.id && item.day === null).length }))
    .filter(item => item.visits > 0);
  return { days, rows, withoutDay: [...draws.values()], pending };
}

export type TimelineVisit = { visit: Visit; atlas: AtlasCode; samples: DerivedSample[] };
// One patient's visits by day, each with its Atlas code and derived samples.
export function patientTimeline(overview: StudyOverview, patientId: string): TimelineVisit[] {
  return overview.visits.filter(item => item.patientId === patientId).sort((a, b) => (a.day ?? Number.MAX_SAFE_INTEGER) - (b.day ?? Number.MAX_SAFE_INTEGER)).map(visit => ({
    visit, atlas: visitAtlasCode(overview, visit.id), samples: overview.samples.filter(item => item.visitId === visit.id).sort(byMatrix),
  }));
}

export const findPatient = (overview: StudyOverview, pseudonym: string) =>
  overview.patients.find(item => item.code.toLowerCase() === pseudonym.trim().toLowerCase()) ?? null;

export const dayHeading = (day: number | null) => day === null ? "Day pending" : `D${day}`;
export const statusLabel = (status: Patient["status"]) => status === "complete" ? "Complete" : "Pending clinical";

// ---------------------------------------------------------------- demo

// A demo sample the study pages can show: the synthetic study's samples and the ones this browser registered.
export type PoolSample = { code: string; orderCode: string; matrix: string | null; patient_term: string | null; time_point_term: string | null };

// The synthetic study's samples (STD001), with their order and matrix.
export const demoStudyPool = (): PoolSample[] => [...Object.values(demoStudySamples).flat(), ...demoStudyDrawsWithoutDay]
  .map(item => ({ code: item.code, orderCode: item.code.replace(/-S\d+$/, ""), matrix: item.matrix, patient_term: item.patient_term, time_point_term: item.time_point_term }));

// The overview of one study over the demo's records; null when the demo has no study with that code.
export function demoOverview(state: DemoStudyState, code: string, pool: PoolSample[]): StudyOverview | null {
  const study = state.studies.find(item => item.code.toLowerCase() === code.toLowerCase());
  if (!study) return null;
  const patients = state.patients.filter(item => item.studyId === study.id);
  const ids = new Set(patients.map(item => item.id));
  const visits = state.visits.filter(item => ids.has(item.patientId));
  const visitIds = new Set(visits.map(item => item.id));
  const marked = new Set(state.atlas ?? []);
  const samples = pool.filter(item => visitIds.has(state.sampleVisit[item.code]) || state.orderStudy[item.orderCode] === study.id)
    .map(item => ({
      code: item.code, orderCode: item.orderCode, matrix: item.matrix, visitId: visitIds.has(state.sampleVisit[item.code]) ? state.sampleVisit[item.code] : null,
      patientTerm: item.patient_term, timePointTerm: item.time_point_term, atlas: marked.has(item.code),
    }));
  return { study, patients, visits, samples };
}

// admin.set_sample_destination over the demo's records: marking needs the sample's visit to give a valid Atlas code.
export function markDemoAtlas(state: DemoStudyState, sampleCode: string, on: boolean): { state: DemoStudyState } | { error: string } {
  const marked = new Set(state.atlas ?? []);
  if (on) {
    const atlas = visitAtlasCode(state, state.sampleVisit[sampleCode] ?? null);
    if (atlas.error !== null) return { error: atlas.error };
    marked.add(sampleCode);
  } else marked.delete(sampleCode);
  return { state: { ...state, atlas: [...marked] } };
}
