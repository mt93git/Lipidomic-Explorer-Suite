// The Nexo shell around a behaviour session (phase P5b items 1, 2 and 5): where a dataset session goes when it opens,
// the Day and Patient lenses of its canvas, what its read-only Prepare screen says, and the plain message of a shared
// board R cannot open. Every value comes from the API's behaviour summary; nothing here computes a statistic.
import type { Session } from '../api/types';
import type { CanvasFollowUp } from '../followUpView/preference';
import type { FollowUpIndex } from '../followUpView/model';
import type { BehaviourSummary, DrawInfo } from '../behaviourCharts/types';
import { PENDING } from '../behaviourCharts/style';
import { isBehaviourSession } from './session';

/** The first screen of a dataset session the API has opened: a behaviour session passes its own Prepare and quality
 *  check before the canvas (unless they were passed already); a lipid session keeps today's path untouched. */
export type DatasetRoute = 'lipid' | 'behaviour-prepare' | 'canvas';
export function datasetRoute(session: Pick<Session, 'dataset'> & { datasetKind?: unknown }, checked: boolean): DatasetRoute {
  if (!isBehaviourSession(session)) return 'lipid';
  return checked ? 'canvas' : 'behaviour-prepare';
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
  counts: { cells: number; samples: number; subjects: number; draws: number };
  /** Each group with the patients that have a draw in it. */
  groups: { name: string; subjects: number }[];
  /** Patients with a draw whose group is "Diagnosis pending": shown apart, never inside a group. */
  pending: number;
  days: { label: string; patients: number }[];
  undated: number;
  conditions: string[];
  minCells: number;
  rules: string[];
}
export const PREPARE_RULES = (minCells: number) => [
  'Each patient counts once between groups: the first draw that has the condition.',
  'Median and range only. No statistical test and no p-value.',
  `Samples with fewer than ${minCells} cells are marked low and kept in every median.`,
];
const exported = (d: DrawInfo) => d.status === 'exported';
export function prepareModel(summary: BehaviourSummary): PrepareModel {
  const draws = summary.drawList ?? [];
  // The group is the draw's (the Atlas rule per sample): a patient counts in each group one of their draws has.
  const count = (group: string) => new Set(draws.filter(d => d.group === group).map(d => d.patient)).size;
  const named = summary.groups.filter(g => g !== PENDING);
  const days = summary.days.map(day => ({ label: day.label, patients: new Set(draws.filter(d => exported(d) && d.day === day.day).map(d => d.patient)).size }));
  return {
    counts: { cells: summary.cells, samples: summary.samples, subjects: summary.subjects, draws: summary.draws },
    groups: named.map(name => ({ name, subjects: count(name) })), pending: count(PENDING), days,
    undated: draws.filter(d => exported(d) && d.day === null).length, conditions: [...summary.conditions], minCells: summary.minCells,
    rules: PREPARE_RULES(summary.minCells),
  };
}

/** A shared project whose board R refused (the sidecar writes meta engineStatus 'unsupported', engineReason
 *  'kind_not_supported', followed by collab/session.ts followEngineStatus): App shows this plain message instead. */
export const UNSUPPORTED_TITLE = 'This board cannot open in a shared project yet';
export const UNSUPPORTED_MESSAGE = 'Its dataset opens in Nexo on its own, outside a shared project. Open it again from Start or from the Admin to work on it.';
