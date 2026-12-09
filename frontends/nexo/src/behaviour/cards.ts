// A behaviour card (phase P5b item 3): its settings resolved against the dataset and the canvas lens, the routes it
// asks for on demand, the P5a builder that draws it, its Stats table (the API's median and range, never a test) and its
// rows for the CSV export. The builders and the API own every number; this file only chooses and passes them on.
import type { Figure } from '../editor/applyEditor';
import type { FollowUpSelection } from '../followUpView/model';
import { withLensNotes } from '../followUpCharts/frame';
import { behaviourInfo, followsDay, followsPatient, marksPatient, type BehaviourKind } from './catalog';
import { behaviourRoute, behaviourSummary } from './session';
import { cellsPerSample, minutesByCondition, sampleName } from './quality';
import { cellMap, measuresByBehaviour, missingIn, mixByCondition, withoutValue } from '../behaviourCharts/sample';
import { conditionResponse, donorDifference, groupDots, mixByGroup } from '../behaviourCharts/groups';
import { changeFromD0, mixAcrossVisits, visitTrajectories } from '../behaviourCharts/visits';
import { switchesByGroup, switchesByVisit, switchesInVideo } from '../behaviourCharts/transitions';
import { minCardHeight, pendingNote, readableFonts, withBehaviourTitle, PENDING } from '../behaviourCharts/style';
import { BEHAVIOURS, isBehaviour, type Behaviour, type BehaviourSummary, type CellSummary, type DrawInfo, type MixRow, type SummaryRow } from '../behaviourCharts/types';
import type { Session } from '../api/types';

/** The 27 cell measures of workbook v1 (behaviour-dataset.md section 3.6); the summary's missingMeasures are left out. */
export const MEASURES = ['TraveledDistance', 'MeanVelocity', 'StdVelocity', 'MaxVelocity', 'MinVelocity', 'CVvelocity', 'LinearDistance',
  'Tortuosity', 'MeanVolume', 'MeanSurfaceArea', 'MeanSphericity', 'MeanProlateEllipt', 'MeanOblateEllipt', 'MeanMajorAxis', 'MeanMidAxis',
  'MeanMinAxis', 'MeanAR1', 'MeanAR2', 'MeanAR3', 'AngleOfDirection_Sum', 'StdVolume', 'StdSurfaceArea', 'StdSphericity', 'StdMajorAxis',
  'StdMidAxis', 'StdMinAxis', 'AngleOfDirection_Std'] as const;
export const measuresOf = (summary: Pick<BehaviourSummary, 'missingMeasures'>) => MEASURES.filter(m => !summary.missingMeasures.includes(m));
/** The control every response is measured against (behaviour-dataset.md section 4, "Response to the condition"). */
export const CONTROL = 'Control';

export interface BehaviourInputs { behaviour?: unknown; condition?: unknown; patient?: unknown; drawId?: unknown; day?: unknown; measure?: unknown }
/** What a card draws once its saved settings, the dataset and the canvas lens are put together. */
export interface Resolved {
  kind: BehaviourKind; behaviour: Behaviour; condition: string; patient: string; draw: DrawInfo | undefined; day: string; measure: string;
  /** The lens choices this card could not follow, said under its subtitle. */
  lensNotes: string[];
}
const exported = (summary: BehaviourSummary) => (summary.drawList ?? []).filter(d => d.status === 'exported');
/** The patients in the dataset's order (PX-NN by number, as the API lists the draws). */
export const patientsOf = (summary: BehaviourSummary) => [...new Set((summary.drawList ?? []).map(d => d.patient))];
/** A patient's exported draws that have a sample in the condition (any condition when none is given), by draw order. */
export function drawsOf(summary: BehaviourSummary, patient: string, condition?: string): DrawInfo[] {
  const has = (d: DrawInfo) => !condition || (summary.sampleList ?? []).some(s => s.drawId === d.drawId && s.condition === condition);
  return exported(summary).filter(d => d.patient === patient && has(d)).sort((a, b) => a.drawOrder - b.drawOrder);
}
/** "D2", or "undated draw 3" for a draw without a numbered day (never put on a day axis). */
export const drawName = (d: DrawInfo) => d.day === null ? 'undated draw ' + d.drawOrder : 'D' + d.day;
const str = (v: unknown) => typeof v === 'string' ? v : '';

