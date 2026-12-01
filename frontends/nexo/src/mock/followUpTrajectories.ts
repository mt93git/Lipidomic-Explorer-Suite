// Fixed synthetic log2 measurements and paired summaries generated offline in R.
// Matrices follow patient order P01..P08 and visit order below. Summary columns
// are mean, SD, paired t p/q and Wilcoxon p/q (BH within visit and level).
import values from './followUpValues.json';
import { mockDatasets } from './dataset';
import type { Session } from '../api/types';
import type { ChangeRequest, ChangeResult, FollowUpInfo, FollowUpProvenance } from '../api/followUp';
import type { TrajectoryRequest, TrajectoryResult } from '../api/followUpTrajectories';

const visits = [
  {label:'BL', day:0, patients:8}, {label:'D7', day:7, patients:7},
  {label:'Day 28', day:28, patients:8}, {label:'Relapse', day:null, patients:7},
];
const features = {class:['PC','PE'], subclass:['Ether PC','Diacyl PE'], lipid:['PC 34:1','PE 36:2']} as const;
const provenance: FollowUpProvenance = {source:'nexo-api follow-up', revision:'mock-followup-1', scale:'log2'};
export function mockDesign(session: Session) {
  const available = (session.dataset ?? session.nexo?.dataset)?.adminDatasetId === mockDatasets[1].adminDatasetId;
  const design = session.design?.confirmed ? session.design : session.nexo?.design ?? session.dataset?.settings?.design as Session['design'];
  return {available, inference: available && design?.type === 'paired'};
}
export function mockFollowUp(available: boolean, inference: boolean): FollowUpInfo {
  return {available, inference, reason:available ? null : 'This dataset has no confirmed follow-up.',
    inferenceReason:inference ? null : 'Statistics are off for this design', patients:available ? 8 : 0,
    reference:'BL', timepoints:available ? visits : [], levels:available ? ['class','subclass','lipid'] : [], revision:provenance.revision};
}
export function mockChange(body: ChangeRequest, inference: boolean): ChangeResult {
  return {...body, correction:'BH', provenance, rows:features[body.level].flatMap((feature, i) =>
    visits.slice(1).map(({label:timepoint,day,patients:nPairs}, j) => {
      const [meanChange,sd,t,tq,w,wq] = values[feature].stats[j];
      return {feature, class:i ? 'PE' : 'PC', timepoint, day, nPairs, meanChange, sd,
        p:inference ? (body.test === 't' ? t : w) : null, q:inference ? (body.test === 't' ? tq : wq) : null};
    }))};
}
export function mockTrajectories(body: TrajectoryRequest): TrajectoryResult {
  const feature = features[body.level].find(name => name === body.feature);
  if (!feature) throw new Error('Unknown follow-up feature');
  const data = values[feature];
  return {...body, provenance, points:data.values.flatMap((row, i) => row.flatMap((value,j) => value === null ? [] :
    [{patient:'P0' + (i+1), timepoint:visits[j].label, day:visits[j].day, value, change:data.changes[i][j]}]))};
}
