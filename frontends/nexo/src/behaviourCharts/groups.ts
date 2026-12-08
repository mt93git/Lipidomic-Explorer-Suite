// Level 2: groups of patients (behaviour-dataset.md section 11, "Level 2"). Each patient counts once (the API's first
// draw with the condition); every median and range is the API's, per group; Diagnosis pending never enters a group plot
// and is counted apart with its number of patients (CONTEXT.md decision 6).
import type { Figure } from '../editor/applyEditor';
import { changeHeatmap } from '../followUpCharts/heatmap';
import { BEHAVIOUR_COLOURS, PENDING, RANGE_KEY, SHARE_FORMAT, SHARE_AXIS, TOO_SMALL, byNote, decimal, dotStrip, frame, groupTick, lowKey,
  medianLine, mixBars, NARROW_NOTES, notesUnder, pendingNote, percent, summaryNote } from './style';
import { pairsFigure } from './visits';
import { BEHAVIOURS, type Behaviour, type MixRow, type PairsAnswer, type PointsAnswer, type SummaryRow } from './types';

const isPending = (group: string) => group === PENDING;
/** The groups in the summary's order, then any other group the answer names, never Diagnosis pending. */
const orderOf = (groups: string[], seen: string[]) => [...new Set([...groups, ...seen])].filter(g => !isPending(g));
/** Patients with diagnosis pending: the API's count when it gives one, else the distinct patients seen. */
const pendingCount = (summary: {n: number} | undefined, patients: string[]) => summary ? summary.n : new Set(patients).size;

/** The mix of each group: B1..B5 stacked to 100 %, one bar per group with its number of subjects. A bar is the API's
 *  `shares`: the mean over the group's patients of each patient's share in the first draw with the condition, so each
 *  patient counts once (CONTEXT.md, interface correction after P4; never pooled counts). */
export function mixByGroup(rows: MixRow[], minCells: number, condition: string): Figure {
  const shown = rows.filter(r => !isPending(r.key) && !isPending(r.label)), pending = rows.filter(r => isPending(r.key) || isPending(r.label));
  const figure = mixBars(shown.map(r => ({...r, label:groupTick(r.label, r.n ?? '—')})), 'No group has ' + condition);
  const small = byNote(shown.map(r => [r.label, r.n !== undefined && r.n > 0 && r.n < 3 ? TOO_SMALL : null]));
  const pendingN = pending.some(r => r.n === undefined) ? null : pending.reduce((sum, r) => sum + r.n!, 0);
  return frame(figure, 'Mean of the patients\' shares by group: each patient counts once (first draw with ' + condition + ')',
    [...(shown.some(r => r.low && (r.cells ?? 0) >= 1) ? ['Hatched: the group includes a low sample (< ' + minCells + ' cells)'] : []),
      ...small, ...(pending.length ? [pendingNote(pendingN)] : [])]);
}

/** One dot per patient by group for one behaviour, with the API's median bar and range line where the group has them. */
export function groupDots(answer: PointsAnswer, groups: string[], behaviour: Behaviour, condition: string, minCells: number): Figure {
  const order = orderOf(groups, answer.points.map(p => p.group));
  const summaries = new Map(answer.summaries.map(s => [s.key, s]));
  const pending = pendingCount(summaries.get(PENDING), answer.points.filter(p => isPending(p.group)).map(p => p.patient));
  const strips = order.map(group => {
    const points = answer.points.filter(p => p.group === group), s = summaries.get(group);
    const n = s?.n ?? points.length;
    return {label:groupTick(group, n), colour:BEHAVIOUR_COLOURS[behaviour],
      points:points.map(p => ({y:percent(p.value), low:p.low, text:p.patient + ' · ' + p.cells + ' cells' + (p.low ? ' (low)' : '')})),
      summary:s && s.n >= 2 && s.median !== null && s.min !== null && s.max !== null ? {median:percent(s.median), min:percent(s.min), max:percent(s.max), n:s.n} : null};
  });
  const groupNotes = byNote(order.map(group => { const s = summaries.get(group); return [group, s ? summaryNote(s) : null]; }));
  return frame(dotStrip(strips, behaviour + ' · ' + SHARE_AXIS, SHARE_FORMAT, 'No patient has ' + condition),
    behaviour + ' share in ' + condition + ', one dot per patient · median and range where n ≥ 2',
    [...(answer.points.some(p => p.low && !isPending(p.group)) ? [lowKey(minCells)] : []), ...(strips.some(s => s.summary) ? [RANGE_KEY] : []),
      ...groupNotes, ...(pending ? [pendingNote(pending)] : [])]);
}

/** The response to a condition: each patient's share in the reference condition and in the condition, from one draw,
 *  through the lipid paired drawing, patients by group. Each group's median change, range and note are the API's
 *  (`summaries`), one line per group; never a pooled value across groups, never a test. */
