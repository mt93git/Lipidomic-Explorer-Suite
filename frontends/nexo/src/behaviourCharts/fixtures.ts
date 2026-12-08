// Synthetic answers of the P4/P5 interface (docs/integration/nexo-behaviour/CONTEXT.md) for the chart builders' tests.
// Shaped like tests/fixtures/behaviour-dataset-v1 (PX-NN pseudonyms, its four groups and Diagnosis pending, conditions
// Control, TL0259 and LTB4+fMLP, days D0, D2, D5, min_cells 30, the cap of 400 cells, the missing window settings of
// PX-18 D5); every number is invented for these tests. Never real data.
import type { BehaviourSummary, CellsAnswer, MeasuresAnswer, MixRow, PairsAnswer, PointsAnswer, SummaryRow, TransitionsAnswer } from './types';

export const summary: BehaviourSummary = {
  datasetKind:'behaviour', draws:46, samples:84, subjects:20, cells:24180, conditions:['Control','TL0259','LTB4+fMLP'],
  groups:['Healthy donor','Hospitalized control','Severe sepsis','Septic shock'],
  days:[{label:'D0',day:0},{label:'D2',day:2},{label:'D5',day:5}], minCells:30, backgroundStatus:'ok', windowFrames:10,
  smoothing:'on', measureUnits:null, missingMeasures:['MeanAR3','StdMinAxis'],
};

// Level 3: PX-13 (Severe sepsis) at D0, D2 (a low sample), D5 and one undated draw; PX-12 misses D2.
export const visitMix: MixRow[] = [
  {key:'D0', label:'D0', counts:[40,60,30,50,20], cells:200, low:false},
  {key:'D2', label:'D2', counts:[5,8,4,6,2], cells:25, low:true},
  {key:'D5', label:'D5', counts:[70,50,40,30,10], cells:200, low:false},
  {key:'draw-46', label:'Undated draw', counts:[10,10,10,10,10], cells:50, low:false},
];
export const visitMixMissing: MixRow[] = [visitMix[0], visitMix[2]];

const point = (patient: string, group: string, drawOrder: number, day: number|null, value: number, cells = 120, low = false) =>
  ({patient, group, drawId:patient + '-' + drawOrder, drawOrder, day, value, cells, low});
export const visitPoints: PointsAnswer = {
  points:[
    point('PX-11','Severe sepsis',1,0,.30), point('PX-11','Severe sepsis',2,2,.36), point('PX-11','Severe sepsis',3,5,.41),
    point('PX-12','Severe sepsis',1,0,.22), point('PX-12','Severe sepsis',2,5,.28),
    point('PX-13','Severe sepsis',1,0,.25), point('PX-13','Severe sepsis',2,2,.32,25,true), point('PX-13','Severe sepsis',4,null,.40),
    point('PX-14','Severe sepsis',1,0,.18), point('PX-14','Severe sepsis',9,0,.99),
  ],
  summaries:[
    {key:'D0', n:4, median:.235, min:.18, max:.30, note:null},
    {key:'D2', n:2, median:.34, min:.32, max:.36, note:null},
    {key:'D5', n:1, median:null, min:null, max:null, note:null},
  ],
};
const pair = (patient: string, group: string, a: number, b: number) => ({patient, group, drawId:patient + '-1', a, b, change:b - a});
export const changePairs: PairsAnswer = {
  pairs:[pair('PX-11','Severe sepsis',.30,.36), pair('PX-13','Severe sepsis',.25,.32), pair('PX-16','Septic shock',.40,.31)],
  summary:{n:3, median:.06, min:-.09, max:.07, note:null},
};
export const changeOnePair: PairsAnswer = {pairs:[changePairs.pairs[0]], summary:{n:1, median:null, min:null, max:null, note:null}};
export const changeTwoPairs: PairsAnswer = {pairs:changePairs.pairs.slice(0,2), summary:{n:2, median:.065, min:.06, max:.07, note:'Too small: fewer than 3 subjects'}};

const matrix = (rows: number[][]) => rows;
export const visitTransitions: TransitionsAnswer = {items:[
  {drawId:'PX-18-1', day:0, status:'ok', reason:null, counts:matrix([[12,3,1,0,2],[4,20,2,1,0],[0,3,15,2,1],[0,0,0,0,0],[2,1,0,1,9]])},
  {drawId:'PX-18-3', day:5, status:'missing', reason:'window_settings_unknown', counts:null},
  {drawId:'PX-18-4', day:null, status:'ok', reason:null, counts:matrix([[1,0,0,0,0],[0,1,0,0,0],[0,0,1,0,0],[0,0,0,1,0],[0,0,0,0,1]])},
]};

