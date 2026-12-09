// The Nexo shell around a behaviour session (phase P5b items 1, 2 and 5): where a dataset session goes when it opens,
// the Day and Patient lenses of its canvas, what its read-only Prepare screen says, and the plain message of a shared
// board R cannot open. Every value comes from the API's behaviour summary; nothing here computes a statistic.
import type { Session } from '../api/types';
import type { CanvasFollowUp } from '../followUpView/preference';
import type { FollowUpIndex } from '../followUpView/model';
import type { BehaviourSummary, DrawInfo } from '../behaviourCharts/types';
import { PENDING } from '../behaviourCharts/style';
import { visitStatusText } from '../behaviourCharts/drawReasons';
import { windowSettings } from '../behaviourCharts/transitions';
import type { VisitStatus } from '../behaviourCharts/types';
import { CONTROL, MEASURES } from './cards';
import { isBehaviourSession } from './session';

/** The first screen of a dataset session the API has opened: a behaviour session passes its own Prepare and quality
 *  check before the canvas (unless they were passed already); a lipid session keeps today's path untouched. */
export type DatasetRoute = 'lipid' | 'behaviour-prepare' | 'behaviour-waiting' | 'canvas';
/** How a behaviour dataset is being opened (CANDASTRA-5, decision G8.4, the lab preparation handoff as on the lipid
 *  side): `labPrepared` opens the dataset's project, whose settings the lab's Prepare and check left (Start's project
 *  row, or a bare link that found it), so the lab already passed both; `membersPrepare` false is a client member whose
 *  client's members do not prepare (the open answer's field, or the released list's row for an older API). */
export interface BehaviourOpen { labPrepared?: boolean; membersPrepare?: boolean }
export function datasetRoute(session: Pick<Session, 'dataset'> & { datasetKind?: unknown }, checked: boolean, open: BehaviourOpen = {}): DatasetRoute {
  if (!isBehaviourSession(session)) return 'lipid';
  if (checked || open.labPrepared) return 'canvas';
  // Never the behaviour Prepare, never a board of their own: they wait for the lab's (Start's "Waiting for the lab").
  return open.membersPrepare === false ? 'behaviour-waiting' : 'behaviour-prepare';
}
/** The open answer's `membersPrepare` (false only for a client member whose client's members do not prepare); undefined
 *  from an API that does not send it. */
export function sessionMembersPrepare(session: unknown): boolean | undefined {
  const value = (session as { membersPrepare?: unknown } | null | undefined)?.membersPrepare;
  return typeof value === 'boolean' ? value : undefined;
}
/** The settings a behaviour board's project keeps (meta.origin.settings): the session's settings object, `{}` when it
 *  has none. */