export function conditionResponse(answer: PairsAnswer, groups: string[], behaviour: Behaviour, reference: string, condition: string,
  minCells: number): Figure {
  const shown = answer.pairs.filter(p => !isPending(p.group));
  const summaries = new Map(answer.summaries.map(s => [s.key, s]));
  const pending = pendingCount(summaries.get(PENDING), answer.pairs.filter(p => isPending(p.group)).map(p => p.patient));
  const order = orderOf(groups, [...shown.map(p => p.group), ...answer.summaries.map(s => s.key)]);
  const figure = pairsFigure(shown, p => p.patient + ' · ' + p.group, reference, condition,
    behaviour + ' · change by group, one draw per patient',
    'No patient has ' + reference + ' and ' + condition + ' in one draw', p => order.indexOf(p.group));
  const lines = order.flatMap(group => {
    const s = summaries.get(group); if (!s) return [];
    const note = summaryNote(s);
    return [group + ': ' + medianLine(s, 'change').replace(/^Median/, 'median'), ...(note ? [group + ': ' + note] : [])];
  });
  return notesUnder(figure, [...(shown.some(p => p.lowA || p.lowB) ? [lowKey(minCells)] : []), ...lines,
    ...(pending ? [pendingNote(pending)] : [])], NARROW_NOTES);
}

/** Group median minus the reference group's median (the summary's `referenceGroup`, "Healthy donor"), in percentage
 *  points, for each behaviour, through the follow-up heatmap drawing. A cell is blank when either median is missing
 *  (fewer than 2 patients); every cell writes the n of both sides; each side's note is shown, the compared groups' too
 *  when the donors have no median. `summaries` are the API's group summaries for each behaviour (points, level group).
 *  `extra.pending`: the Diagnosis pending patients of the points (the summaries leave them out), counted apart;
 *  `extra.lowGroups`: the groups (donors included) whose median includes a low sample, named under the plot. */
export function donorDifference(summaries: Partial<Record<Behaviour, SummaryRow[]>>, groups: string[], condition: string,
  donor = 'Healthy donor', extra: {pending?: number; lowGroups?: string[]; minCells?: number} = {}): Figure {
  const find = (b: Behaviour, key: string) => summaries[b]?.find(s => s.key === key);
  const order = orderOf(groups, Object.values(summaries).flatMap(rows => rows?.map(s => s.key) ?? [])).filter(g => g !== donor);
  const usable = (s?: SummaryRow) => s && s.n >= 2 && s.median !== null ? s : undefined;
  const donors = BEHAVIOURS.map(b => find(b, donor));
  const haveDonors = donors.some(s => usable(s));
  const rows = haveDonors ? order : [];
  const cells = rows.map(group => BEHAVIOURS.map((b,i) => ({group:find(b, group), donor:donors[i]})));
  const z = cells.map(row => row.map(c => usable(c.group) && usable(c.donor) ? percent(c.group!.median! - c.donor!.median!) : null));
  const nOf = (s?: SummaryRow) => s ? String(s.n) : '0';
  const text = (s?: SummaryRow) => usable(s) ? decimal(percent(s!.median!)) + ' % (n = ' + s!.n + ')' : 'none (n = ' + nOf(s) + ')';
  const figure = changeHeatmap({x:[...BEHAVIOURS], y:rows, z, colorbar:'Percentage<br>points',
    customdata:cells.map(row => row.map(c => [text(c.group), text(c.donor)])),
    hovertemplate:'%{y} · %{x}<br>%{z:+.1f} percentage points<br>Group median %{customdata[0]}<br>' + donor + ' median %{customdata[1]}<extra></extra>',
    note:'Group median − ' + donor.toLowerCase() + ' median',
    none:haveDonors ? 'No group to compare' : 'No ' + donor.toLowerCase() + ' median to compare with'});
  // Every cell carries both n, so a static slide shows them too.
  Object.assign(figure.data[0], {text:cells.map((row,r) => row.map((c,i) => (z[r][i] === null ? '' : decimal(z[r][i]!, true) + '<br>') +
    'n ' + nOf(c.group) + ' vs ' + nOf(c.donor))), texttemplate:'%{text}', textfont:{size:8}});
  // Each side's note: the API's, else the Atlas sentence below 3 patients; per behaviour when they differ.
  const sideNotes = (key: string): [string, string | null][] => {
    const notes = BEHAVIOURS.map(b => { const s = find(b, key); return s ? summaryNote(s) : null; });
    const distinct = [...new Set(notes.filter((n): n is string => !!n))];
    return distinct.map(note => [key + (notes.every(n => n === note) ? '' : ' (' + BEHAVIOURS.filter((_,i) => notes[i] === note).join(', ') + ')'), note]);
  };
  const pending = extra.pending ?? Math.max(0, ...BEHAVIOURS.map(b => find(b, PENDING)?.n ?? 0));
  const lows = [...new Set(extra.lowGroups ?? [])].filter(g => g !== PENDING);
  return notesUnder(figure, ['In ' + condition + ', in percentage points',
    ...(z.some(row => row.some(v => v === null)) ? ['Blank: fewer than 2 patients on a side'] : []),
    ...(lows.length ? ['With a low sample (< ' + (extra.minCells ?? 30) + ' cells), kept in the median: ' + lows.join(', ')] : []),
    ...byNote([...(donors.some(Boolean) ? sideNotes(donor) : []), ...order.flatMap(sideNotes)]), ...(pending ? [pendingNote(pending)] : [])], NARROW_NOTES);
}
