// Level 2: groups of patients (behaviour-dataset.md section 11, "Level 2"). Each patient counts once (the API's first
// draw with the condition); every median and range is the API's; Diagnosis pending never enters a group plot and is
// counted apart (CONTEXT.md decision 6).
import type { Figure } from '../editor/applyEditor';
import { pairedFigure } from '../followUpCharts/pairedChange';
import { changeHeatmap } from '../followUpCharts/heatmap';
import { withLensNotes } from '../followUpCharts/frame';
import { BEHAVIOUR_COLOURS, INK, PENDING, SHARE_AXIS, decimal, dotStrip, frame, hatchKey, lowKey, medianLine, mixBars, percent, summaryNote } from './style';
import { sharePairs } from './visits';
import { BEHAVIOURS, type Behaviour, type MixRow, type PairsAnswer, type PointsAnswer, type SummaryRow } from './types';

const pendingNote = (n: number) => n + (n === 1 ? ' patient' : ' patients') + ' with diagnosis pending not shown';
const isPending = (group: string) => group === PENDING;
/** The groups in the summary's order, then any other group the answer names, never Diagnosis pending. */
const orderOf = (groups: string[], seen: string[]) => [...new Set([...groups, ...seen])].filter(g => !isPending(g));

/** The mix of each group: B1..B5 stacked to 100 %, one bar per group with its number of subjects. */
export function mixByGroup(rows: MixRow[], minCells: number, condition: string): Figure {
  const shown = rows.filter(r => !isPending(r.key) && !isPending(r.label)), pending = rows.length - shown.length;
  const figure = mixBars(shown.map(r => ({...r, label:r.label + '<br>n = ' + (r.n ?? '—')})), minCells, 'No group has ' + condition);
  return frame(figure, 'Share of cells by group, one draw per patient (first with ' + condition + ')',
    [...(shown.some(r => r.low) ? [hatchKey(minCells)] : []), ...(pending ? ['Diagnosis pending is not a group and is not shown'] : [])]);
}

/** One dot per patient by group for one behaviour, with the API's median bar and range line where the group has them. */
export function groupDots(answer: PointsAnswer, groups: string[], behaviour: Behaviour, condition: string, minCells: number): Figure {
  const order = orderOf(groups, answer.points.map(p => p.group));
  const pending = new Set(answer.points.filter(p => isPending(p.group)).map(p => p.patient)).size;
  const summaries = new Map(answer.summaries.map(s => [s.key, s]));
  const strips = order.map(group => {
    const points = answer.points.filter(p => p.group === group), s = summaries.get(group);
    const n = s?.n ?? points.length;
    return {label:group + '<br>n = ' + n, colour:BEHAVIOUR_COLOURS[behaviour],
      points:points.map(p => ({y:percent(p.value), hollow:p.low, text:p.patient + ' · ' + p.cells + ' cells' + (p.low ? ' (low)' : '')})),
      summary:s && s.n >= 2 && s.median !== null && s.min !== null && s.max !== null ? {median:percent(s.median), min:percent(s.min), max:percent(s.max)} : null};
  });
  const groupNotes = order.flatMap(group => { const s = summaries.get(group), note = s && summaryNote(s); return note ? [group + ': ' + note] : []; });
  return frame(dotStrip(strips, behaviour + ' · ' + SHARE_AXIS, ' %', 'No patient has ' + condition),
    behaviour + ' share in ' + condition + ', one dot per patient · median and range where n ≥ 2',
    [...(answer.points.some(p => p.low && !isPending(p.group)) ? [lowKey(minCells)] : []), ...groupNotes, ...(pending ? [pendingNote(pending)] : [])]);
}

/** The response to a condition: each patient's share in the reference condition and in the condition, from one draw,
 *  through the lipid paired drawing, patients by group. The subtitle gives the API's median change and range over every
 *  pair, never a test. */
export function conditionResponse(answer: PairsAnswer, groups: string[], behaviour: Behaviour, reference: string, condition: string): Figure {
  const shown = answer.pairs.filter(p => !isPending(p.group)), pending = answer.pairs.length - shown.length;
  const order = orderOf(groups, shown.map(p => p.group));
  const pairs = order.flatMap(group => sharePairs(shown.filter(p => p.group === group), p => p.patient + ' · ' + group));
  const figure = pairedFigure(pairs, behaviour + ' · ' + medianLine(answer.summary, 'change'), reference, condition, INK,
    SHARE_AXIS, 'No patient has ' + reference + ' and ' + condition + ' in one draw');
  figure.layout.yaxis.automargin = true;
  const note = summaryNote(answer.summary);
  return withLensNotes(figure, [...(note ? [note] : []), ...(pending ? [pendingNote(pending)] : [])]);
}

/** Group median minus the healthy donors' median, in percentage points, for each behaviour, through the follow-up
 *  heatmap drawing. A cell is blank when either median is missing (fewer than 2 patients). `summaries` are the API's
 *  group summaries for each behaviour (points, level group). */
export function donorDifference(summaries: Partial<Record<Behaviour, SummaryRow[]>>, groups: string[], condition: string,
  donor = 'Healthy donor'): Figure {
  const order = orderOf(groups, Object.values(summaries).flatMap(rows => rows?.map(s => s.key) ?? [])).filter(g => g !== donor);
  const usable = (s?: SummaryRow) => s && s.n >= 2 && s.median !== null ? s : undefined;
  const donors = BEHAVIOURS.map(b => usable(summaries[b]?.find(s => s.key === donor)));
  const cells = order.map(group => BEHAVIOURS.map((b,i) => ({group:usable(summaries[b]?.find(s => s.key === group)), donor:donors[i]})));
  const haveDonors = donors.some(Boolean);
  const z = cells.map(row => row.map(c => c.group && c.donor ? percent(c.group.median! - c.donor.median!) : null));
  const text = (s?: SummaryRow) => s ? decimal(percent(s.median!)) + ' % (n = ' + s.n + ')' : '—';
  return withLensNotes(changeHeatmap({x:[...BEHAVIOURS], y:haveDonors ? order : [], z, colorbar:'Group − donors<br>(points)',
    customdata:cells.map(row => row.map(c => [text(c.group), text(c.donor)])),
    hovertemplate:'%{y} · %{x}<br>%{z:+.1f} points<br>Group median %{customdata[0]}<br>' + donor + ' median %{customdata[1]}<extra></extra>',
    note:'Group median − ' + donor.toLowerCase() + ' median in ' + condition + ' (points)',
    none:haveDonors ? 'No group to compare' : 'No ' + donor.toLowerCase() + ' median to compare with'}), ['Blank: fewer than 2 patients on a side']);
}
