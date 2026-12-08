// Level 3: the same patient over visits (behaviour-dataset.md section 11, "Level 3"). Numbered days only (D0, D2, D5),
// a missing visit shown as missing, undated draws counted apart and never on the day axis. Every median and range is
// the API's; this file only draws them.
import type { Figure } from '../editor/applyEditor';
import type { TrajectoryPoint, Visit } from '../api/followUp';
import { trajectories } from '../followUpCharts/trajectories';
import { pairedFigure, type Pair } from '../followUpCharts/pairedChange';
import { empty, withLensNotes } from '../followUpCharts/frame';
import { BEHAVIOUR_COLOURS, CHANGE_AXIS, GREY, INK, SHARE_AXIS, frame, lowKey, medianLine, percent, summaryNote } from './style';
import { BEHAVIOURS, type Behaviour, type BehaviourDay, type MixRow, type PairsAnswer, type PointsAnswer } from './types';

const byDay = (days: BehaviourDay[]) => [...days].sort((a,b) => a.day - b.day);
const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
const undatedNote = (n: number) => plural(n, 'undated draw') + (n === 1 ? ' is' : ' are') + ' not on the day axis';

/** The mix of one patient across visits: B1..B5 stacked to 100 % by numbered day. A row is matched to a day by its key
 *  or label; days with a draw next to each other are joined, a day without a draw breaks the area and is marked
 *  "missing" (never drawn as 0); a low draw is marked "low"; rows without a numbered day are counted apart. */
export function mixAcrossVisits(rows: MixRow[], days: BehaviourDay[], minCells: number): Figure {
  const visits = byDay(days);
  const rowOf = (d: BehaviourDay) => rows.find(r => r.key === d.label || r.label === d.label);
  const undated = rows.filter(r => !visits.some(d => d.label === r.key || d.label === r.label)).length;
  // Runs of neighbouring visits that have a draw with cells.
  const runs: BehaviourDay[][] = [];
  visits.forEach((d,i) => {
    const row = rowOf(d);
    if (!row || row.cells < 1) return;
    const previous = i && runs.at(-1)?.at(-1) === visits[i - 1] ? runs.at(-1)! : undefined;
    if (previous) previous.push(d); else runs.push([d]);
  });
  const data: Figure['data'] = [];
  // A run of one visit has no area to draw: it is a stacked bar at its day.
  runs.forEach((run,r) => BEHAVIOURS.forEach((b,i) => {
    const values = run.map(d => rowOf(d)!), colour = BEHAVIOUR_COLOURS[b];
    const shared = {name:b, legendgroup:b, showlegend:!r, x:run.map(d => d.day), y:values.map(v => percent(v.counts[i] / v.cells)),
      text:run.map(d => d.label), customdata:values.map(v => v.counts[i]), hovertemplate:'%{text}<br>' + b + ' %{y:.1f} % · %{customdata} cells<extra></extra>'};
    data.push(run.length > 1 ? {type:'scatter', mode:'lines+markers', stackgroup:'run' + r, ...shared,
      line:{color:colour,width:1}, marker:{size:4,color:colour}, fillcolor:colour}
      : {type:'bar', ...shared, textposition:'none', width:.6, marker:{color:colour, line:{color:INK,width:.5}}});
  }));
  const marks = visits.flatMap((d): Figure['data'] => {
    const row = rowOf(d);
    return !row || row.cells < 1 ? [{text:row ? 'no cells' : 'missing', showarrow:false, xref:'x', yref:'y', x:d.day, y:50, textangle:-90, font:{size:10,color:GREY}}]
      : row.low ? [{text:'low', showarrow:false, xref:'x', yref:'y', x:d.day, y:100, yanchor:'bottom', font:{size:9,color:GREY}}] : [];
  });
  const figure: Figure = {data, layout:{barmode:'stack', margin:{l:56,r:18,t:46,b:58}, annotations:[...marks,
    ...(!runs.length ? [empty('No dated draws for this patient')] : [])],
    legend:{font:{size:10}, title:{text:'Behaviour',font:{size:10}}, traceorder:'normal'},
    xaxis:{title:'Visit (day)', tickmode:'array', tickvals:visits.map(d => d.day), ticktext:visits.map(d => d.label),
      range:visits.length ? [visits[0].day - .5, visits.at(-1)!.day + .5] : undefined, zeroline:false},
    yaxis:{title:SHARE_AXIS, range:[0,100]}}};
  return frame(figure, 'Share of cells by visit, B1..B5 stacked to 100 %',
    [...(marks.some(m => m.text === 'low') ? ['low: fewer than ' + minCells + ' cells'] : []), ...(undated ? [undatedNote(undated)] : [])]);
}

