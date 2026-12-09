// Patient follow-up studies (0043, 0047): a study groups several orders of one client; a patient is the client's
// pseudonym (never a name or a date), unique per client ignoring case; a visit is one blood tube (the mother sample, a
// day); the samples derived from that tube (plasma, neutrophils, ...) point at their visit and belong to orders, so a
// patient is in every study whose orders hold samples of their tubes. Pure functions here; data layer: data/studies.ts.
import type { AtlasExclusion } from "./atlas-exclusion";
import type { AtlasSkip } from "./atlas-matrix";
import { dayLabel } from "./sample-checks";
import { refusesPatientCode } from "./atlas-file-name";
import { patientCodeKey, personKey, personParts, standardName } from "./sample-label";
import { plural } from "./samples";
import type { TubeLocation } from "./tube-location";

export type Study = { id: string; clientId: string; code: string; title: string };
// 0066: an order sample not linked to a visit, with the terms that should have linked it (order page, "Link again").
// reason (ASTR9): why the database refused its last link, kept until a link succeeds; keepsLink: the sample still points
// at the visit it had before (so it is listed although it is linked).
export type UnlinkedSample = { code: string; patientTerm: string | null; timePointTerm: string | null; reason?: string; keepsLink?: boolean };
export type Patient = { id: string; clientId: string; code: string; status: "pending_clinical" | "complete"; diseaseCategory: string | null } & Partial<PatientClinical>;
// 0045: day null is "Day pending" (a tube received before its day is known); orderCode: the order it arrived with.
export type Visit = { id: string; patientId: string; day: number | null; label: string | null; orderCode?: string | null; collectionTime?: string | null } & VisitRequest & VisitComment
  & { atlasExclusions?: AtlasExclusion[]; conditions?: string[] | null; location?: TubeLocation | null;
    // 0084 (ASTR21): the place could not be read (live): not "no place".
    locationUnread?: boolean };
// The tube's comment (0054): one line of 280 characters at most, who wrote it (a user id) and when.
export type VisitComment = { comment?: string | null; commentBy?: string | null; commentAt?: string | null };
// The visit's requests (0051, docs/integration/admin-atlas-bridge.md): who asked (requested_by), what for
// (behaviour_atlas, partner_centre and its recipient), the reception date, and the Atlas token with its issue, set once
// the visit is first requested for the Atlas and never changed. requestClearedAt: when the Atlas request was removed.
export type VisitRequest = {
  tubeToken?: string | null; tubeIssue?: string | null; requestedBy?: string | null; requestedFor?: string[]; partnerRecipient?: string | null;
  receivedOn?: string | null; atlasRequestedAt?: string | null; requestClearedAt?: string | null;
  // 0055: who asked for Lipidomics (a user id) and when, stamped by the database the first time.
  lipidomicsRequestedBy?: string | null; lipidomicsRequestedAt?: string | null;
};
// 0045: the approved clinical fields besides disease_category (age 90 = 90 or older).
export type PatientClinical = {
  diagnosis: string | null; age: number | null; sex: "female" | "male" | "other" | null; hospitalized: boolean | null;
  careLevel: string | null; diedInHospital: boolean | null; daysToDischarge: number | null;
};
// What admin.assign_order_visits returns (camelCase): the order's samples now linked and their distinct visits.
export type VisitReport = {
  linked: number; visits: number; patientsCreated: number; visitsCreated: number;
  withoutDay: { sampleCode: string; timePointTerm: string | null }[]; withoutPatient: string[];
  // 0051: the live neutrophil samples whose visit the automatic path could not request for the Atlas, and why.
  atlasSkipped?: AtlasSkip[];
  // The automatic path could not run (its call was refused or failed): the samples are saved and linked anyway.
  atlasFailed?: boolean;
  // 0066: pending tubes dated by the link (the draw's own tube, not a second visit), and the samples whose link the
  // database refused (left where they were; the others were linked), with why.
  visitsDated?: number; refused?: { sampleCode: string; reason: string }[];
  // 0066 (ASTR1): samples whose patient has a pending tube received on another day than their shipment: that tube was
  // left pending (the sample got its own visit), with why.
  pendingKept?: { sampleCode: string; reason: string }[];
};
// The demo's records. orderStudy: order code → study id; sampleVisit: sample code → visit id; atlas: the sample codes
// marked as going to the Behaviour Atlas (0044; absent in a state saved before it); sources: each client's clinical
// metadata source and its sync state (0047).
export type DemoStudyState = {
  studies: Study[]; patients: Patient[]; visits: Visit[]; orderStudy: Record<string, string>; sampleVisit: Record<string, string>; atlas?: string[];
  atlasUnmarked?: string[];
  sources?: Record<string, DemoClinicalSource>;
  // 0048: the study datasets this browser published (absent: only the synthetic STD001 v1).
  studyDatasets?: DemoStudyDataset[];
  // 0058: each client's pseudonym numbers (client id → person → n, shown as PX-01 ...; a person is "patient:<id>" or
  // "term:<key>", lib/pseudonym.ts), given by its order and study builds.
  pseudonyms?: Record<string, Record<string, number>>;
  // Behaviour datasets (phase P3) this browser built or signed (absent: the synthetic STD001 v1 signed and v2 not signed).
  behaviourDatasets?: DemoBehaviourDataset[];
};
export type DemoBehaviourDataset = {
  id: string; studyCode: string; version: number; status: "built" | "released" | "withdrawn"; builtAt: string; builtBy: string | null;
  releasedAt: string | null; releasedBy: string | null; draws: number; samples: number; sha256: string; changes: string[];
  atlasGroupChanged?: number | null;
};
export type DemoStudyDataset = {
  id: string; studyCode: string; version: number; status: "released" | "withdrawn"; releasedAt: string; releasedBy: string;
  sha256: string; sourceIds: string[]; samples: number; lipids: number | null;
};
// checkedAt null: the demo says the last sync was at the top of the current hour while the source is on.
export type DemoClinicalSource = { site: string; fileId: string; enabled: boolean; setAt: string | null; setBy?: string | null; checkedAt: string | null; syncAppliedAt: string | null };
// receptionDays (ASTR15): the proof of the sample's draw for a pending tube, as admin.pending_draw reads it: the lab day of
// its own shipment, else those of the order's shipments. orderCode: its order (a pending tube of another order stays).
export type StudySample = { code: string; sampleNumber: number; patient_term: string | null; time_point_term: string | null; receptionDays?: readonly string[]; orderCode?: string };