// Level 2.
export const groupMix: MixRow[] = [
  {key:'Healthy donor', label:'Healthy donor', counts:[300,500,200,250,150], cells:1400, low:false, n:5},
  {key:'Hospitalized control', label:'Hospitalized control', counts:[280,420,260,240,200], cells:1400, low:false, n:5},
  {key:'Severe sepsis', label:'Severe sepsis', counts:[350,300,250,300,200], cells:1400, low:false, n:5},
  {key:'Septic shock', label:'Septic shock', counts:[300,200,250,350,180], cells:1280, low:true, n:4},
  {key:'Diagnosis pending', label:'Diagnosis pending', counts:[1,0,0,0,0], cells:1, low:true, n:1},
];
export const groupPoints: PointsAnswer = {
  points:[
    point('PX-01','Healthy donor',1,null,.12), point('PX-02','Healthy donor',1,null,.15), point('PX-03','Healthy donor',1,null,.10),
    point('PX-06','Hospitalized control',1,0,.20), point('PX-07','Hospitalized control',1,0,.24,12,true),
    point('PX-11','Severe sepsis',1,0,.31),
    point('PX-16','Septic shock',1,0,.35), point('PX-17','Septic shock',1,0,.29), point('PX-18','Septic shock',1,0,.40), point('PX-19','Septic shock',1,0,.33),
    point('PX-100','Diagnosis pending',1,null,.50),
  ],
  summaries:[
    {key:'Healthy donor', n:3, median:.12, min:.10, max:.15, note:null},
    {key:'Hospitalized control', n:2, median:.22, min:.20, max:.24, note:'Too small: fewer than 3 subjects'},
    {key:'Severe sepsis', n:1, median:null, min:null, max:null, note:'Too small: fewer than 3 subjects'},
    {key:'Septic shock', n:4, median:.34, min:.29, max:.40, note:null},
  ],
};
export const responsePairs: PairsAnswer = {
  pairs:[pair('PX-01','Healthy donor',.12,.18), pair('PX-02','Healthy donor',.15,.17), pair('PX-16','Septic shock',.35,.30),
    pair('PX-18','Septic shock',.40,.47), pair('PX-100','Diagnosis pending',.50,.40)],
  summary:{n:4, median:.04, min:-.05, max:.07, note:null},
};
const row = (key: string, n: number, median: number|null): SummaryRow => ({key, n, median, min:median, max:median, note:null});
export const donorSummaries: Partial<Record<'B1'|'B2'|'B3'|'B4'|'B5', SummaryRow[]>> = {
  B1:[row('Healthy donor',5,.20), row('Hospitalized control',5,.22), row('Severe sepsis',5,.25), row('Septic shock',4,.24)],
  B2:[row('Healthy donor',5,.35), row('Hospitalized control',5,.30), row('Severe sepsis',1,null), row('Septic shock',4,.15)],
  B3:[row('Healthy donor',5,.15), row('Hospitalized control',5,.18), row('Severe sepsis',5,.18), row('Septic shock',4,.20)],
  B4:[row('Healthy donor',5,.18), row('Hospitalized control',5,.17), row('Severe sepsis',5,.21), row('Septic shock',4,.27)],
  B5:[row('Healthy donor',5,.12), row('Hospitalized control',5,.13), row('Severe sepsis',5,.16), row('Septic shock',4,.14)],
};

// Level 1: PX-11 D0.
export const conditionMix: MixRow[] = [
  {key:'Control', label:'Control', counts:[60,90,50,70,30], cells:300, low:false},
  {key:'TL0259', label:'TL0259', counts:[4,6,3,5,2], cells:20, low:true},
  {key:'LTB4+fMLP', label:'LTB4+fMLP', counts:[0,0,0,0,0], cells:0, low:true},
];
export const cells: CellsAnswer = {
  cells:[
    {seq:1,behaviour:'B1',x:1.2,y:3.4}, {seq:2,behaviour:'B2',x:-0.5,y:2.1}, {seq:3,behaviour:'B2',x:-0.7,y:2.0},
    {seq:4,behaviour:'B3',x:4.1,y:-1.2}, {seq:5,behaviour:'B4',x:null,y:null}, {seq:6,behaviour:'B5',x:2.2,y:0.3},
    {seq:7,behaviour:'B5',x:null,y:null}, {seq:8,behaviour:'B4',x:3.3,y:1.1},
  ],
  background:[{behaviour:'B1',x:1,y:3}, {behaviour:'B2',x:-1,y:2}, {behaviour:'B3',x:4,y:-1}, {behaviour:'B4',x:3,y:1}, {behaviour:'B5',x:2,y:0}],
  backgroundStatus:'ok',
};
export const measures: MeasuresAnswer = {
  measure:'MeanVelocity', unitsNote:'Units not confirmed',
  byBehaviour:[
    {behaviour:'B1', values:[1.2,1.5,0.9,null,1.1]}, {behaviour:'B2', values:[2.4,2.0]}, {behaviour:'B3', values:[0.7]},
    {behaviour:'B4', values:[]}, {behaviour:'B5', values:[3.1,2.8,3.5,2.9]},
  ],
};
