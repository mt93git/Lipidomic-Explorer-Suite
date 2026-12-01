import type { ChangeQuery, Changes, FollowUpInfo } from '../api/followUp';
import type { Session } from '../api/types';
import { mockDatasetRecord } from './dataset';
import { syntheticRows } from './followUpRows';

export function mockFollowUpInfo(session: Session): FollowUpInfo {
  const dataset = session.dataset ?? session.nexo?.dataset;
  const record = dataset && mockDatasetRecord(dataset.adminDatasetId);
  const design = session.nexo?.design?.followUp;
  const available = !!record?.fields?.PatientNumber && !!design && session.design?.type !== 'independent';
  const samples = dataset?.settings?.samples ?? record?.samples ?? [];
  const who = (label?: string) => new Set(samples.filter(id => !label || record?.fields?.TimePoint[id] === label)
    .map(id => record?.fields?.PatientNumber[id]).filter(Boolean)).size;
  const patients = available ? who() : 0;
  const inference = available && patients >= 3 && (globalThis as {window?:{__nexoPrefetchMock?:{followUpInference?:boolean}}}).window?.__nexoPrefetchMock?.followUpInference !== false;
  return {available,reason:available ? null : 'Confirm a follow-up design first.',inference,
    inferenceReason:inference ? null : 'Paired inference is off for this design.',patients,reference:'BL',
    levels:['class','subclass','lipid'],revision:record?.sha256 ?? '',timepoints:available
      ? design.timepoints.map(t => ({...t,patients:who(t.label)})) : []};
}
export function mockFollowUpChange(info: FollowUpInfo, query: ChangeQuery): Changes {
  const visits = new Map(info.timepoints.map(t=>[t.label,t]));
  const rows = syntheticRows[query.level].flatMap(([feature,group,label,meanChange,sd,pT,pW,qT,qW]) => {
    const visit = visits.get(label);
    if (!visit || label === query.reference) return [];
    const nPairs = visit.patients, tested = info.inference && nPairs >= 3;
    return [{feature,class:group,timepoint:label,day:visit.day,nPairs,meanChange,sd,
      p:tested ? (query.test === 't' ? pT : pW) : null, q:tested ? (query.test === 't' ? qT : qW) : null}];
  });
  return {...query,correction:'BH',rows,provenance:{source:'nexo-api follow-up',scale:'log2',revision:info.revision}};
}