export const emptyStudyState = (): DemoStudyState => ({ studies: [], patients: [], visits: [], orderStudy: {}, sampleVisit: {} });
export const studyCode = (n: number) => `STD${n < 1000 ? String(n).padStart(3, "0") : String(n)}`;

const BASELINE = /^(bl|baseline|t0)$/i;
const MINUS = /^(d|days?)?[\s_.]*-(\d{1,5})$/i;

// The study day a time point term names, as admin.visit_day: the registry's day labels ("D7", "Day 7", "d07",
// "day_7", "7"), a minus right before the digits ("D-3", "Day -3", "-3"), and "BL", "T0", "baseline" for day 0.
export function visitDay(term: string | null | undefined): number | null {
  const text = (term ?? "").trim();
  if (!text) return null;
  if (BASELINE.test(text)) return 0;
  const minus = MINUS.exec(text);
  if (minus) return -Number(minus[2]) || 0;
  const label = dayLabel(text);
  return label && !/\d{6}$/.test(text) ? label.day : null; // five digits at most, as the database
}

// The visit label a term gives, as admin.visit_label: none for a plain day, else the trimmed term (BL, T0, Crisis).
export function visitLabel(term: string | null | undefined): string | null {
  const text = (term ?? "").trim();
  if (!text) return null;
  return visitDay(text) === null || BASELINE.test(text) ? text : null;
}

