import { openDatasetSession, getPalette, type Inputs, type Session } from '../api';
import { getFollowUp, getFollowUpChange } from '../api/followUp';
import { getTrajectories } from '../api/followUpTrajectories';
import { chooseFeature, settings } from './selection';
import { trajectories } from './trajectories';
import { pairedChange, pairsFor } from './pairedChange';
import { followUpEntries, isTrajectory } from './catalog';
import { PATIENT_FIELD } from '../ui/followUp';
import type { FollowUpIndex } from '../followUpView/model';

export async function availableFollowUpEntries(session: Session) {
  return (await getFollowUp(session)).available ? followUpEntries : [];
}
export async function chartOptions(session: Session, inputs: Inputs) {
  const {level,test} = settings(inputs);
  const info = await getFollowUp(session);
  if (!info.available) throw new Error(info.reason ?? 'Follow-up is unavailable for this dataset.');
  const change = await getFollowUpChange(session,{level,test,reference:info.reference});
  if (change.provenance.revision !== info.revision) throw new Error('The data changed. Reload this card.');
  return {info, change};
}
function csv(columns: string[], rows: unknown[][]) {
  const cell = (value: unknown) => typeof value === 'string' ? '"' + value.replaceAll('"','""') + '"' : String(value ?? '');
  return [columns,...rows].map(row => row.map(cell).join(',')).join('\r\n');
}
export function chooseVisit(visits: {label:string}[], reference: string, saved: unknown) {
  const options = visits.filter(v => v.label !== reference);
  return options.find(v => v.label === saved)?.label ?? options[0]?.label ?? '';
}
// Metadata-only follow-up datasets can expose these cards before the canvas has a Patient lens.
async function patientGroups(session: Session, index?: FollowUpIndex) {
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
  return groups;
}
export async function loadFollowUpFigure(id: string, session: Session, inputs: Inputs, index?: FollowUpIndex) {
  const {info,change} = await chartOptions(session,inputs);
  const {level,test,mode} = settings(inputs);
  const feature = chooseFeature(change.rows,inputs.feature);
  if (!feature) throw new Error('No follow-up features are available at this level.');
  const timepoint = chooseVisit(info.timepoints,info.reference,inputs.timepoint);
  const patientChart = isTrajectory(id);
  const [result,palette,byPatient] = await Promise.all([getTrajectories(session,{level,feature}),
    patientChart ? getPalette(session.sessionId) : undefined, patientChart ? patientGroups(session,index) : undefined]);
  if (result.provenance.revision !== info.revision) throw new Error('The data changed. Reload this card.');
  const rows = change.rows.filter(r => r.feature === feature);
  const neutral = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
  const pairedRow = rows.find(r => r.timepoint === timepoint);
  const pairs = pairsFor(result.points,info.reference,timepoint);
  const colours: Record<string,string> = Object.create(null);
  const groups = new Map(palette?.contexts.find(c => c.id === 'Group1')?.groups.map(g => [g.name,g.color]));
  for (const [patient,group] of byPatient ?? []) {
    const colour = groups.get(group);
    if (colour) colours[patient] = colour;
  }
  const figure = patientChart ? trajectories(info,result.points,rows,mode,colours,neutral)
    : pairedChange(pairs,pairedRow,info.inference,test,info.reference,timepoint,neutral);
  const file = patientChart ? csv(['level','feature','patient','timepoint','day','value','change'],
    result.points.map(p => [level,feature,p.patient,p.timepoint,p.day,p.value,p.change])) :
    csv(['level','feature','patient','reference','timepoint','baselineValue','value','change','test','nPairs','p','q'],
      pairs.map(p => [level,feature,p.patient,info.reference,timepoint,p.reference,p.value,p.change,test,pairedRow?.nPairs,pairedRow?.p,pairedRow?.q]));
  figure.layout.meta = {followUpCsv:file};
  figure.layout.title = {text:feature, x:0.02,xanchor:'left',font:{size:15}};
  figure.layout.margin.t += 24;
  return {figure,provenance:result.provenance};
}
