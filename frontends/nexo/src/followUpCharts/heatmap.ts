import { LEDGER_INK } from '../ledger/model';
import type { ChangeRow } from '../api/followUp';
import type { Figure } from '../editor/applyEditor';
import { HEAT_PRESETS } from '../ui/PlotEditor/heatPresets';

const colours = HEAT_PRESETS.find(p => p.id === 'bwr')!.stops;
export function heatmap(rows: ChangeRow[], days: string[], inference: boolean): Figure {
  const cells = new Map<string,Map<string,ChangeRow>>();
  for (const row of rows) {
    if (!days.includes(row.timepoint)) continue;
    if (!cells.has(row.feature)) cells.set(row.feature,new Map());
    cells.get(row.feature)!.set(row.timepoint,row);
  }
  const matrix = [...cells.values()].map(visits => days.map(day => visits.get(day)));
  const marked = rows.filter(r => inference && days.includes(r.timepoint) && r.meanChange !== null && r.q !== null && r.q < 0.05);
  return {data:[{type:'heatmap', x:days,y:[...cells.keys()],z:matrix.map(row => row.map(r => r?.meanChange ?? null)),
    zmid:0,colorscale:colours.map((c,i) => [i/2,c]),xgap:2,ygap:2,hoverongaps:false,
    colorbar:{title:{text:'Log2 change'}},customdata:matrix.map(row => row.map(r => [r?.q ?? '—',r?.nPairs ?? '—'])),
    hovertemplate:'%{y} · %{x}<br>Change %{z}<br>q %{customdata[0]} · Pairs %{customdata[1]}<extra></extra>'},
    ...(marked.length ? [{type:'scatter',mode:'markers',x:marked.map(r=>r.timepoint),y:marked.map(r=>r.feature),
      marker:{size:6,color:LEDGER_INK,line:{width:1,color:colours[1]}},hoverinfo:'skip',showlegend:false}] : [])],
    layout:{margin:{l:64,r:30,t:38,b:48},xaxis:{type:'category',categoryorder:'array',categoryarray:days},yaxis:{type:'category',autorange:'reversed',automargin:true}}};
}