// admin.assign_order_visits over the demo's records: the missing patients of the client (pending_clinical) and visits
// are created and each sample whose term gives a day points at its visit; the others are left as they are and reported.
export function assignVisits(state: DemoStudyState, clientId: string, samples: StudySample[], nextId: () => string,
  receptionDays: readonly string[] = []): { state: DemoStudyState; report: VisitReport } {
  const patients = [...state.patients];
  const visits = [...state.visits];
  const sampleVisit = { ...state.sampleVisit };
  let patientsCreated = 0;
  let visitsCreated = 0;
  let visitsDated = 0;
  const ordered = [...samples].sort((a, b) => a.sampleNumber - b.sampleNumber);
  const items: { code: string; term: string | null; patient: Patient; day: number; proof: readonly string[]; orderCode?: string }[] = [];
  // As admin.resolve_person for the link (0061, ASTR15): the client's exact code ignoring case first, else the one person
  // with the same key (P-31, p31, P-031), else a new one with the standard spelling; two people with the key: unlinked.
  // ASTR42 (0070): as admin.resolve_person (0069/0070), a new code that is a stored patient's code up to separators and
  // leading zeros (Yale-099 beside Yale-99) creates nobody: its samples are refused, naming the stored code (never one
  // that looks like a record number).
  const refusedTerms = new Map<string, string>();
  const resolve = (text: string): Patient | null => {
    const own = patients.filter(p => p.clientId === clientId);
    const exact = own.find(p => p.code.toLowerCase() === text.toLowerCase());
    if (exact) return exact;
    const keyed = own.filter(p => personKey(p.code) === personKey(text));
    if (keyed.length) return keyed.length === 1 ? keyed[0] : null;
    const newCode = standardName(text)?.code ?? text;
    const twin = own.find(p => patientCodeKey(p.code) === patientCodeKey(newCode));
    if (twin) {
      refusedTerms.set(text.toLowerCase(), refusesPatientCode(twin.code)
        ? "A patient of this client already has this ID up to leading zeros: correct the PatientTerm"
        : `Patient ${twin.code} is already recorded for this client: write ${twin.code} in the PatientTerm`);
      return null;
    }
    const patient: Patient = { id: nextId(), clientId, code: newCode, status: "pending_clinical", diseaseCategory: null };
    patients.push(patient);
    patientsCreated += 1;
    return patient;
  };
  for (const item of ordered) {
    const code = (item.patient_term ?? "").trim();
    const day = visitDay(item.time_point_term);
    // A term the database refuses as a patient code (0061) links nobody.
    if (!code || day === null || refusesPatientCode(code)) continue;
    const patient = resolve(code);
    if (!patient) continue;
    items.push({ code: item.code, term: item.time_point_term, patient, day, proof: item.receptionDays ?? receptionDays, orderCode: item.orderCode });
  }
  // As admin.assign_order_visits (0066): the days each patient does not have yet, before anything is created.
  const newDays = new Map<string, Set<number>>();
  for (const { patient, day } of items) {
    if (visits.some(v => v.patientId === patient.id && v.day === day)) continue;
    newDays.set(patient.id, (newDays.get(patient.id) ?? new Set()).add(day));
  }
  // The patient's pending tube that is this draw, as admin.pending_draw (0067, ASTR1/ASTR15): a tube is ruled out when a
  // sample's proof names other days, when it came with another order, or when it holds a token and the day is outside
  // 0-999 (day null: a donor's draw). The draw is the one tube received on a proven day, else the only pending tube when
  // nothing rules it out.
  const pendingDraw = (patientId: string, draw: typeof items, day: number | null) => {
    const judged = visits.filter(v => v.patientId === patientId && v.day === null).map(v => {
      const on = v.receivedOn;
      const contradicted = !!on && draw.some(item => item.proof.length > 0 && !item.proof.includes(on));
      const otherOrder = !!v.orderCode && draw.some(item => item.orderCode !== undefined && item.orderCode !== v.orderCode);
      const badToken = !!v.tubeToken && day !== null && (day < 0 || day > 999);
      return { v, fit: !contradicted && !otherOrder && !badToken, shown: !!on && draw.some(item => item.proof.includes(on)) };
    });
    const shown = judged.filter(item => item.fit && item.shown);
    if (shown.length === 1) return shown[0].v;
    return judged.length === 1 && judged[0].fit ? judged[0].v : undefined;
  };
  for (const { code, term, patient, day } of items) {
    let visit = visits.find(v => v.patientId === patient.id && v.day === day);
    const donor = personParts(patient.code)?.kind === "donor";
    // The draw's samples: the patient's samples of that day (a donor's: all of them), as the database groups them.
    const draw = items.filter(item => item.patient.id === patient.id && (donor || item.day === day));
    if (!visit && donor) {
      // A donor's tube has no day (A3-18): its pending tube, or a new one without a day.
      visit = pendingDraw(patient.id, draw, null);
      if (!visit) {
        visit = { id: nextId(), patientId: patient.id, day: null, label: null, receivedOn: receptionDays.length === 1 ? receptionDays[0] : null };
        visits.push(visit);
        visitsCreated += 1;
      }
    } else if (!visit && newDays.get(patient.id)?.size === 1) {
      // The patient's one new day dates its compatible pending tube instead of a second visit (ASTR15).
      const pending = pendingDraw(patient.id, draw, day);
      if (pending) {
        visit = { ...pending, day, label: pending.label ?? visitLabel(term) };
        visits[visits.findIndex(v => v.id === pending.id)] = visit;
        visitsDated += 1;
      }
    }
    if (!visit) {
      visit = { id: nextId(), patientId: patient.id, day, label: visitLabel(term) };
      visits.push(visit);
      visitsCreated += 1;
    }
    sampleVisit[code] = visit.id;
  }
  const linked = ordered.filter(item => sampleVisit[item.code]);
  // ASTR42 (0071): as the database, a refused term is reported also for a sample still linked from before (its term
  // was corrected to the refused spelling since): it keeps its tube, and the refusal is never hidden by that link.
  const refused = ordered.flatMap(item => {
    const reason = visitDay(item.time_point_term) !== null ? refusedTerms.get((item.patient_term ?? "").trim().toLowerCase()) : undefined;
    return reason ? [{ sampleCode: item.code, reason }] : [];
  });
  const unlinked = ordered.filter(item => !sampleVisit[item.code] && !refused.some(entry => entry.sampleCode === item.code));
  return {
    state: { ...state, patients, visits, sampleVisit },
    report: {
      linked: linked.length, visits: new Set(linked.map(item => sampleVisit[item.code])).size, patientsCreated, visitsCreated,
      withoutDay: unlinked.filter(item => visitDay(item.time_point_term) === null).map(item => ({ sampleCode: item.code, timePointTerm: item.time_point_term })),
      withoutPatient: unlinked.filter(item => visitDay(item.time_point_term) !== null).map(item => item.code),
      ...(visitsDated ? { visitsDated } : {}),
      ...(refused.length ? { refused } : {}),
    },
  };
}

