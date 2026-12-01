import { DIRECTION_COLORS, LEDGER_GREY } from '../ledger/model';
import type { ChangeRow } from '../api/followUp';
import type { Figure } from '../editor/applyEditor';
import { testName, type ChartOptions } from './model';
import { empty, subtitle } from './frame';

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
  return { data:[{
    type:'scatter',mode:inference ? 'markers+text' : 'markers', x:points.map(r => r.meanChange),
    y:inference ? log.map(y => Number.isFinite(y) ? y : top) : points.map(r => r.feature),
    text:points.map((r,i) => inference && i < 10 ? r.feature : ''), textposition:points.map((_,i) => i % 2 ? 'bottom center' : 'top center'),
    marker:{color:colours,size:8}, cliponaxis:false,
    customdata:points.map(r => [r.feature,r.class,r.p ?? '—',r.q ?? '—',r.nPairs]),
    hovertemplate:'%{customdata[0]} · %{customdata[1]}<br>Change %{x}<br>p %{customdata[2]} · q %{customdata[3]}<br>Pairs %{customdata[4]}<extra></extra>',
  }],layout:{ showlegend:false, margin:{l:70,r:35,t:50,b:56}, xaxis:{title:{text:'Mean change (log2)'},automargin:true},
    yaxis:inference ? {title:{text:'−log10(' + axis + ')'},rangemode:'tozero',...overflow} : {type:'category',autorange:'reversed',automargin:true},
    // The highlight thresholds the inspector sets: |change| on both sides, and the q cut-off on the q axis.
    shapes:inference ? [...[-options.change,options.change].map(x => guide({x0:x,x1:x,xref:'x',y0:0,y1:1,yref:'paper'})),
      ...(axis === 'q' && options.q > 0 ? [guide({x0:0,x1:1,xref:'paper',y0:-Math.log10(options.q),y1:-Math.log10(options.q),yref:'y'})] : [])] : [],
    annotations:[subtitle(inference ? testName(options.test) + ' · coloured when q ≤ ' + options.q + ' and |change| ≥ ' + options.change
      : 'Statistics are off for this design'), ...(!points.length ? [empty('No paired results for this visit')] : [])] } };
}
const guide = (at: object) => ({type:'line', layer:'below', line:{color:LEDGER_GREY,width:1,dash:'dot'}, ...at});