export function resolveOptions(kind: BehaviourKind, raw: BehaviourInputs, summary: BehaviourSummary, selection: FollowUpSelection = {}): Resolved {
  const info = behaviourInfo[kind], notes: string[] = [], conditions = summary.conditions;
  const behaviour = isBehaviour(raw.behaviour) ? raw.behaviour : 'B1';
  // The response opens on the condition with the most samples (an informative default, not the first by name).
  const samplesIn = (c: string) => (summary.sampleList ?? []).filter(s => s.condition === c).length;
  const others = conditions.filter(c => c !== CONTROL).map((c, i) => ({c, i})).sort((a, b) => samplesIn(b.c) - samplesIn(a.c) || a.i - b.i).map(x => x.c);
  const condition = kind === 'response' ? (others.includes(str(raw.condition)) ? str(raw.condition) : others[0] ?? '')
    : conditions.includes(str(raw.condition)) ? str(raw.condition)
    : kind === 'cells' || kind === 'mix-sample' ? '' : conditions.includes(CONTROL) ? CONTROL : conditions[0] ?? '';
  const days = summary.days.map(d => d.label);
  const laterDays = days.filter(d => d !== 'D0');
  const day = laterDays.includes(str(raw.day)) ? str(raw.day)
    : followsDay(kind) && selection.day && laterDays.includes(selection.day) ? selection.day : laterDays.at(-1) ?? '';
  const measures = measuresOf(summary), measure = measures.includes(str(raw.measure) as typeof MEASURES[number]) ? str(raw.measure) : measures[0] ?? '';
  const patients = patientsOf(summary), sampleCondition = info.fields.includes('condition') ? condition : undefined;
  let patient = '', draw: DrawInfo | undefined;
  if (info.level === 'sample' || info.level === 'visit') {
    const pinnedDraw = info.level === 'sample' ? exported(summary).find(d => d.drawId === raw.drawId && (!sampleCondition || drawsOf(summary, d.patient, sampleCondition).includes(d))) : undefined;
    const pinned = pinnedDraw?.patient ?? (patients.includes(str(raw.patient)) ? str(raw.patient) : '');
    const lens = followsPatient(kind) && selection.patient && patients.includes(selection.patient) ? selection.patient : '';
    const dated = (p: string) => drawsOf(summary, p, sampleCondition).some(d => d.day !== null);
    // With the Day lens on, a level-1 card opens on a patient that has a draw that day.
    const onLensDay = (p: string) => !!selection.day && drawsOf(summary, p, sampleCondition).some(d => d.day !== null && 'D' + d.day === selection.day);
    patient = pinned || lens || (info.level === 'sample' && selection.day ? patients.find(onLensDay) : undefined)
      || patients.find(p => info.level === 'visit' ? dated(p) : drawsOf(summary, p, sampleCondition).length) || patients[0] || '';
    if (pinned && selection.patient && selection.patient !== pinned && followsPatient(kind)) notes.push('Pinned to ' + pinned + ' (Patient lens not applied)');
    if (info.level === 'sample') {
      const mine = drawsOf(summary, patient, sampleCondition);
      const onDay = selection.day ? mine.find(d => d.day !== null && 'D' + d.day === selection.day) : undefined;
      draw = pinnedDraw ?? onDay ?? mine.find(d => d.day !== null) ?? mine[0];
      if (selection.day && !pinnedDraw && !onDay) notes.push(patient + ' has no draw at ' + selection.day + ' (Day lens not applied)');
      if (selection.day && pinnedDraw && drawName(pinnedDraw) !== selection.day) notes.push('Pinned to ' + drawName(pinnedDraw) + ' (Day lens not applied)');
    }
  }
  if (!followsPatient(kind) && !marksPatient(kind) && selection.patient) notes.push('All patients (Patient lens not applied)');
  if (selection.day && !followsDay(kind))
    notes.push(info.level === 'group' ? 'Each patient’s first draw with the condition (Day lens not applied)' : 'All days (Day filter not applied)');
  if (kind === 'change' && selection.day && raw.day && selection.day !== day) notes.push('Pinned to ' + day + ' (Day lens not applied)');
  return {kind, behaviour, condition, patient, draw, day, measure, lensNotes: notes};
}

