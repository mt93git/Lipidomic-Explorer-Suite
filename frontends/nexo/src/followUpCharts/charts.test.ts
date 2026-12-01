import { expect, it } from 'vitest';
import { volcano } from './volcano';
import { heatmap } from './heatmap';
import { chartOptions, selectedDay } from './model';
import type { ChangeRow } from '../api/followUp';

const visits = [{label:'BL',day:0,patients:8}, {label:'D7',day:7,patients:7}, {label:'Day 28',day:28,patients:8}, {label:'Relapse',day:null,patients:7}];
const base: ChangeRow = {feature:'PC',class:'PC',timepoint:'D7',day:7,meanChange:1.2,sd:0.4,p:0.001,q:0.02,nPairs:7};
const rows = [base, {...base,feature:'PE',class:'PE',meanChange:-0.8}, {...base,feature:'TG',q:null,p:null,nPairs:2}, {...base,timepoint:'Relapse',day:null}];
const options = chartOptions('volcano', {});
it('follows a non-reference canvas day or uses the latest dated visit, and respects a pinned visit', () => {
  expect(selectedDay(visits,'BL',options,'BL')).toBe('Day 28');
  expect(selectedDay(visits,'BL',options,'Relapse')).toBe('Relapse');
  expect(selectedDay(visits,'BL',{...options,timepoint:'D7'},'Relapse')).toBe('D7');
});
it('draws API changes on the selected significance axis, with q-based colours and up to ten labels', () => {
  const data = Array.from({length:12}, (_,i) => ({...base,feature:'PC '+i,p:0.001+i/100,q:0.02+i/100}));
  const trace = volcano([...data,rows[2]],{...options,axis:'p'},true,'D7').data[0];
  expect(trace.x).toHaveLength(12);
  expect(trace.y[0]).toBe(3);
  expect(trace.marker.color[0]).toBe('#FC4E2A');
  expect(trace.marker.color.at(-1)).not.toBe('#FC4E2A');
  expect(trace.text.filter(Boolean)).toHaveLength(10);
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
  expect(data[0].customdata[0][3]).toBe(0);
  expect(layout.yaxis.ticktext.at(-1)).toBe('∞');
});
