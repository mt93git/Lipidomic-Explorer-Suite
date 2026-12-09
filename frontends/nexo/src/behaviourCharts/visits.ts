// Level 3: the same patient over visits (behaviour-dataset.md section 11, "Level 3"). Numbered days only (D0, D2, D5),
// a missing visit shown as missing, a day whose draw was not exported shown as "no behaviour" with its reason, undated
// draws counted apart and never on the day axis. Every median and range is the API's; this file only draws them.
import type { Figure } from '../editor/applyEditor';
import type { TrajectoryPoint, Visit } from '../api/followUp';
import { trajectories } from '../followUpCharts/trajectories';
import { pairedFigure } from '../followUpCharts/pairedChange';
import { empty } from '../followUpCharts/frame';
import { BEHAVIOUR_COLOURS, CHANGE_AXIS, GREY, INK, LOW_LINE, PENDING, SHARE_AXIS, TRACK_LEGEND, byNote, decimal, frame, hoverOn, lowKey,
  markWith, medianLine, notesUnder, pendingNote, percent, plural, summaryNote, wrap } from './style';
import { visitStatusText } from './drawReasons';
import { BEHAVIOURS, type Behaviour, type BehaviourDay, type BehaviourPair, type MixRow, type PairsAnswer, type PointsAnswer } from './types';

/** The day axis: the summary's numbered days, plus any numbered day an answer carries that the list lacks (never
 *  dropped, never put at the end out of order), sorted by day. */
export function dayAxis(days: BehaviourDay[], extra: number[] = []): BehaviourDay[] {
  const all = new Map(days.map(d => [d.day, d]));
  for (const day of extra) if (!all.has(day)) all.set(day, {label:'D' + day, day});
  return [...all.values()].sort((a,b) => a.day - b.day);
}
const undatedNote = (n: number) => plural(n, 'undated draw') + (n === 1 ? ' is' : ' are') + ' not on the day axis';
const dayOfRow = (r: Pick<MixRow,'key'|'label'>) => {
  const m = /^D(\d+)$/.exec(r.key) ?? /^D(\d+)$/.exec(r.label);
  return m ? Number(m[1]) : null;
};
const isExported = (r: MixRow | undefined): r is MixRow & {counts: number[]; cells: number} =>
  !!r && (r.status ?? 'exported') === 'exported' && Array.isArray(r.counts) && (r.cells ?? 0) >= 1;
export const LOW_VISIT_KEY = (minCells: number) => 'Dotted line, "low" under the day: low sample (< ' + minCells + ' cells)';

/** The mix of one patient across visits: B1..B5 stacked to 100 % by numbered day. A row is matched to a day by its key
 *  or label; days with exported behaviour next to each other are joined, any other day breaks the area: "missing" for a
 *  visit the patient does not have, "no behaviour" with the reason for a draw withheld or with nothing exported (never
 *  drawn as 0). A low draw is marked under its day and by a dotted line; rows without a numbered day are counted apart,
 *  and so are the patient's undated draws the route leaves out (`undatedDraws`, from the summary's draw list). */
