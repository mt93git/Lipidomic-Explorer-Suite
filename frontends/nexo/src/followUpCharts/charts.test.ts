import { expect, it } from 'vitest';
import { volcano } from './volcano';
import { heatmap } from './heatmap';
import { chartOptions, chooseFeature, selectedDay } from './model';
import { trajectories, trajectoryLens } from './trajectories';
import { pairedChange, pairsFor } from './pairedChange';
import { mockFollowUpChange, mockFollowUpInfo, mockFollowUpTrajectories } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import type { ChangeRow } from '../api/followUp';
import type { Session } from '../api/types';

const visits = [{label:'BL',day:0,patients:8}, {label:'D7',day:7,patients:7}, {label:'Day 28',day:28,patients:8}, {label:'Relapse',day:null,patients:7}];
const base: ChangeRow = {feature:'PC',class:'PC',timepoint:'D7',day:7,meanChange:1.2,sd:0.4,p:0.001,q:0.02,nPairs:7};
const rows = [base, {...base,feature:'PE',class:'PE',meanChange:-0.8}, {...base,feature:'TG',q:null,p:null,nPairs:2}, {...base,timepoint:'Relapse',day:null}];
const options = chartOptions('volcano', {});
it('follows a non-reference canvas day or uses the latest dated visit, and respects a pinned visit', () => {
  expect(selectedDay(visits,'BL',options,'BL')).toBe('Day 28');
  expect(selectedDay(visits,'BL',options,'Relapse')).toBe('Relapse');
  expect(selectedDay(visits,'BL',{...options,timepoint:'D7'},'Relapse')).toBe('D7');
});
it('draws API changes on the selected significance axis, with q-based colours and labels on highlighted or top points', () => {
  const data = Array.from({length:12}, (_,i) => ({...base,feature:'PC '+i,p:0.001+i/100,q:0.02+i/100}));
  const figure = volcano([...data,rows[2]],{...options,axis:'p'},true,'D7'), trace = figure.data[0];
  expect(trace.x).toHaveLength(12);
  expect(trace.y[0]).toBe(3);
  expect(trace.marker.color[0]).toBe('#FC4E2A');
  expect(trace.marker.color.at(-1)).not.toBe('#FC4E2A');
  const labelled = figure.layout.annotations.filter((a: {xref?:string}) => a.xref === 'x').map((a: {text:string}) => a.text);
  const highlighted = data.filter(r => r.q <= options.q).map(r => r.feature);
  expect(labelled.length).toBeGreaterThan(0);
  for (const text of labelled) expect([...highlighted,'PC 0','PC 1','PC 2']).toContain(text);
});
it('keeps low-pair changes in the ranked view with the inference gate off', () => {
  const trace = volcano(rows,options,false,'D7').data[0];
  expect(trace.y).toEqual(['PC','TG','PE']);
  expect(trace.x).toEqual([1.2,1.2,-0.8]);
});
it('keeps visit order, null cells and API values, marking only significant cells', () => {
  const [cells, dots] = heatmap(rows,visits.slice(1).map(v=>v.label),true).data;
  expect(cells.x).toEqual(['D7','Day 28','Relapse']);
  expect(cells.z[0]).toEqual([1.2,null,1.2]);
  expect(cells.zmid).toBe(0);
  expect(dots.x).toEqual(['D7','D7','Relapse']);
  expect(heatmap(rows,['D7'],false).data).toHaveLength(1);
});

it('labels a reported zero as infinite significance without changing the API hover value', () => {
  const {data,layout} = volcano([{...base,q:0},base],options,true,'D7');
  expect(data[0].y.every(Number.isFinite)).toBe(true);
  expect(data[0].customdata[0][3]).toBe('0'); // the API's zero, printed as such
  expect(layout.yaxis.ticktext.at(-1)).toBe('∞');
});

// The mock answers of the follow-up dataset's first release (P01–P08 at BL, D7, Day 28 and Relapse).
const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
const info = mockFollowUpInfo(session);
const served = mockFollowUpChange(info, {level:'class', reference:'BL', test:'t'}).rows;
const feature = chooseFeature(served);
const points = mockFollowUpTrajectories(info, {level:'class', feature}).points;
const colours = { P01:'red', P02:'blue' };
it('places undated visits after dated days and applies the canvas lens to patient traces only', () => {
  const fig = trajectories(info, points, served.filter(r => r.feature === feature), 'change', colours, '#141b24');
  const view = trajectoryLens(fig, {day:'Relapse', patient:'P01'}, .45, '#141b24');
  const traces = view.figure.data;
  const patient = traces.filter(t => t.legendgroup === 'P01');
  expect(patient.map(t => t.line.dash)).toEqual(['solid','dash']);
  expect(patient[1].x[1]).toBeGreaterThan(28);
  expect(patient[1].y.at(-1)).toBe(points.find(p => p.patient === 'P01' && p.timepoint === 'Relapse')!.change);
  expect(view.figure.layout.shapes[0].x0).toBe(patient[1].x[1]);
  expect(patient.every(t => t.opacity === 1 && t.line.color === 'red')).toBe(true);
  expect(traces.find(t => t.legendgroup === 'P02')?.opacity).toBe(.45);
  expect(traces.find(t => t.name === 'Mean change ± SD')?.y).toContain(served.find(r => r.feature === feature)!.meanChange);
  expect(trajectories(info, points, [], 'value', colours, '#141b24').data.some(t => t.fill)).toBe(false);
});

it('orders complete pairs by the API change, reports the selected test, and honours the inference gate', () => {
  const row = served.find(r => r.timepoint === 'D7' && r.feature === feature)!;
  const pairs = pairsFor(points, 'BL', 'D7');
  expect(pairs.map(p => p.patient)).not.toContain('P04');
  expect(pairs.map(p => p.change)).toEqual(pairs.map(p => p.change).sort((a,b) => a-b));
  const fig = pairedChange(pairs, row, true, 't', 'BL', 'D7', '#141b24');
  expect(fig.layout.annotations[0].text).toContain('Paired t-test p = ');
  expect(fig.layout.annotations[0].text).toContain('7 pairs');
  expect(fig.data.slice(-2).map(t => t.x)).toEqual([pairs.map(p => p.reference), pairs.map(p => p.value)]);
  expect(pairedChange(pairs, row, false, 't', 'BL', 'D7', '#141b24').layout.annotations[0].text).toBe('Statistics are off for this design');
  expect(pairsFor(points.filter(p => p.timepoint !== 'BL'), 'BL', 'D7')).toEqual([]);
});