/** One behaviour's share for each patient over the numbered days, through the lipid follow-up trajectories drawing with
 *  the share axis: a thick median line with its range per day where n >= 2 (the API's day summaries, keyed by the day
 *  label), low samples hollow, undated draws counted apart. A patient with two draws on one day keeps the first by
 *  draw order. */
export function visitTrajectories(answer: PointsAnswer, days: BehaviourDay[], behaviour: Behaviour, minCells: number,
  colours: Record<string,string> = {}): Figure {
  const visits = byDay(days), label = new Map(visits.map(d => [d.day, d.label]));
  const kept = new Map<string,PointsAnswer['points'][number]>();
  for (const p of [...answer.points].sort((a,b) => a.drawOrder - b.drawOrder)) {
    if (p.day === null || !label.has(p.day)) continue;
    const id = p.patient + '\u0000' + p.day;
    if (!kept.has(id)) kept.set(id, p);
  }
  const shown = [...kept.values()], undated = answer.points.filter(p => p.day === null).length;
  const points: TrajectoryPoint[] = shown.map(p => ({patient:p.patient, timepoint:label.get(p.day!)!, day:p.day, value:percent(p.value), change:null}));
  const low = new Set(shown.filter(p => p.low).map(p => p.patient + '\u0000' + label.get(p.day!)));
  const timepoints: Visit[] = visits.map(d => ({label:d.label, day:d.day, patients:shown.filter(p => p.day === d.day).length}));
  const figure = trajectories({timepoints}, points, [], 'value', colours, GREY,
    {axis:{value:SHARE_AXIS, change:CHANGE_AXIS}, symbol:(patient,timepoint) => low.has(patient + '\u0000' + timepoint) ? 'circle-open' : 'circle'});
  const summaries = visits.map(d => answer.summaries.find(s => s.key === d.label));
  const drawn = summaries.map(s => s && s.n >= 2 && s.median !== null && s.min !== null && s.max !== null ? s : undefined);
  if (drawn.some(Boolean)) figure.data.unshift({type:'scatter', mode:'lines+markers', name:'Median and range', legendgroup:'summary',
    x:visits.map(d => d.day), y:drawn.map(s => s ? percent(s.median!) : null), text:visits.map(d => d.label),
    customdata:drawn.map(s => s ? [s.n, percent(s.min!), percent(s.max!)] : null),
    line:{color:INK,width:4}, marker:{size:8,color:INK,symbol:'line-ew-open'}, connectgaps:false,
    error_y:{type:'data', symmetric:false, array:drawn.map(s => s ? percent(s.max! - s.median!) : null),
      arrayminus:drawn.map(s => s ? percent(s.median! - s.min!) : null), color:INK, thickness:1.5, width:6},
    hovertemplate:'%{text} · n = %{customdata[0]}<br>Median %{y:.1f} % · range %{customdata[1]:.1f} to %{customdata[2]:.1f} %<extra></extra>'});
  figure.layout.annotations = !points.length ? [empty('No dated draws for this behaviour')] : [];
  const dayNotes = visits.flatMap((d,i) => {
    const s = summaries[i], note = s && summaryNote(s);
    return s && s.n > 0 && (note || s.n < 2) ? [d.label + ': ' + (s.n < 2 ? 'one patient, no median or range' : '') + (s.n < 2 && note ? ' · ' : '') + (note ?? '')] : [];
  });
  return frame(figure, behaviour + ' share by visit · median and range where n ≥ 2',
    [...(low.size ? [lowKey(minCells)] : []), ...dayNotes, ...(undated ? [undatedNote(undated)] : [])]);
}

/** A pair of shares as the paired drawing takes it: percent values and a change in percentage points, ordered by change
 *  then patient like the lipid paired card. */
export function sharePairs(pairs: PairsAnswer['pairs'], name: (p: PairsAnswer['pairs'][number]) => string = p => p.patient): Pair[] {
  return pairs.map(p => ({patient:name(p), reference:percent(p.a), value:percent(p.b), change:percent(p.change)}))
    .sort((a,b) => a.change - b.change || a.patient.localeCompare(b.patient));
}
/** Change from D0 to a later numbered day, through the lipid paired drawing: the subtitle gives the API's median change
 *  and range, never a test. A patient without a D0 value has no pair (never imputed; section 11). */
export function changeFromD0(answer: PairsAnswer, behaviour: Behaviour, day: string, reference = 'D0'): Figure {
  const figure = pairedFigure(sharePairs(answer.pairs), behaviour + ' · ' + medianLine(answer.summary, 'change'), reference, day, INK,
    SHARE_AXIS, 'No patient has ' + behaviour + ' at both ' + reference + ' and ' + day);
  const note = summaryNote(answer.summary);
  return withLensNotes(figure, note ? [note] : []);
}