/** One row of the Stats tab: the API's median and range, and whether a low sample is among its values. */
export type StatsRow = SummaryRow & { low?: boolean };
/** The median and range table of the Stats tab: the API's rows, as shares (%), changes (percentage points) or measures;
 *  `keyLabel` heads the first column; `notes` say what is counted apart (Diagnosis pending), what low means and the
 *  units note. Never a pooled value between groups (G7.4): only the level-3 change has an all-patients row. */
export interface StatsTable { unit: 'share' | 'change' | 'measure'; title: string; keyLabel: string; rows: StatsRow[]; overall?: StatsRow; notes: string[] }
export interface BehaviourCard {
  figure: Figure; title: string; options: Resolved; stats: StatsTable | null; csv: {columns: string[]; rows: unknown[][]};
  /** The least card body height that leaves the plot room under the note rows (minCardHeight). */
  minHeight: number;
}

function title(o: Resolved, summary: BehaviourSummary) {
  const at = o.draw ? o.patient + ' · ' + drawName(o.draw) : o.patient;
  switch (o.kind) {
    case 'cells': return 'Cells per sample' + (o.condition ? ' · ' + o.condition : '');
    case 'minutes': return 'Minutes by condition';
    case 'mix-sample': return 'Mix by condition · ' + at;
    case 'mix-group': return 'Mix by group · ' + o.condition;
    case 'group-dots': return o.behaviour + ' by group · ' + o.condition;
    case 'response': return o.behaviour + ' · ' + CONTROL + ' vs ' + o.condition;
    case 'donors': return 'Difference from ' + (summary.referenceGroup ?? 'Healthy donor').toLowerCase() + 's · ' + o.condition;
    case 'mix-visits': return o.patient + ' over visits · ' + o.condition;
    case 'trajectories': return o.behaviour + ' over visits · ' + o.condition;
    case 'change': return o.behaviour + ' · ' + o.day + ' vs D0 · ' + o.condition;
    case 'switches-sample': return 'Switches · ' + at + ' · ' + o.condition;
    case 'switches-visits': return 'Switches · ' + o.patient + ' · ' + o.condition;
    case 'switches-group': return 'Switches by group · ' + o.condition;
    case 'cell-map': return 'Cell map · ' + at + ' · ' + o.condition;
    case 'measures': return o.measure + ' · ' + at + ' · ' + o.condition;
  }
}
const SUMMARY_COLUMNS = ['key', 'n', 'median', 'min', 'max', 'note'];
const mixColumns = ['key', 'label', ...BEHAVIOURS, 'cells', 'low', 'n', 'status'];
/** The patients counted apart as Diagnosis pending among an answer's rows (points or pairs). */
const pendingOf = (rows: {patient: string; group: string}[]) => new Set(rows.filter(r => r.group === PENDING).map(r => r.patient)).size;
const lowNote = (min: number) => 'Low sample: fewer than ' + min + ' cells, marked and kept in the median.';
/** Rows marked low where one of their values comes from a low sample (`low(key)`). */
const marked = (rows: SummaryRow[], low: (key: string) => boolean): StatsRow[] => rows.map(r => ({...r, low: low(r.key)}));
/** A day's draw status and loss codes (`code:n`), for the switches over visits. */
const lossCodes = (d: DrawInfo) => (d.losses ?? []).map(l => l.code + ':' + l.n);