// The counts the registry shows after a save (and passes in its address): how many of the order's samples point at a
// visit, their distinct visits, and how many were left without a day or without a patient term.
export type VisitCounts = { linked: number; visits: number; withoutDay: number; withoutPatient: number };
export const visitCounts = (report: VisitReport): VisitCounts =>
  ({ linked: report.linked, visits: report.visits, withoutDay: report.withoutDay.length, withoutPatient: report.withoutPatient.length });

// "5 samples linked to 4 visits · 1 without a day", plus " · 2 without a patient" when some have no patient term.
export function visitLinkMessage(counts: VisitCounts): string {
  const parts = [`${plural(counts.linked, "sample")} linked to ${plural(counts.visits, "visit")}`, `${counts.withoutDay} without a day`];
  if (counts.withoutPatient) parts.push(`${counts.withoutPatient} without a patient`);
  return parts.join(" · ");
}

// What "Link again" on the order page says (0066): the counts, the pending tubes it dated, and each refused sample with
// why ("ORD003-S002: The Atlas visit day must be between 0 and 999").
export function relinkMessage(report: VisitReport): string {
  const parts = [visitLinkMessage(visitCounts(report))];
  if (report.visitsDated) parts.push(`${plural(report.visitsDated, "pending tube")} dated`);
  if (report.refused?.length) parts.push(`not linked: ${report.refused.map(item => `${item.sampleCode} (${item.reason})`).join("; ")}`);
  if (report.pendingKept?.length) parts.push(`pending tube left pending: ${report.pendingKept.map(item => `${item.sampleCode} (${item.reason})`).join("; ")}`);
  return parts.join(" · ");
}