export function mixAcrossVisits(rows: MixRow[], days: BehaviourDay[], minCells: number, undatedDraws = 0): Figure {
  const visits = dayAxis(days, rows.map(dayOfRow).filter((d): d is number => d !== null));
  const rowOf = (d: BehaviourDay) => rows.find(r => r.key === d.label || r.label === d.label);
  const undated = Math.max(undatedDraws, rows.filter(r => !visits.some(d => d.label === r.key || d.label === r.label)).length);
  // Runs of neighbouring visits that have exported behaviour.
  const runs: BehaviourDay[][] = [];
  visits.forEach((d,i) => {
    if (!isExported(rowOf(d))) return;
    const previous = i && runs.at(-1)?.at(-1) === visits[i - 1] ? runs.at(-1)! : undefined;
    if (previous) previous.push(d); else runs.push([d]);
  });
  const span = visits.length ? visits.at(-1)!.day - visits[0].day : 0, width = Math.max(.6, span * .06);
  // Room either side for the day's cell count under its tick, clear of the y axis.
  const pad = Math.max(width, span * .12 + .3);
  const data: Figure['data'] = [];
  // A run of one visit has no area to draw: it is a stacked bar at its day.
  runs.forEach((run,r) => BEHAVIOURS.forEach((b,i) => {
    const values = run.map(d => rowOf(d) as MixRow & {counts: number[]; cells: number}), colour = BEHAVIOUR_COLOURS[b];
    const shared = {name:b, legendgroup:b, showlegend:!r, x:run.map(d => d.day), y:values.map(v => percent(v.counts[i] / v.cells)),
      text:run.map(d => d.label), customdata:values.map(v => v.counts[i]), hoverlabel:hoverOn(colour),
      hovertemplate:'%{text}<br>' + b + ' %{y:.1f} % · %{customdata} cells<extra></extra>'};
    data.push(run.length > 1 ? {type:'scatter', mode:'lines+markers', stackgroup:'run' + r, ...shared,
      line:{color:INK,width:.5}, marker:{size:4,color:colour,line:{color:INK,width:.5}}, fillcolor:colour}
      : {type:'bar', ...shared, textposition:'none', width, marker:{color:colour, line:{color:INK,width:.5},
        pattern:{shape:values.map(v => v.low ? '/' : ''), fillmode:'overlay', fgcolor:INK, size:6, solidity:.25}}});
  }));
  const status = visits.map(d => { const row = rowOf(d); return isExported(row) ? null : visitStatusText(row); });
  const marks = visits.flatMap((d,i) => status[i] ? [{text:status[i]!.mark, showarrow:false, xref:'x', yref:'y', x:d.day, y:50,
    textangle:-90, font:{size:10,color:GREY}}] : []);
  const lows = visits.filter(d => { const row = rowOf(d); return isExported(row) && row.low; });
  const shapes = lows.map(d => ({type:'line', layer:'above', xref:'x', yref:'y', x0:d.day, x1:d.day, y0:0, y1:100,
    line:{color:INK, width:1.2, dash:'dot'}}));
  const ticks = visits.map(d => { const row = rowOf(d);
    return isExported(row) ? d.label + '<br>' + plural(row.cells, 'cell') + (row.low ? '<br>low' : '') : d.label; });
  const figure: Figure = {data, layout:{barmode:'stack', margin:{l:56,r:18,t:46,b:72}, shapes,
    annotations:[...marks, ...(!runs.length ? [empty('No dated draws with behaviour for this patient')] : [])],
    legend:{font:{size:10}, title:{text:TRACK_LEGEND,font:{size:10}}, traceorder:'normal'},
    xaxis:{title:'Visit (day)', tickmode:'array', tickvals:visits.map(d => d.day), ticktext:ticks,
      range:visits.length ? [visits[0].day - pad, visits.at(-1)!.day + pad] : undefined, zeroline:false, automargin:true},
    yaxis:{title:SHARE_AXIS, range:[0,100]}}};
  const reasons = byNote(visits.map((d,i) => [d.label, status[i]?.why ?? null]));
  return frame(figure, 'Share of cells by visit, B1..B5 stacked to 100 %',
    [...(lows.length ? [LOW_VISIT_KEY(minCells)] : []), ...reasons, ...(undated ? [undatedNote(undated)] : [])]);
}

/** What the summary marks of the trajectories are: never error bars, never an interval. */
export const TRAJECTORY_KEY = 'Thick line: median · thin vertical line: range (min to max)';
/** One behaviour's share for each patient over the numbered days, through the lipid follow-up trajectories drawing with
 *  the share axis: a line per patient that breaks at a day without a value, low samples crossed, and over them the API's
 *  day medians (thick line) and ranges (plain line from min to max, no caps) where n >= 2. Undated draws are counted
 *  apart. A patient with two draws on one day keeps the first by draw order. */
