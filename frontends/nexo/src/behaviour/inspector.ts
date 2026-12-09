// The Inspector of a behaviour card (phase P5b item 4): the Data tab's fields (behaviour B1..B5, condition, patient, draw,
// day and measure where the card has them) and the Stats tab's median and range table, exactly as the API returned it
// (never a test, never a p-value: behaviour-dataset.md section 11). Pure functions; the React tabs draw them.
import type { FollowUpSelection } from '../followUpView/model';
import { behaviourInfo, followsDay, followsPatient, type BehaviourField, type BehaviourKind } from './catalog';
import { CONTROL, drawName, drawsOf, measuresOf, patientsOf, resolveOptions, type BehaviourInputs, type StatsTable } from './cards';
import { BEHAVIOURS, type BehaviourSummary } from '../behaviourCharts/types';

export interface FieldOption { value: string; label: string }
export interface FieldModel { id: BehaviourField; label: string; value: string; options: FieldOption[] }
const LABELS: Record<BehaviourField, string> = { behaviour: 'Behaviour', condition: 'Condition', patient: 'Patient', draw: 'Draw', day: 'Day', measure: 'Measure' };
const str = (v: unknown) => typeof v === 'string' ? v : '';

/** The Data tab's fields of a card, each with its value and choices; an empty value follows the canvas lens. */
export function dataFields(kind: BehaviourKind, inputs: BehaviourInputs, summary: BehaviourSummary, selection: FollowUpSelection = {}): FieldModel[] {
  const o = resolveOptions(kind, inputs, summary, selection), info = behaviourInfo[kind];
  const sampleCondition = info.fields.includes('condition') ? o.condition : undefined;
  return info.fields.map((id): FieldModel => {
    switch (id) {
      case 'behaviour': return { id, label: LABELS[id], value: o.behaviour, options: BEHAVIOURS.map(b => ({ value: b, label: b })) };
      case 'condition': {
        const list = kind === 'response' ? summary.conditions.filter(c => c !== CONTROL) : summary.conditions;
        return { id, label: LABELS[id], value: o.condition, options: [...(kind === 'cells' ? [{ value: '', label: 'All conditions' }] : []), ...list.map(c => ({ value: c, label: c }))] };
      }
      case 'patient': {
        const follow = followsPatient(kind) ? [{ value: '', label: 'Follow canvas · ' + o.patient }] : [];
        const raw = str(inputs.patient), pinned = patientsOf(summary).includes(raw) ? raw : '';
        return { id, label: LABELS[id], value: follow.length ? pinned : pinned || o.patient, options: [...follow, ...patientsOf(summary).map(p => ({ value: p, label: p }))] };
      }
      case 'draw': {
        const draws = drawsOf(summary, o.patient, sampleCondition), raw = str(inputs.drawId);
        const follow = { value: '', label: 'Follow canvas day · ' + (o.draw ? drawName(o.draw) : 'none') };
        return { id, label: LABELS[id], value: draws.some(d => d.drawId === raw) ? raw : '', options: [follow, ...draws.map(d => ({ value: d.drawId, label: drawName(d) }))] };
      }
      case 'day': {
        const later = summary.days.map(d => d.label).filter(d => d !== 'D0'), raw = str(inputs.day);
        const follow = followsDay(kind) ? [{ value: '', label: 'Follow canvas · ' + o.day }] : [];
        return { id, label: LABELS[id], value: later.includes(raw) ? raw : follow.length ? '' : o.day, options: [...follow, ...later.map(d => ({ value: d, label: d + ' vs D0' }))] };
      }
      case 'measure': return { id, label: LABELS[id], value: o.measure, options: measuresOf(summary).map(m => ({ value: m, label: m })) };
    }
  });
}
/** The inputs after one field changed. A new patient lets go of a pinned draw (a draw names its patient). */
export function changedInputs(inputs: BehaviourInputs, field: BehaviourField, value: string): BehaviourInputs {
  const key = field === 'draw' ? 'drawId' : field;
  const next: Record<string, unknown> = { ...inputs, [key]: value || undefined };
  if (field === 'patient') delete next.drawId;
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return next as BehaviourInputs;
}

/** The kinds whose Stats tab shows the API's median and range table. */
export const STATS_KINDS: readonly BehaviourKind[] = ['group-dots', 'trajectories', 'response', 'change', 'donors', 'measures'];
export const hasBehaviourStats = (kind: BehaviourKind | undefined) => !!kind && STATS_KINDS.includes(kind);
export const STATS_NOTE = 'Median and range (min to max) as the API computes them. No statistical test, no p-value.';

/** One value as the table prints it: a share in %, a change in percentage points, a measure as it is. */
export function formatStat(value: number | null, unit: StatsTable['unit']): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (unit === 'measure') return Number(value.toPrecision(4)).toString();
  const points = value * 100, text = points.toFixed(1);
  return unit === 'change' ? (points > 0 ? '+' : '') + text + ' pp' : text + ' %';
}
/** One row as the table prints it; `low`: one of its values comes from a low sample (marked, kept in the median). */
export interface StatsLine { key: string; n: number; median: string; range: string; note: string; low: boolean }
export function statsLines(table: StatsTable): StatsLine[] {
  const rows = table.overall ? [...table.rows, table.overall] : table.rows;
  return rows.map(r => ({ key: r.key, n: r.n, median: formatStat(r.median, table.unit),
    range: r.min === null || r.max === null ? '—' : formatStat(r.min, table.unit) + ' to ' + formatStat(r.max, table.unit), note: r.note ?? '', low: !!r.low }));
}