/** Builds the card: one request per route and body (shared by every card of the session), then the builder. */
export async function behaviourCard(session: Pick<Session, 'sessionId'>, kind: BehaviourKind, inputs: BehaviourInputs, selection: FollowUpSelection = {}): Promise<BehaviourCard> {
  const summary = await behaviourSummary(session);
  const o = resolveOptions(kind, inputs, summary, selection), min = summary.minCells, groups = summary.groups;
  const settings = {windowFrames: summary.windowFrames, smoothing: summary.smoothing};
  const need = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };
  let figure: Figure, stats: StatsTable | null = null, csv: BehaviourCard['csv'];
  switch (kind) {
    case 'cells': case 'minutes': {
      const q = await behaviourRoute(session, 'quality');
      figure = kind === 'cells' ? cellsPerSample(q, min, summary.sampleList, summary.drawList, o.condition || undefined)
        : minutesByCondition(q, summary.conditions, summary.sampleList, summary.drawList);
      // The rows the plot draws: the condition it shows (all of them when none is chosen), named as on the axis.
      const samples = new Map((summary.sampleList ?? []).map(s => [s.sampleId, s])), draws = new Map((summary.drawList ?? []).map(d => [d.drawId, d]));
      const where = (id: string) => { const s = samples.get(id), d = s && draws.get(s.drawId); return [s?.patient ?? null, d ? drawName(d) : null, s?.condition ?? null]; };
      csv = kind === 'cells' ? {columns: ['sampleId', 'patient', 'day', 'condition', 'cells', 'low'],
        rows: q.cellsPerSample.filter(r => !o.condition || samples.get(r.sampleId)?.condition === o.condition).map(r => [r.sampleId, ...where(r.sampleId), r.cells, r.low])}
        : {columns: ['sampleId', 'patient', 'day', 'condition', 'minutes'], rows: q.minutes.map(r => [r.sampleId, ...where(r.sampleId).slice(0, 2), r.condition, r.minutes])};
      break;
    }
    case 'mix-sample': case 'mix-group': case 'mix-visits': {
      need(kind === 'mix-group' || o.patient, 'This dataset has no patient to show.');
      need(kind !== 'mix-sample' || o.draw, o.patient + ' has no exported draw.');
      const answer = await behaviourRoute(session, 'mix', kind === 'mix-sample' ? {level: 'sample', drawId: o.draw!.drawId}
        : kind === 'mix-group' ? {level: 'group', condition: o.condition} : {level: 'visit', patient: o.patient, condition: o.condition});
      const undated = kind === 'mix-visits' ? drawsOf(summary, o.patient, o.condition).filter(d => d.day === null).length : 0;
      figure = kind === 'mix-sample' ? mixByCondition(answer.rows, min) : kind === 'mix-group' ? mixByGroup(answer.rows, min, o.condition)
        : mixAcrossVisits(answer.rows, summary.days, min, undated);
      // The group mix only counts Diagnosis pending (never a bar): its row carries its n and no shares.
      const values = (r: MixRow) => kind === 'mix-group' && (r.key === PENDING || r.label === PENDING) ? null : r.shares ?? r.counts;
      csv = {columns: mixColumns, rows: answer.rows.map(r => [r.key, r.label, ...BEHAVIOURS.map((_, i) => values(r)?.[i] ?? null), r.cells, r.low, r.n ?? null, r.status ?? null])};
      if (kind === 'mix-group') csv.columns = ['key', 'label', ...BEHAVIOURS.map(b => b + ' mean share'), 'cells', 'low', 'n', 'status'];
      break;
    }
    case 'group-dots': case 'trajectories': {
      const answer = await behaviourRoute(session, 'points', {behaviour: o.behaviour, condition: o.condition, level: kind === 'group-dots' ? 'group' : 'visit'});
      figure = kind === 'group-dots' ? groupDots(answer, groups, o.behaviour, o.condition, min) : visitTrajectories(answer, summary.days, o.behaviour, min);
      const lowIn = (key: string) => answer.points.some(p => p.low && (kind === 'group-dots' ? p.group === key : p.day !== null && 'D' + p.day === key));
      const pending = kind === 'group-dots' ? pendingOf(answer.points) : 0;
      stats = {unit: 'share', title: kind === 'group-dots' ? 'By group' : 'By day', keyLabel: kind === 'group-dots' ? 'Group' : 'Day',
        rows: marked(answer.summaries, lowIn), notes: [...(answer.points.some(p => p.low) ? [lowNote(min)] : []), ...(pending ? [pendingNote(pending)] : [])]};
      // The rows the plot draws: a group plot counts Diagnosis pending apart and never draws it; a visit plot draws everyone.
      csv = {columns: ['patient', 'group', 'drawId', 'day', 'share', 'cells', 'low'], rows: answer.points.filter(p => kind !== 'group-dots' || p.group !== PENDING)
        .map(p => [p.patient, p.group, p.drawId, p.day, p.value, p.cells, p.low])};
      break;
    }
    case 'response': case 'change': {
      need(o.condition && (kind === 'response' || o.day), kind === 'response' ? 'This dataset has no condition besides Control.' : 'This dataset has no day after D0.');
      const answer = await behaviourRoute(session, 'pairs', kind === 'response' ? {behaviour: o.behaviour, mode: 'condition', a: CONTROL, b: o.condition}
        : {behaviour: o.behaviour, mode: 'visit', a: 0, b: Number(o.day.slice(1)), condition: o.condition});
      figure = kind === 'response' ? conditionResponse(answer, groups, o.behaviour, CONTROL, o.condition, min) : changeFromD0(answer, o.behaviour, o.day, min);
      const pending = pendingOf(answer.pairs), shown = answer.pairs.filter(p => p.group !== PENDING);
      const lowIn = (key: string) => shown.some(p => p.group === key && (p.lowA || p.lowB));
      // The response compares groups: one row per group, never a pooled median across them (G7.4). The change from D0 is
      // level 3 (the same patients over visits): its median over the patients drawn is the figure's own subtitle.
      stats = {unit: 'change', title: kind === 'response' ? 'Change by group (' + CONTROL + ' to ' + o.condition + ')' : 'Change from D0 to ' + o.day,
        keyLabel: 'Group', rows: marked(answer.summaries, lowIn),
        ...(kind === 'change' && {overall: {key: 'All patients (Diagnosis pending left out)', ...answer.summary, low: shown.some(p => p.lowA || p.lowB)}}),
        notes: [...(shown.some(p => p.lowA || p.lowB) ? [lowNote(min)] : []), ...(pending ? [pendingNote(pending)] : [])]};
      // The rows the plot draws: Diagnosis pending is counted apart, never drawn.
      csv = {columns: ['patient', 'group', 'drawId', 'a', 'b', 'change', 'cellsA', 'cellsB', 'lowA', 'lowB'],
        rows: shown.map(p => [p.patient, p.group, p.drawId, p.a, p.b, p.change, p.cellsA, p.cellsB, p.lowA, p.lowB])};
      break;
    }
    case 'donors': {
      const answers = await Promise.all(BEHAVIOURS.map(b => behaviourRoute(session, 'points', {behaviour: b, condition: o.condition, level: 'group'})));
      const byBehaviour = Object.fromEntries(BEHAVIOURS.map((b, i) => [b, answers[i].summaries])) as Record<Behaviour, SummaryRow[]>;
      const reference = summary.referenceGroup ?? 'Healthy donor', points = answers[0].points;
      // The same draws whatever the behaviour (each patient's first draw with the condition): one pending count, one low set.
      const pending = pendingOf(points), lowGroups = [...new Set(points.filter(p => p.low && p.group !== PENDING).map(p => p.group))];
      figure = donorDifference(byBehaviour, groups, o.condition, reference, {pending, lowGroups, minCells: min});
      const usable = (r?: SummaryRow) => r && r.n >= 2 && r.median !== null ? r.median : null;
      const minus = (b: Behaviour, r: SummaryRow) => { const own = usable(r), ref = usable(byBehaviour[b].find(x => x.key === reference));
        return r.key === reference || own === null || ref === null ? null : own - ref; };
      stats = {unit: 'share', title: 'Group medians by behaviour (the heatmap shows each minus the ' + reference.toLowerCase() + ' median)', keyLabel: 'Behaviour · group',
        rows: BEHAVIOURS.flatMap(b => marked(byBehaviour[b].filter(r => r.key !== PENDING), key => lowGroups.includes(key)).map(r => ({...r, key: b + ' · ' + r.key}))),
        notes: [...(lowGroups.length ? [lowNote(min)] : []), ...(pending ? [pendingNote(pending)] : [])]};
      csv = {columns: ['behaviour', ...SUMMARY_COLUMNS, 'minusReferenceMedian'], rows: BEHAVIOURS.flatMap(b => byBehaviour[b].filter(r => r.key !== PENDING)
        .map(r => [b, r.key, r.n, r.median, r.min, r.max, r.note, minus(b, r)]))};
      break;
    }
    case 'switches-sample': case 'switches-visits': case 'switches-group': {
      if (kind === 'switches-group') {
        // The route leaves Diagnosis pending out; the group mix (the same first draws) gives its n, counted apart.
        const [answer, mix] = await Promise.all([behaviourRoute(session, 'transitions', {level: 'group', condition: o.condition}),
          behaviourRoute(session, 'mix', {level: 'group', condition: o.condition})]);
        const pending = mix.rows.filter(r => r.key === PENDING || r.label === PENDING).reduce((n, r) => n + (r.n ?? 0), 0);
        figure = switchesByGroup(answer, groups, settings, o.condition, pending);
        // Each cell's own n (the patients with that `from` row) and their shares, a singleton's one share included; a cell
        // with no patient has n 0 and no value, never 0 % (CANDASTRA-9). `patients`: the group's n.
        const values = (c: CellSummary | null) => c?.values?.length ? c.values.join(';') : null;
        csv = {columns: ['group', 'patients', 'missing', 'from', 'to', 'n', 'median', 'min', 'max', 'values'], rows: answer.groups.flatMap(g => g.cells.flatMap((row, i) =>
          row.map((c, j) => [g.key, g.n, g.missing, BEHAVIOURS[i], BEHAVIOURS[j], c ? c.n ?? c.values?.length ?? null : 0, c?.median ?? null, c?.min ?? null, c?.max ?? null, values(c)])))};
        break;
      }
      need(o.patient && (kind === 'switches-visits' || o.draw), o.patient ? o.patient + ' has no sample in ' + o.condition + '.' : 'This dataset has no patient to show.');
      const answer = await behaviourRoute(session, 'transitions', kind === 'switches-sample' ? {drawId: o.draw!.drawId, condition: o.condition} : {patient: o.patient, condition: o.condition});
      figure = kind === 'switches-sample' ? switchesInVideo(answer.items[0], settings, o.patient + ' · ' + drawName(o.draw!) + ' · ' + o.condition)
        : switchesByVisit(answer, summary.days, settings, (summary.drawList ?? []).filter(d => d.patient === o.patient && d.day !== null)
          .map(d => ({day: d.day!, status: d.status, reasons: lossCodes(d)})));
      csv = {columns: ['drawId', 'day', 'status', 'reason', 'from', 'to', 'count'], rows: answer.items.flatMap(t => t.counts
        ? t.counts.flatMap((row, i) => row.map((n, j) => [t.drawId, t.day, t.status, t.reason, BEHAVIOURS[i], BEHAVIOURS[j], n]))
        : [[t.drawId, t.day, t.status, t.reason, null, null, null]])};
      break;
    }
    case 'cell-map': case 'measures': {
      need(o.draw, o.patient ? o.patient + ' has no sample in ' + o.condition + '.' : 'This dataset has no patient to show.');
      if (kind === 'cell-map') {
        const answer = await behaviourRoute(session, 'cells', {drawId: o.draw!.drawId, condition: o.condition});
        figure = cellMap(answer);
        csv = {columns: ['seq', 'behaviour', 'x', 'y'], rows: answer.cells.map(c => [c.seq, c.behaviour, c.x, c.y])};
      } else {
        const answer = await behaviourRoute(session, 'measures', {drawId: o.draw!.drawId, condition: o.condition, measure: o.measure});
        figure = measuresByBehaviour(answer);
        stats = {unit: 'measure', title: answer.measure + ' by behaviour (cells of one sample)', keyLabel: 'Behaviour',
          rows: answer.byBehaviour.map(c => ({key: c.behaviour, n: c.n, median: c.median, min: c.min, max: c.max, note: null})),
          notes: ['n: cells of this sample, up to 400 cells kept per sample.', answer.unitsNote ?? 'Units not confirmed.',
            // Cells without a measurement are in the sample but not in n (CANDASTRA-10).
            ...answer.byBehaviour.flatMap(c => missingIn(c) ? [c.behaviour + ': ' + withoutValue(missingIn(c)) + ', not in n.'] : [])]};
        // One row per cell, a cell without a measurement with an empty value (never 0, never dropped).
        csv = {columns: ['behaviour', answer.measure], rows: answer.byBehaviour.flatMap(c => c.values.map(v => [c.behaviour, typeof v === 'number' && Number.isFinite(v) ? v : null]))};
      }
      break;
    }
  }
  const text = title(o, summary);
  figure = readableFonts(withBehaviourTitle(withLensNotes(figure, o.lensNotes), text));
  return {figure, title: text, options: o, stats, csv, minHeight: minCardHeight(figure)};
}
/** The sample a level-1 card draws, as the Data tab names it. */
export const drawLabel = (summary: BehaviourSummary, d: DrawInfo) => sampleName({sampleId: '', drawId: d.drawId, patient: d.patient, condition: ''}, summary.drawList).replace(/ · $/, '');