export function visitTrajectories(answer: PointsAnswer, days: BehaviourDay[], behaviour: Behaviour, minCells: number,
  colours: Record<string,string> = {}): Figure {
  const visits = dayAxis(days, answer.points.flatMap(p => p.day === null ? [] : [p.day])), label = new Map(visits.map(d => [d.day, d.label]));
  const kept = new Map<string,PointsAnswer['points'][number]>();
  for (const p of [...answer.points].sort((a,b) => a.drawOrder - b.drawOrder)) {
    if (p.day === null) continue;
    const id = p.patient + '\u0000' + label.get(p.day);
    if (!kept.has(id)) kept.set(id, p);
  }
  const shown = [...kept.values()], undated = answer.points.filter(p => p.day === null).length;
  const points: TrajectoryPoint[] = shown.map(p => ({patient:p.patient, timepoint:label.get(p.day!)!, day:p.day, value:percent(p.value), change:null}));
  const timepoints: Visit[] = visits.map(d => ({label:d.label, day:d.day, patients:shown.filter(p => p.day === d.day).length}));
  const isLow = (patient: string, timepoint: string) => !!kept.get(patient + '\u0000' + timepoint)?.low;
  const figure = trajectories({timepoints}, points, [], 'value', colours, GREY,
    {axis:{value:SHARE_AXIS, change:CHANGE_AXIS}, gaps:true,
      marker:(patient, tps) => ({symbol:tps.map(t => isLow(patient,t) ? 'circle-x' : 'circle'),
        line:{color:INK, width:tps.map(t => isLow(patient,t) ? LOW_LINE : 0)}})});
  for (const t of figure.data) if (t.meta?.patient) {
    t.customdata = (t.text as string[]).map(tp => { const p = kept.get(t.meta.patient + '\u0000' + tp); return p ? [p.cells, p.low ? ' (low)' : ''] : null; });
    t.hovertemplate = '%{meta.patient} · %{text}<br>' + behaviour + ' %{y:.1f} % · %{customdata[0]} cells%{customdata[1]}<extra></extra>';
  }
  const summaries = visits.map(d => answer.summaries.find(s => s.key === d.label));
  const drawn = summaries.map(s => s && s.n >= 2 && s.median !== null && s.min !== null && s.max !== null ? s : undefined);
  if (drawn.some(Boolean)) {
    const at = visits.flatMap((d,i) => drawn[i] ? [{d, s:drawn[i]!}] : []);
    const range = {x:at.flatMap(({d}) => [d.day, d.day, null]), y:at.flatMap(({s}) => [percent(s.min!), percent(s.max!), null])};
    figure.data.push({type:'scatter', mode:'lines', ...range, line:{color:'#ffffff',width:5}, hoverinfo:'skip', showlegend:false, legendgroup:'range'});
    figure.data.push({type:'scatter', mode:'lines', name:'Range (min to max)', legendgroup:'range', legendrank:2, ...range,
      line:{color:INK,width:1.8}, hoverinfo:'skip'});
    figure.data.push({type:'scatter', mode:'lines+markers', name:'Median', legendgroup:'median', legendrank:1,
      x:visits.map(d => d.day), y:drawn.map(s => s ? percent(s.median!) : null), text:visits.map(d => d.label),
      customdata:drawn.map(s => s ? [s.n, percent(s.min!), percent(s.max!)] : null),
      line:{color:INK,width:4}, marker:{size:14,color:INK,symbol:'line-ew',line:{color:INK,width:4}}, connectgaps:false,
      hovertemplate:'%{text} · n = %{customdata[0]}<br>Median %{y:.1f} % · range (min to max) %{customdata[1]:.1f} to %{customdata[2]:.1f} %<extra></extra>'});
  }
  figure.layout.margin = {...figure.layout.margin, t:46};
  figure.layout.xaxis.ticktext = visits.map((d,i) => d.label + '<br>n = ' + timepoints[i].patients);
  figure.layout.annotations = !points.length ? [empty('No dated draws for this behaviour')] : [];
  const dayNotes = byNote(visits.map((d,i) => {
    const s = summaries[i]; if (!s) return [d.label, null];
    const note = summaryNote(s), parts = [...(s.n === 1 ? ['one patient, no median or range'] : []), ...(note ? [note] : [])];
    return [d.label, parts.length ? parts.join(' · ') : null];
  }));
  return frame(figure, behaviour + ' share by visit · median and range (min to max) where n ≥ 2',
    [...(shown.some(p => p.low) ? [lowKey(minCells)] : []), ...(drawn.some(Boolean) ? [TRAJECTORY_KEY] : []), ...dayNotes,
      ...(undated ? [undatedNote(undated)] : [])]);
}

