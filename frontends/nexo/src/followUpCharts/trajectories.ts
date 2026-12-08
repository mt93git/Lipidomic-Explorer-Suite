import type { ChangeRow, FollowUpInfo, TrajectoryPoint } from '../api/followUp';
import { rgba, type Figure } from '../editor/applyEditor';
import type { FollowUpSelection } from '../followUpView/model';
import { empty, key } from './frame';

/** The y-axis titles of a trajectories figure. Lipid follow-up values are log2 (the default); behaviour shares pass
 *  their own unit (behaviourCharts). Presentation only: the values drawn are the caller's, unchanged. */
export interface TrajectoryAxis { value: string; change: string }
export const LOG2_AXIS: TrajectoryAxis = {value:'Value (log2)', change:'Change from baseline (log2)'};
/** Optional drawing settings: the axis titles; the marker of a patient's line given its visits (behaviour: the low-sample
 *  mark); `gaps`: a dated visit without a value breaks the patient's line there instead of being skipped (behaviour: a
 *  missing visit is shown as missing). Without options the lipid drawing is unchanged. */
export interface TrajectoryOptions {
  axis?: TrajectoryAxis; marker?: (patient: string, timepoints: string[]) => Record<string, unknown>; gaps?: boolean;
}

export function trajectories(info: Pick<FollowUpInfo,'timepoints'>, points: TrajectoryPoint[], rows: ChangeRow[], mode: 'value'|'change',
  colours: Record<string,string>, neutral: string, options: TrajectoryOptions = {}): Figure {
  const axis = options.axis ?? LOG2_AXIS, marker = options.marker;
  const visits = [...info.timepoints].sort((a,b) => (a.day ?? Infinity) - (b.day ?? Infinity));
  const firstUndated = visits.findIndex(v => v.day === null);
  const dated = visits.filter(v => v.day !== null);
  const last = dated.at(-1)?.day ?? 0;
  const spacing = Math.max(1, (last - (dated[0]?.day ?? 0)) / Math.max(1, dated.length - 1));
  const xs = visits.map((v,i) => v.day ?? last + spacing * (i - firstUndated + 1));
  const data: Figure['data'] = [];
  if (mode === 'change' && rows.length) {
    const summaries = visits.map(v => rows.find(r => r.timepoint === v.label));
    const means = summaries.map(r => r?.meanChange ?? null);
    for (const sign of [-1,1]) data.push({type:'scatter', mode:'lines', x:xs,
      y:summaries.map(r => r && r.meanChange !== null && r.sd !== null ? r.meanChange + sign * r.sd : null),
      line:{width:0}, fill:sign === 1 ? 'tonexty' : 'none', fillcolor:rgba(neutral,.14),
      showlegend:false, hoverinfo:'skip', legendgroup:'summary'});
    data.push({type:'scatter', mode:'lines+markers', name:'Mean change ± SD', x:xs.slice(0,dated.length), y:means.slice(0,dated.length),
      line:{color:neutral,width:3}, legendgroup:'summary', text:dated.map(v => v.label),
      hovertemplate:'%{text}<br>Mean change %{y:.3g}<extra></extra>'});
    if (firstUndated >= 0) {
      const start = Math.max(0,firstUndated-1);
      data.push({...data[data.length-1],showlegend:!dated.length,x:xs.slice(start),y:means.slice(start),
        text:visits.slice(start).map(v => v.label),line:{color:neutral,width:3,dash:'dash'}});
    }
  }
  const patients = new Map<string,Map<string,TrajectoryPoint>>();
  for (const p of points) {
    if (!patients.has(p.patient)) patients.set(p.patient,new Map());
    patients.get(p.patient)!.set(p.timepoint,p);
  }
  for (const [patient, byVisit] of patients) {
    const available = visits.map((v,i) => ({x:xs[i], visit:v, y:byVisit.get(v.label)?.[mode] ?? null}));
    const timed = available.filter(p => p.visit.day !== null && (options.gaps || byVisit.has(p.visit.label)));
    const untimed = available.filter(p => p.visit.day === null && byVisit.has(p.visit.label));
    const end = timed.filter(p => p.y !== null).at(-1);
    for (const [segment, items] of [timed, [...(end ? [end] : []), ...untimed]].entries()) {
      if (!items.length || segment && !untimed.length) continue;
      data.push({type:'scatter', name:patient, meta:{patient}, legendgroup:patient, showlegend:!segment || !timed.length,
        mode:'lines+markers', x:items.map(p => p.x), y:items.map(p => p.y), text:items.map(p => p.visit.label),
        line:{color:colours[patient] ?? neutral,width:1.6,dash:segment ? 'dash' : 'solid'},
        marker:marker ? {size:6,...marker(patient,items.map(p => p.visit.label))} : {size:6},
        hovertemplate:'%{meta.patient} · %{text}<br>%{y:.3g}<extra></extra>'});
    }
  }
  // A dashed segment reaches a visit without a day, placed after the last dated one: say so where the eye looks first.
  const undated = visits.filter(v => v.day === null && points.some(p => p.timepoint === v.label)).map(v => v.label);
  const notes = [...(undated.length ? [key('Dashed: ' + undated.join(', ') + (undated.length > 1 ? ' have' : ' has') + ' no day, drawn after the last dated visit')] : []),
    ...(!points.length ? [empty('No values for this feature')] : [])];
  return {data,layout:{margin:{l:64,r:18,t:24,b:58}, legend:{font:{size:10},...(mode === 'value' && {title:{text:'Patient',font:{size:10}}})}, annotations:notes,
    xaxis:{title:'Visit (day)',tickmode:'array',tickvals:xs,ticktext:visits.map(v => v.label)},
    yaxis:{title:mode === 'change' ? axis.change : axis.value}}};
}

export function trajectoryLens(figure: Figure, selection: FollowUpSelection, muted: number, colour: string) {
  const axis = figure.layout.xaxis;
  const x = axis.tickvals[axis.ticktext.indexOf(selection.day)];
  const shapes = [...(figure.layout.shapes ?? [])];
  if (x !== undefined) shapes.push({type:'line',xref:'x',yref:'paper',x0:x,x1:x,y0:0,y1:1,line:{color:colour,dash:'dot',width:1}});
  return {figure:{layout:{...figure.layout,shapes}, data:figure.data.map(t =>
    selection.patient && t.meta?.patient ? {...t,opacity:t.meta.patient === selection.patient ? 1 : muted} : t)},
    showsAllDays:false, caption:[selection.day, selection.patient && ('Patient ' + selection.patient + ' highlighted')].filter(Boolean).join(' · ')};
}