// ---------------------------------------------------------------- demo studies (synthetic)
// Example Cedar's patients SYN-001..004: their tubes of days 0, 7 and 14 each give a plasma and a neutrophil sample to
// the lipidomics follow-up STD001 (ORD044 holds days 0 and 7, ORD057 day 14) and, from the same tubes of days 0 and 7,
// a monocyte sample to a second study, STD002 (ORD047). So every patient appears in two studies.
export const DEMO_CLIENT = "example-cedar";
const DEMO_STUDIES: Study[] = [
  { id: "example-study-1", clientId: DEMO_CLIENT, code: "STD001", title: "Synthetic follow-up study" },
  { id: "example-study-2", clientId: DEMO_CLIENT, code: "STD002", title: "Synthetic monocyte study" },
];
type DemoStudySample = StudySample & { matrix: string };
function demoSamples(orderCode: string, days: number[], matrices: string[]): DemoStudySample[] {
  const rows: DemoStudySample[] = [];
  for (const patient of ["SYN-001", "SYN-002", "SYN-003", "SYN-004"]) {
    for (const day of days) {
      for (const matrix of matrices) {
        const n = rows.length + 1;
        rows.push({ code: `${orderCode}-S${String(n).padStart(3, "0")}`, sampleNumber: n, patient_term: patient, time_point_term: day === 0 ? "BL" : `D${day}`, matrix });
      }
    }
  }
  return rows;
}
export const demoStudySamples: Record<string, DemoStudySample[]> = {
  ORD044: demoSamples("ORD044", [0, 7], ["plasma", "neutrophils"]),
  ORD057: demoSamples("ORD057", [14], ["plasma", "neutrophils"]),
  ORD047: demoSamples("ORD047", [0, 7], ["monocytes"]),
};
// One more draw of ORD057 whose time point gives no day ("Crisis"): on no visit, counted under the matrix.
export const demoStudyDrawsWithoutDay: DemoStudySample[] = [
  { code: "ORD057-S009", sampleNumber: 9, patient_term: "SYN-003", time_point_term: "Crisis", matrix: "plasma" },
];
// Two plasma samples go to the Behaviour Atlas: SYN-001's baseline (SYN-001-D0) and SYN-002's day 7 (SYN-002-D7).
export const demoAtlasSamples = ["ORD044-S001", "ORD044-S007"];
// The synthetic tokens of the Atlas draws of the seed, and the synthetic reception date of a seeded draw.
export const demoAtlasTokens: Record<string, { token: string; issue: string }> = {
  "SYN-001-D0": { token: "T-7K3QF", issue: "00000000-0000-4000-8000-000000000051" },
  "SYN-002-D7": { token: "T-B2C4D", issue: "00000000-0000-4000-8000-000000000052" },
};
const demoReceivedOn = (day: number | null) => new Date(Date.UTC(2099, 2, 1 + (day ?? 0))).toISOString().slice(0, 10);
// Example Cedar's clinical metadata source: the hospital workbook through the lab's browser (a synthetic site and GUID).
export const demoClinicalSource = (): DemoClinicalSource => ({
  site: "https://example-cedar-my.sharepoint.com/personal/synthetic_clinician", fileId: "0a1b2c3d-0000-4000-8000-000000000047", enabled: true,
  setAt: null, checkedAt: null, syncAppliedAt: null,
});

export function seedDemoStudies(): DemoStudyState {
  let state: DemoStudyState = {
    ...emptyStudyState(), studies: [...DEMO_STUDIES],
    orderStudy: { ORD044: DEMO_STUDIES[0].id, ORD057: DEMO_STUDIES[0].id, ORD047: DEMO_STUDIES[1].id },
  };
  let n = 0;
  const nextId = () => `example-study-record-${++n}`;
  for (const samples of Object.values(demoStudySamples)) state = assignVisits(state, DEMO_CLIENT, samples, nextId).state;
  // Each synthetic draw was received on day 0 + its day of a synthetic 2099 calendar; the two draws of the Atlas
  // samples are requested for the Atlas with fixed synthetic tokens (0051).
  const codeOf = new Map(state.patients.map(patient => [patient.id, patient.code]));
  const visits = state.visits.map(visit => {
    const received = { ...visit, receivedOn: demoReceivedOn(visit.day), requestedFor: [] as string[] };
    const token = demoAtlasTokens[`${codeOf.get(visit.patientId)}-D${visit.day}`];
    return token ? { ...received, requestedFor: ["behaviour_atlas"], tubeToken: token.token, tubeIssue: token.issue, atlasRequestedAt: "2099-03-01T15:00:00.000Z" } : received;
  });
  return { ...state, visits, atlas: [...demoAtlasSamples], sources: { [DEMO_CLIENT]: demoClinicalSource() } };
}