/** Zero change has no direction colour: a light grey that the ink low mark stays visible on. */
const NO_CHANGE = '#9ca3af';
/** Pairs of shares through the lipid paired drawing: percent values and a change in percentage points, ordered by change
 *  then name like the lipid paired card. The reference end is a square, the other a circle; a low sample (either end)
 *  is crossed in ink, so the low mark never reads as an end. */
export function pairsFigure(pairs: BehaviourPair[], name: (p: BehaviourPair) => string, reference: string, target: string,
  note: string, none: string, rank: (p: BehaviourPair) => number = () => 0): Figure {
  const rows = pairs.map(p => ({p, pair:{patient:name(p), reference:percent(p.a), value:percent(p.b), change:percent(p.change)}}))
    .sort((a,b) => rank(a.p) - rank(b.p) || a.pair.change - b.pair.change || a.pair.patient.localeCompare(b.pair.patient));
  const end = (shape: 'square' | 'circle', side: 'A' | 'B') => {
    const lows = rows.map(r => r.p['low' + side as 'lowA' | 'lowB']);
    return {marker:markWith(shape, lows), customdata:rows.map((r,i) => [r.p['cells' + side as 'cellsA' | 'cellsB'], lows[i] ? ' (low)' : '',
      decimal(r.pair.change, true)]),
      hovertemplate:'%{y}<br>%{fullData.name} %{x:.1f} % · %{customdata[0]} cells%{customdata[1]}<br>Change %{customdata[2]} percentage points<extra></extra>'};
  };
  const figure = pairedFigure(rows.map(r => r.pair), note, reference, target, NO_CHANGE, SHARE_AXIS, wrap(none),
    {reference:end('square','A'), value:end('circle','B')});
  // The legend shows each end's plain shape (the first pair's own mark could be a low one), at the card's bottom edge,
  // clear of the share axis title.
  const ends = figure.data.slice(-2);
  for (const t of ends) t.showlegend = false;
  figure.data.unshift(...ends.map((t,i) => ({type:'scatter', mode:'markers', name:t.name, x:[null], y:[null], hoverinfo:'skip',
    marker:{size:10, color:NO_CHANGE, symbol:i ? 'circle' : 'square', line:{color:INK, width:.5}}})));
  figure.layout = {...figure.layout, margin:{...figure.layout.margin, b:84}, yaxis:{...figure.layout.yaxis, automargin:true},
    legend:{orientation:'h', yref:'container', y:0, yanchor:'bottom', x:0, xanchor:'left', font:{size:10}}};
  return figure;
}
/** Change from D0 to a later numbered day: the subtitle gives the API's median change and range, never a test. A
 *  patient without a D0 value has no pair (never imputed; section 11). Low samples are crossed on both ends. Diagnosis
 *  pending pairs are left out of the drawing, as the API's summary leaves them out, and counted apart, so the n of the
 *  subtitle is the number of pairs drawn (G7.4). */
export function changeFromD0(answer: PairsAnswer, behaviour: Behaviour, day: string, minCells: number, reference = 'D0'): Figure {
  const shown = answer.pairs.filter(p => p.group !== PENDING), pending = new Set(answer.pairs.filter(p => p.group === PENDING).map(p => p.patient)).size;
  const figure = pairsFigure(shown, p => p.patient, reference, day, behaviour + ' · ' + medianLine(answer.summary, 'change'),
    'No patient has a value at both ' + reference + ' and ' + day);
  const note = summaryNote(answer.summary);
  return notesUnder(figure, [...(shown.some(p => p.lowA || p.lowB) ? [lowKey(minCells)] : []), ...(note ? [note] : []),
    ...(pending ? [pendingNote(pending)] : [])]);
}
