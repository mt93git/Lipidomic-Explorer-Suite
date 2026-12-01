// Figures and CSV files of the four follow-up cards, from the API's answers only (api/followUp.ts).
import { openDatasetSession, getPalette } from '../api';
import { followUpChange, followUpTrajectories } from '../api/followUp';
import type { Inputs, Node, Session } from '../api/types';
import type { FollowUpIndex } from '../followUpView/model';
import { PATIENT_FIELD } from '../ui/followUp';
import { chartKind, chartOptions, changeCsv, chooseFeature, csvFile, selectedDay, showsOneFeature } from './model';
import { heatmap } from './heatmap';
import { volcano } from './volcano';
import { trajectories } from './trajectories';
import { pairedChange, pairsFor } from './pairedChange';

/** What a card draws: its source, its settings (instance.inputs) and its label for file names. */
export type ChartCard = Pick<Node, 'label'> & { instance?: { source?: string; inputs?: Inputs } };

async function chartData(session: Session, card: ChartCard, canvasDay?: string) {
  const kind = chartKind(card.instance?.source);
  if (!kind) throw new Error('Unknown follow-up card.');
  const options = chartOptions(kind,card.instance?.inputs ?? {});
  const {info,changes} = await followUpChange(session,options.level,options.test);
  const reference = info.reference!;
  const days = info.timepoints.filter(t => t.label !== reference).map(t => t.label);
  const day = selectedDay(info.timepoints,reference,options,canvasDay);
  if (!showsOneFeature(kind)) {
    const rows = changes.rows.filter(r => kind === 'volcano' ? r.timepoint === day : days.includes(r.timepoint));
    return {kind,options,info,reference,changes,days,day,rows,feature:'',points:[]};
  }
  const feature = chooseFeature(changes.rows,options.feature);
  if (!feature) throw new Error('No follow-up features are available at this level.');
  const {trajectories:result} = await followUpTrajectories(session,options.level,feature);
  const rows = changes.rows.filter(r => r.feature === feature);
  return {kind,options,info,reference,changes,days,day,rows,feature,points:result.points};
}
// Patient lines take their Group1 colour; a metadata-only dataset can show the cards before the canvas has a Patient lens.
async function patientColours(session: Session, index?: FollowUpIndex) {
  const groups = new Map<string,string>();
  if (index) {
    for (const visit of index.samples.values()) if (visit.patient && visit.group) groups.set(visit.patient,visit.group);
  } else if (session.dataset) {
    const metadata = await openDatasetSession(session.dataset.adminDatasetId);
    if (metadata.status === 'choices') {
      const choices = metadata.choices, field = session.nexo?.design?.followUp?.patientField ?? PATIENT_FIELD;
      const patients = choices.sampleFields?.[field];
      for (const [sample,group] of Object.entries(choices.sampleGroups ?? {})) if (patients?.[sample]) groups.set(patients[sample],group);
    }
  }
  const palette = await getPalette(session.sessionId);
  const colours = new Map(palette.contexts.find(c => c.id === 'Group1')?.groups.map(g => [g.name,g.color]));
  const out: Record<string,string> = Object.create(null);
  for (const [patient,group] of groups) { const colour = colours.get(group); if (colour) out[patient] = colour; }
  return out;
}
export async function chartFigure(session: Session, card: ChartCard, canvasDay?: string, index?: FollowUpIndex) {
  const data = await chartData(session,card,canvasDay);
  const {kind,options,info,reference,day,rows,feature,points} = data;
  const neutral = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
  const figure = kind === 'volcano' ? volcano(rows,options,info.inference,day)
    : kind === 'heatmap' ? heatmap(rows,data.days,info.inference)
    : kind === 'trajectories' ? trajectories(info,points,rows,options.mode,await patientColours(session,index),neutral)
    : pairedChange(pairsFor(points,reference,day),rows.find(r => r.timepoint === day),info.inference,options.test,reference,day,neutral);
  const caption = kind === 'volcano' ? day + ' vs ' + reference
    : kind === 'heatmap' ? 'Mean change from ' + reference + (info.inference ? ' · Dot indicates q < 0.05' : '')
    : kind === 'trajectories' ? feature + (options.mode === 'change' ? ' · change from ' + reference : '')
    : feature + ' · ' + day + ' vs ' + reference;
  if (showsOneFeature(kind)) {
    figure.layout.title = {text:feature,x:0.02,xanchor:'left',font:{size:15}};
    figure.layout.margin.t += 24;
  }
  figure.layout.meta = {followUpInference:info.inference,followUpCaption:caption};
  return {figure,provenance:data.changes.provenance};
}
export async function chartCsv(session: Session, card: ChartCard, canvasDay?: string) {
  const {kind,options,reference,day,rows,feature,points} = await chartData(session,card,canvasDay);
  if (kind === 'trajectories') return csvFile(card.label,['level','feature','patient','timepoint','day','value','change'],
    points.map(p => [options.level,feature,p.patient,p.timepoint,p.day,p.value,p.change]));
  if (kind === 'paired') {
    const row = rows.find(r => r.timepoint === day);
    return csvFile(card.label,['level','feature','patient','reference','timepoint','baselineValue','value','change','test','nPairs','p','q'],
      pairsFor(points,reference,day).map(p => [options.level,feature,p.patient,reference,day,p.reference,p.value,p.change,options.test,row?.nPairs,row?.p,row?.q]));
  }
  return changeCsv(rows,card.label);
}
