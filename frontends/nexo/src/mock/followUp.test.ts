import { afterEach, expect, it } from 'vitest';
import { mockFollowUpChange, mockFollowUpInfo, mockFollowUpTrajectories } from './followUp';
import { mockDatasets } from './dataset';
import type { Session } from '../api/types';

const open = (release: number, extra: Partial<Session> = {}) =>
  ({sessionId:'mock', dataset:{adminDatasetId:mockDatasets[release].adminDatasetId}, ...extra}) as Session;
afterEach(() => { delete (globalThis as {window?:unknown}).window; });

it('answers GET /followup like the API for the follow-up dataset, its second release and an unrelated dataset', () => {
  const first = mockFollowUpInfo(open(1));
  expect(Object.keys(first)).toEqual(['available','reason','inference','inferenceReason','patients','reference','timepoints','levels','revision']);
  expect(first).toMatchObject({available:true,reason:null,inference:true,inferenceReason:null,patients:8,reference:'BL',levels:['category','class','subclass','lipid']});
  expect(first.timepoints).toEqual([{label:'BL',day:0,patients:8},{label:'D7',day:7,patients:7},{label:'Day 28',day:28,patients:8},{label:'Relapse',day:null,patients:7}]);
  expect(mockFollowUpInfo(open(2)).timepoints.map(t => [t.label,t.patients])).toEqual([['BL',8],['D7',7],['Day 28',8],['Day 42',2],['Relapse',7]]);
  expect(mockFollowUpInfo(open(0))).toMatchObject({available:false,reason:expect.any(String),reference:null,timepoints:[]});
});

it('follows the saved Nexo order and days before parsed ones', () => {
  const design = {followUp:{patientField:'PatientNumber',timepoints:[{label:'BL',day:0},{label:'Relapse',day:60},{label:'D7',day:7}]}};
  const info = mockFollowUpInfo(open(1,{nexo:{version:1,nodes:{},design}} as Partial<Session>));
  expect(info.timepoints.map(t => [t.label,t.day])).toEqual([['BL',0],['Relapse',60],['D7',7],['Day 28',28]]);
  expect(mockFollowUpChange(info,{level:'class',reference:'BL',test:'t'}).rows.find(r => r.timepoint === 'Relapse')?.day).toBe(60);
});

it('returns stored change rows with the contract keys, nulls below three pairs and no p or q with inference off', () => {
  const info = mockFollowUpInfo(open(2));
  const change = mockFollowUpChange(info,{level:'lipid',reference:'BL',test:'wilcoxon'});
  expect(Object.keys(change)).toEqual(['level','reference','test','correction','rows','provenance']);
  expect(change.provenance).toEqual({source:'nexo-api follow-up',revision:info.revision,scale:'log2'});
  expect(Object.keys(change.rows[0])).toEqual(['feature','class','timepoint','day','nPairs','meanChange','sd','p','q']);
  expect(new Set(change.rows.map(r => r.timepoint))).toEqual(new Set(['D7','Day 28','Day 42','Relapse']));
  const late = change.rows.filter(r => r.timepoint === 'Day 42');
  expect(late.every(r => r.nPairs === 2 && r.p === null && r.q === null && r.meanChange !== null)).toBe(true);
  const t = mockFollowUpChange(info,{level:'lipid',reference:'BL',test:'t'}).rows.find(r => r.timepoint === 'D7')!;
  const w = change.rows.find(r => r.timepoint === 'D7' && r.feature === t.feature)!;
  expect([t.meanChange,t.sd]).toEqual([w.meanChange,w.sd]);
  expect(t.p).not.toBe(w.p);
  (globalThis as {window?:unknown}).window = {__nexoPrefetchMock:{followUpInference:false}};
  const off = mockFollowUpInfo(open(2));
  expect(off).toMatchObject({available:true,inference:false,inferenceReason:expect.any(String)});
  const descriptive = mockFollowUpChange(off,{level:'class',reference:'BL',test:'t'}).rows;
  expect(descriptive.every(r => r.p === null && r.q === null)).toBe(true);
  expect(descriptive.some(r => r.meanChange !== null)).toBe(true);
  expect(() => mockFollowUpChange(info,{level:'class',reference:'D7',test:'t'})).toThrow('Unknown reference time point.');
});

it('returns trajectory points with finite values, changes against BL and a 404 for an unknown feature', () => {
  const info = mockFollowUpInfo(open(1));
  const result = mockFollowUpTrajectories(info,{level:'subclass',feature:'PE_E'});
  expect(Object.keys(result)).toEqual(['level','feature','points','provenance']);
  expect(Object.keys(result.points[0])).toEqual(['patient','timepoint','day','value','change']);
  expect(result.points.every(p => Number.isFinite(p.value))).toBe(true);
  expect(result.points.filter(p => p.timepoint === 'BL').every(p => p.change === 0)).toBe(true);
  expect(result.points.some(p => p.timepoint === 'Day 42')).toBe(false);
  expect(result.points.some(p => p.patient === 'P04' && p.timepoint === 'D7')).toBe(false);
  expect(() => mockFollowUpTrajectories(info,{level:'class',feature:'PE_E'})).toThrow(expect.objectContaining({status:404}));
});
