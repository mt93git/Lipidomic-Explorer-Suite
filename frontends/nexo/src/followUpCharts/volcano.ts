import { DIRECTION_COLORS, LEDGER_GREY } from '../ledger/model';
import type { ChangeRow } from '../api/followUp';
import type { Figure } from '../editor/applyEditor';
import { testName, type ChartOptions } from './model';
import { empty, subtitle } from './frame';
import { LABEL_FONT, PLOT_AREA, placeLabels, readable, shortLabel } from './labels';

/** Besides the highlighted points, the most significant few are labelled too. */
const TOP_LABELS = 3;
/** The narrowest change axis, ± log2 units: a lone zero or a few near-zero changes still get a span to sit in. */
const MIN_CHANGE_SPAN = 0.01;

export function volcano(rows: ChangeRow[], options: ChartOptions, inference: boolean, day: string): Figure {
  const {axis} = options;
  const points = rows.filter(r => r.timepoint === day && r.meanChange !== null && (!inference || r[axis] !== null))
    .sort((a,b) => (inference ? a[axis]! - b[axis]! : 0) || b.meanChange! - a.meanChange! || a.feature.localeCompare(b.feature));
  const significant = (r: ChangeRow) => inference && r.q !== null && r.q <= options.q && Math.abs(r.meanChange!) >= options.change;
  const colours = points.map(r => significant(r) && r.meanChange ? DIRECTION_COLORS[r.meanChange > 0 ? 'Up' : 'Down'] : LEDGER_GREY);
  // Zero sits on a separate infinity tick above the finite log coordinates.
  const log = points.map(r => r[axis] ? -Math.log10(r[axis]!) : Infinity);
  const max = log.reduce((top,y) => Number.isFinite(y) ? Math.max(top,y) : top,0);
  const step = Math.max(1,Math.ceil(max/5)), top = (Math.ceil(max/step)+1)*step;
  const ticks = Array.from({length:top/step+1},(_,i)=>i*step);
  const overflow = log.includes(Infinity) ? {tickmode:'array',tickvals:ticks,ticktext:ticks.map(t=>t===top ? '∞' : String(t))} : {};
  const ys = log.map(y => Number.isFinite(y) ? y : top);
  // Fixed ranges fitted to the data (change symmetric around zero, significance from zero) put each point at a known
  // pixel, so its label can be placed clear of the others: the highlighted points and the top few, most significant
  // first; a label with no room is left out. A tiny change spreads across the plot instead of stacking on zero.
  const xMax = Math.max(MIN_CHANGE_SPAN, ...points.map(r => Math.abs(r.meanChange!) * 1.15));
  const yMax = Math.max(...ys, 0) * 1.12 || 1;
  const pixel = (r: ChangeRow, i: number) => ({x:(r.meanChange! + xMax) / (2 * xMax) * PLOT_AREA.width,
    y:PLOT_AREA.height * (1 - ys[i] / yMax), text:shortLabel(r.feature)});
  const labels = !inference ? [] : placeLabels(points.map(pixel), points.flatMap((r,i) => significant(r) || i < TOP_LABELS ? [i] : []), PLOT_AREA)
    .map(({index,dx,dy}) => { const name = points[index].feature, text = shortLabel(name);
      return {x:points[index].meanChange, y:ys[index], xref:'x', yref:'y', text, ...(text !== name && {hovertext:name}),
        showarrow:true, ax:dx, ay:dy, arrowhead:0, arrowwidth:1, arrowcolor:LEDGER_GREY, standoff:4, font:{size:LABEL_FONT}}; });
  // A threshold line is drawn only where some feature reaches it; otherwise it would sit outside the data, along the
  // plot's edges, and the note row says so instead (nothing is coloured then: colour needs both cut-offs).
  const reachesChange = points.some(r => Math.abs(r.meanChange!) >= options.change);
  const reachesQ = points.some(r => r.q !== null && r.q <= options.q);
  const unreached = [...(reachesQ ? [] : ['q ≤ ' + options.q]), ...(reachesChange ? [] : ['|change| ≥ ' + options.change])];
  const note = !inference ? 'Statistics are off for this design' : testName(options.test) + ' · ' + (points.length && unreached.length
    ? 'no feature reaches ' + unreached.join(' or ') : 'coloured when q ≤ ' + options.q + ' and |change| ≥ ' + options.change);
  return { data:[{
    type:'scatter',mode:'markers', x:points.map(r => r.meanChange),
    y:inference ? ys : points.map(r => r.feature),
    marker:{color:colours,size:8}, cliponaxis:false,
    // p and q print readably on hover; the CSV keeps the API's values whole.
    customdata:points.map(r => [r.feature,r.class,readable(r.p),readable(r.q),r.nPairs]),
    hovertemplate:'%{customdata[0]} · %{customdata[1]}<br>Change %{x}<br>p %{customdata[2]} · q %{customdata[3]}<br>Pairs %{customdata[4]}<extra></extra>',
  }],layout:{ showlegend:false, margin:{l:70,r:35,t:50,b:56}, xaxis:{title:{text:'Mean change (log2)'},automargin:true,
    ...(inference && {range:[-xMax,xMax]})},
    yaxis:inference ? {title:{text:'−log10(' + axis + ')'},range:[0,yMax],...overflow} : {type:'category',autorange:'reversed',automargin:true},
    // The highlight thresholds the inspector sets: |change| on both sides, and the q cut-off on the q axis.
    shapes:inference ? [...(reachesChange ? [-options.change,options.change] : []).map(x => guide({x0:x,x1:x,xref:'x',y0:0,y1:1,yref:'paper'})),
      ...(axis === 'q' && options.q > 0 && reachesQ ? [guide({x0:0,x1:1,xref:'paper',y0:-Math.log10(options.q),y1:-Math.log10(options.q),yref:'y'})] : [])] : [],
    annotations:[subtitle(note), ...labels, ...(!points.length ? [empty('No paired results for this visit')] : [])] } };
}
const guide = (at: object) => ({type:'line', layer:'below', line:{color:LEDGER_GREY,width:1,dash:'dot'}, ...at});
