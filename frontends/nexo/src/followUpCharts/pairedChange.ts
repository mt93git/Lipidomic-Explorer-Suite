import type { ChangeRow, PairedTest } from '../api/followUp';
import type { TrajectoryPoint } from '../api/followUpTrajectories';
import type { Figure } from '../editor/applyEditor';
import { DIRECTION_COLORS } from '../ledger/model';

export function pairsFor(points: TrajectoryPoint[], reference: string, timepoint: string) {
  const baseline = new Map(points.filter(p => p.timepoint === reference).map(p => [p.patient,p.value]));
  return points.flatMap(p => {
    const ref = baseline.get(p.patient);
    return p.timepoint === timepoint && ref != null && p.change !== null && p.value !== null
      ? [{patient:p.patient, reference:ref, value:p.value, change:p.change}] : [];
  }).sort((a,b) => a.change - b.change || a.patient.localeCompare(b.patient));
}
const probability = (v: number|null) => v === null ? 'unavailable' : Number(v.toPrecision(3)).toString();
export function pairedChange(pairs: ReturnType<typeof pairsFor>, row: ChangeRow|undefined, inference: boolean,
  test: PairedTest, reference: string, timepoint: string, neutral: string): Figure {
  const name = test === 't' ? 'Paired t-test' : 'Wilcoxon signed-rank test';
  const subtitle = !inference ? 'Statistics are off for this design' : !row ? 'No paired results' :
    name + ' p = ' + probability(row.p) + ' · q = ' + probability(row.q) + ' · ' + row.nPairs + ' pairs';
  const patients = pairs.map(p => p.patient);
  const colours = pairs.map(p => p.change > 0 ? DIRECTION_COLORS.Up : p.change < 0 ? DIRECTION_COLORS.Down : neutral);
  const data: Figure['data'] = pairs.map((p,i) => ({type:'scatter',mode:'lines',x:[p.reference,p.value],y:[p.patient,p.patient],
    line:{color:colours[i],width:3}, hoverinfo:'skip', showlegend:false}));
  for (const [i, key] of (['reference','value'] as const).entries()) data.push({type:'scatter',mode:'markers',
    name:i ? timepoint : reference, x:pairs.map(p => p[key]), y:patients, marker:{color:colours,size:10,symbol:i ? 'circle' : 'circle-open'},
    hovertemplate:'%{y}<br>%{x:.3g}<extra>%{fullData.name}</extra>'});
  return {data, layout:{margin:{l:52,r:20,t:46,b:68}, annotations:[{text:subtitle,showarrow:false,xref:'paper',yref:'paper',x:0,y:1,xanchor:'left',yanchor:'bottom',yshift:12}],
    legend:{orientation:'h',y:-.22},xaxis:{title:'Value (log2)'},yaxis:{type:'category',categoryorder:'array',categoryarray:patients}}};
}
