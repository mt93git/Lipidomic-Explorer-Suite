import type { CatalogEntry } from '../api/types';

const items = [
  ['patient_trajectories','Patient trajectories','Follow one feature across visits for each patient.'],
  ['paired_change','Paired change · each patient vs baseline','Compare each patient’s baseline with a later visit.'],
] as const;
export const followUpEntries: CatalogEntry[] = items.map(([output,label,description]) => ({
  id:'followup-' + output, output,label,description,group:'Follow-up',family:'followup',render:'plotly',needs:null,
  allowedInputs:[],defaults:{},tabs:{},shownBy:{},defaultSize:{width:640,height:420},
}));
export function followUpEntry(id: string) {
  return followUpEntries.find(e => id === e.id || id.startsWith('nexo_') && id.endsWith('-' + e.output));
}
export function isTrajectory(id: string) { return followUpEntry(id)?.output === 'patient_trajectories'; }
export function ownedPlotId(entry: CatalogEntry) { return 'nexo_' + crypto.randomUUID() + '-' + entry.output; }