export function behaviourSettings(session: unknown): Record<string, unknown> {
  const value = (session as { settings?: unknown } | null | undefined)?.settings;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** The summary a behaviour session carries (the API's /datasets/sessions answer has it), when it has the API's shape. */
export function sessionSummary(session: unknown): BehaviourSummary | undefined {
  const summary = (session as { summary?: Partial<BehaviourSummary> } | null | undefined)?.summary;
  return summary && summary.datasetKind === 'behaviour' && Array.isArray(summary.days) ? summary as BehaviourSummary : undefined;
}

/** The canvas Day and Patient lenses of a behaviour session, as in follow-up: the numbered days (undated draws are never
 *  a day) and the patients, each sample mapped to its patient, day and group. Kept per dataset version, like follow-up. */
export function behaviourIndex(summary: BehaviourSummary): FollowUpIndex {
  const draws = new Map((summary.drawList ?? []).map(d => [d.drawId, d]));
  const samples = new Map<string, { patient?: string; day?: string; group?: string }>();
  for (const s of summary.sampleList ?? []) {
    const draw = draws.get(s.drawId);
    samples.set(s.sampleId, { patient: s.patient, ...(draw?.day != null && { day: 'D' + draw.day }), ...(draw && { group: draw.group }) });
  }
  return { days: summary.days.map(d => d.label), patients: [...new Set((summary.drawList ?? []).map(d => d.patient))], samples };
}
export function behaviourFollowUp(session: { dataset?: { adminDatasetId?: string; version?: number; sha256?: string } | null; summary?: unknown }, scope?: string): CanvasFollowUp | undefined {
  const summary = sessionSummary(session);
  if (!summary) return undefined;
  const id = scope ?? session.dataset?.adminDatasetId ?? session.dataset?.sha256 ?? 'behaviour';
  return { index: behaviourIndex(summary), key: `nexo.behaviour-lens:${id}:${session.dataset?.version ?? 1}` };
}

/** What the read-only behaviour Prepare screen shows (v1 has no setting to change). */
export interface PrepareModel {
  counts: { cells: number; samples: number; subjects: number; draws: number; exported: number };
  /** The named condition the group counts use (decision G7.2). */
  condition: string;
  /** Each group with its patients in `condition`: each patient once, by the group of their first exported draw with it
   *  (the selection every group plot uses, behaviour-dataset.md section 4). */
  groups: { name: string; subjects: number }[];
  /** Patients whose chosen draw is "Diagnosis pending": shown apart ("n pending, not in groups"), never in a group. */
  pending: number;
  days: { label: string; patients: number }[];
  undated: number;
  conditions: string[];
  minCells: number;
  rules: string[];
  /** Draws with no behaviour (withheld or nothing exported), with their reasons in words (section 3.2). */
  notExported: { drawId: string; patient: string; when: string; mark: string; why: string }[];
  /** The cell measures the dataset carries, those its Atlas version lacks, and the units note. */
  measures: { kept: number; total: number; missing: string[]; units: string };
  /** The window settings of the transitions. */
  window: string;
}
export const PREPARE_RULES = (minCells: number) => [
  'Each patient counts once between groups: the first draw that has the condition.',
  'Median and range only. No statistical test and no p-value.',
  `Samples with fewer than ${minCells} cells are marked low and kept in every median.`,
];
const exported = (d: DrawInfo) => d.status === 'exported';
/** The units note when the dataset does not confirm them (CONTEXT.md: the 27 measures are left without units). */
export const UNITS_NOT_CONFIRMED = 'Units not confirmed.';
/** Each patient's group in `condition`: the group of their first exported draw (by draw order) with a sample in it. */
export function groupsIn(summary: BehaviourSummary, condition: string): Map<string, string> {
  const withCondition = new Set((summary.sampleList ?? []).filter(s => s.condition === condition).map(s => s.drawId));
  const chosen = new Map<string, DrawInfo>();
  for (const d of summary.drawList ?? []) if (exported(d) && withCondition.has(d.drawId)) {
    const kept = chosen.get(d.patient); if (!kept || d.drawOrder < kept.drawOrder) chosen.set(d.patient, d);
  }
  return new Map([...chosen].map(([patient, d]) => [patient, d.group]));
}
export function prepareModel(summary: BehaviourSummary, condition?: string): PrepareModel {
  const draws = summary.drawList ?? [];
  const named = summary.groups.filter(g => g !== PENDING);
  const chosenCondition = condition && summary.conditions.includes(condition) ? condition : summary.conditions.includes(CONTROL) ? CONTROL : summary.conditions[0] ?? '';
  const groupOf = [...groupsIn(summary, chosenCondition).values()];
  const count = (group: string) => groupOf.filter(g => g === group).length;
  const days = summary.days.map(day => ({ label: day.label, patients: new Set(draws.filter(d => exported(d) && d.day === day.day).map(d => d.patient)).size }));
  const notExported = draws.filter(d => !exported(d)).map(d => {
    const text = visitStatusText({ status: d.status as VisitStatus, reasons: (d.losses ?? []).map(l => l.code + ':' + l.n) });
    return { drawId: d.drawId, patient: d.patient, when: d.day === null ? 'undated draw ' + d.drawOrder : 'D' + d.day, mark: text.mark, why: text.why ?? text.mark };
  });
  const missing = MEASURES.filter(m => summary.missingMeasures.includes(m));
  return {
    counts: { cells: summary.cells, samples: summary.samples, subjects: summary.subjects, draws: summary.draws, exported: draws.length ? draws.filter(exported).length : summary.draws },
    condition: chosenCondition, groups: named.map(name => ({ name, subjects: count(name) })), pending: count(PENDING), days,
    undated: draws.filter(d => exported(d) && d.day === null).length, conditions: [...summary.conditions], minCells: summary.minCells,
    rules: PREPARE_RULES(summary.minCells), notExported,
    measures: { kept: MEASURES.length - missing.length, total: MEASURES.length, missing, units: UNITS_NOT_CONFIRMED },
    window: windowSettings(summary),
  };
}

/** A shared project whose board R refused (the sidecar writes meta engineStatus 'unsupported', engineReason
 *  'kind_not_supported', followed by collab/session.ts followEngineStatus): App shows this plain message instead. */
export const UNSUPPORTED_TITLE = 'This board cannot open in a shared project yet';
export const UNSUPPORTED_MESSAGE = 'Its dataset opens in Nexo on its own, outside a shared project. Open it again from Start or from the Admin to work on it.';
export const UNSUPPORTED_START = 'Go to Start';
