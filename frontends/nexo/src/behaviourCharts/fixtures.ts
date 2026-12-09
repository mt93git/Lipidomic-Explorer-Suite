// Synthetic answers of the P4/P5 interface (docs/integration/nexo-behaviour/CONTEXT.md, with both amendment blocks) for
// the chart builders' tests. Shaped like tests/fixtures/behaviour-dataset-v1 (PX-NN pseudonyms, its four groups and
// Diagnosis pending, conditions Control, TL0259 and LTB4+fMLP, days D0, D2, D5, min_cells 30, the cap of 400 cells, the
// missing window settings of PX-18 D5); every number is invented for these tests. Never real data.
import type { BehaviourPair, BehaviourSummary, CellsAnswer, GroupTransitionsAnswer, MeasuresAnswer, MixRow, PairsAnswer, PointsAnswer,
  SummaryRow, TransitionsAnswer } from './types';

export const summary: BehaviourSummary = {
  datasetKind:'behaviour', draws:46, samples:84, subjects:20, cells:24180, conditions:['Control','TL0259','LTB4+fMLP'],
  groups:['Healthy donor','Hospitalized control','Severe sepsis','Septic shock'],
  days:[{label:'D0',day:0},{label:'D2',day:2},{label:'D5',day:5}], minCells:30, backgroundStatus:'ok', windowFrames:9,
  smoothing:'on', measureUnits:null, missingMeasures:['MeanAR3','StdMinAxis'], referenceGroup:'Healthy donor',
};

// Level 3: PX-13 (Severe sepsis) at D0, D2 (a low sample), D5 and one undated draw; PX-12 misses D2.
const visit = (key: string, counts: number[], low = false): MixRow =>
  ({key, label:key, counts, cells:counts.reduce((a,b) => a + b, 0), low, status:'exported', reasons:[]});
export const visitMix: MixRow[] = [
  visit('D0', [40,60,30,50,20]), visit('D2', [5,8,4,6,2], true), visit('D5', [70,50,40,30,10]),
  {key:'draw-46', label:'Undated draw', counts:[10,10,10,10,10], cells:50, low:false},
];
const noBehaviour = (key: string, status: MixRow['status'], reasons: string[] = []): MixRow =>
  ({key, label:key, counts:null, cells:null, low:false, status, reasons});
/** D2 is a visit the patient does not have: "missing". */
export const visitMixMissing: MixRow[] = [visitMix[0], noBehaviour('D2','absent'), visitMix[2]];
/** D2 withheld by the Atlas, D5 with nothing exported (a condition pending), D7 nothing yet, D9 absent. */
export const visitMixStatus: MixRow[] = [visitMix[0], noBehaviour('D2','withheld',['samples_differ']),
  noBehaviour('D5','nothing',['condition_pending:2']), noBehaviour('D7','nothing'), noBehaviour('D9','absent')];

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
    {key:'D5', n:2, median:.345, min:.28, max:.41, note:null},
  ],
};
/** One patient (PX-13): one value per day, no median anywhere; D5 has no patient and the API still sends a note. */
export const onePatientPoints: PointsAnswer = {
  points:[point('PX-13','Severe sepsis',1,0,.25), point('PX-13','Severe sepsis',2,2,.32,25,true)],
  summaries:[
    {key:'D0', n:1, median:null, min:null, max:null, note:null},
    {key:'D2', n:1, median:null, min:null, max:null, note:null},
    {key:'D5', n:0, median:null, min:null, max:null, note:'No patient at this visit.'},
  ],
};

const pair = (patient: string, group: string, a: number, b: number, cellsA = 120, cellsB = 120): BehaviourPair =>
  ({patient, group, drawId:patient + '-1', a, b, change:b - a, cellsA, cellsB, lowA:cellsA < 30, lowB:cellsB < 30});
export const changePairs: PairsAnswer = {
  pairs:[pair('PX-11','Severe sepsis',.30,.36), pair('PX-13','Severe sepsis',.25,.32,120,25), pair('PX-16','Septic shock',.40,.31,20,120)],
  summary:{n:3, median:.06, min:-.09, max:.07, note:null},
  summaries:[{key:'Severe sepsis', n:2, median:.065, min:.06, max:.07, note:null}, {key:'Septic shock', n:1, median:null, min:null, max:null, note:null}],
};
export const changeOnePair: PairsAnswer = {pairs:[changePairs.pairs[0]], summary:{n:1, median:null, min:null, max:null, note:null}, summaries:[]};
export const changeTwoPairs: PairsAnswer = {pairs:changePairs.pairs.slice(0,2), summary:{n:2, median:.065, min:.06, max:.07,
  note:'A group has fewer than 3 people: shown, but too small to test.'}, summaries:[]};

const matrix = (rows: number[][]) => rows;
export const visitTransitions: TransitionsAnswer = {items:[
  {drawId:'PX-18-1', day:0, status:'ok', reason:null, counts:matrix([[12,3,1,0,2],[4,20,2,1,0],[0,3,15,2,1],[0,0,0,0,0],[2,1,0,1,9]])},
  {drawId:'PX-18-3', day:5, status:'missing', reason:'window_settings_unknown', counts:null},
  {drawId:'PX-18-4', day:null, status:'ok', reason:null, counts:matrix([[1,0,0,0,0],[0,1,0,0,0],[0,0,1,0,0],[0,0,0,1,0],[0,0,0,0,1]])},
]};
/** D0 and D2 missing, D5 drawn: the From labels must sit on the D5 panel. */
export const visitTransitionsLateFirst: TransitionsAnswer = {items:[
  {drawId:'PX-18-1', day:0, status:'missing', reason:'transitions_no_windows', counts:null},
  {drawId:'PX-18-3', day:5, status:'ok', reason:null, counts:visitTransitions.items[0].counts},
]};
/** Sixteen numbered days (D0..D30 every 2 days), every third missing. */
export const manyDays = Array.from({length:16}, (_,i) => ({label:'D' + i * 2, day:i * 2}));
export const manyTransitions: TransitionsAnswer = {items:manyDays.map((d,i) => i % 3 === 1
  ? {drawId:'PX-18-' + i, day:d.day, status:'missing' as const, reason:'window_settings_differ', counts:null}
  : {drawId:'PX-18-' + i, day:d.day, status:'ok' as const, reason:null, counts:visitTransitions.items[0].counts})};

// Level 2.
// Group rows carry the mean of the subjects' shares and no counts (interface correction after P4).
export const groupMix: MixRow[] = [
  {key:'Healthy donor', label:'Healthy donor', counts:null, shares:[.22,.36,.14,.17,.11], cells:1400, low:false, n:5},
  {key:'Hospitalized control', label:'Hospitalized control', counts:null, shares:[.21,.3,.18,.16,.15], cells:560, low:false, n:2},
  {key:'Severe sepsis', label:'Severe sepsis', counts:null, shares:[.25,.21,.18,.22,.14], cells:1400, low:false, n:5},
  {key:'Septic shock', label:'Septic shock', counts:null, shares:[.24,.16,.19,.27,.14], cells:1280, low:true, n:4},
  {key:'Diagnosis pending', label:'Diagnosis pending', counts:null, shares:[1,0,0,0,0], cells:1, low:true, n:3},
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
    {key:'Hospitalized control', n:2, median:.22, min:.20, max:.24, note:null},
    {key:'Severe sepsis', n:1, median:null, min:null, max:null, note:null},
    {key:'Septic shock', n:4, median:.34, min:.29, max:.40, note:null},
  ],
};
export const responsePairs: PairsAnswer = {
  pairs:[pair('PX-01','Healthy donor',.12,.18), pair('PX-02','Healthy donor',.15,.17), pair('PX-16','Septic shock',.35,.30,120,18),
    pair('PX-18','Septic shock',.40,.47), pair('PX-100','Diagnosis pending',.50,.40)],
  summary:{n:5, median:.02, min:-.10, max:.07, note:null},
  summaries:[
    {key:'Healthy donor', n:2, median:.04, min:.02, max:.06, note:null},
    {key:'Septic shock', n:2, median:.01, min:-.05, max:.07, note:'API note: Septic shock has 2 people.'},
    {key:'Diagnosis pending', n:1, median:null, min:null, max:null, note:null},
  ],
};
const row = (key: string, n: number, median: number|null, note: string|null = null): SummaryRow => ({key, n, median, min:median, max:median, note});
export const donorSummaries: Partial<Record<'B1'|'B2'|'B3'|'B4'|'B5', SummaryRow[]>> = {
  B1:[row('Healthy donor',5,.20), row('Hospitalized control',5,.22), row('Severe sepsis',5,.25), row('Septic shock',2,.24), row('Diagnosis pending',2,.3)],
  B2:[row('Healthy donor',5,.35), row('Hospitalized control',5,.30), row('Severe sepsis',1,null), row('Septic shock',2,.15)],
  B3:[row('Healthy donor',5,.15), row('Hospitalized control',5,.18), row('Severe sepsis',5,.18), row('Septic shock',2,.20)],
  B4:[row('Healthy donor',5,.18), row('Hospitalized control',5,.17), row('Severe sepsis',5,.21), row('Septic shock',2,.27)],
  B5:[row('Healthy donor',5,.12), row('Hospitalized control',5,.13), row('Severe sepsis',5,.16), row('Septic shock',2,.14)],
};
/** Two healthy donors only: their side carries the too-small note on every behaviour. */
export const donorSummariesSmall: typeof donorSummaries = Object.fromEntries(Object.entries(donorSummaries).map(([b, rows]) =>
  [b, rows!.map(r => r.key === 'Healthy donor' ? {...r, n:2} : r)]));
const cellOf = (median: number) => ({median, min:Math.max(0, median - .1), max:Math.min(1, median + .1)});
const groupMatrix = (base: number) => [0,1,2,3,4].map(r => [0,1,2,3,4].map(c => r === 3 ? null : cellOf(r === c ? base : (1 - base) / 4)));
export const groupTransitions: GroupTransitionsAnswer = {groups:[
  {key:'Healthy donor', n:5, missing:0, note:null, cells:groupMatrix(.6)},
  {key:'Hospitalized control', n:2, missing:1, note:null, cells:groupMatrix(.5)},
  {key:'Severe sepsis', n:0, missing:2, note:'No patient with transitions in this group.', cells:groupMatrix(0).map(r => r.map(() => null))},
  {key:'Septic shock', n:4, missing:0, note:null, cells:groupMatrix(.4)},
  {key:'Diagnosis pending', n:1, missing:0, note:null, cells:groupMatrix(.3)},
]};

// Level 1: PX-11 D0.
export const conditionMix: MixRow[] = [
  {key:'Control', label:'Control', counts:[60,90,50,70,30], cells:300, low:false},
  {key:'TL0259', label:'TL0259', counts:[0,1,0,0,0], cells:1, low:true},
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
    {behaviour:'B1', values:[1.2,1.5,0.9,null,1.1], n:4, median:1.15, min:0.9, max:1.5},
    {behaviour:'B2', values:[2.4,2.0], n:2, median:2.2, min:2.0, max:2.4},
    {behaviour:'B3', values:[0.7], n:1, median:null, min:null, max:null},
    {behaviour:'B4', values:[], n:0, median:null, min:null, max:null},
    {behaviour:'B5', values:[3.1,2.8,3.5,2.9], n:4, median:3.0, min:2.8, max:3.5},
  ],
};
/** 400 cells of a small-scale measure (values near 0.03), by a fixed rule with no randomness. The statistics are the
 *  API's as the test states them, worked out by hand for this rule. */
const wave = (i: number, b: number) => Math.round((0.02 + 0.02 * (((i * 37 + b * 11) % 100) / 100)) * 1e4) / 1e4;
const counts400 = [120, 90, 80, 70, 40];
export const measures400: MeasuresAnswer = {
  measure:'StdSphericity', unitsNote:null,
  byBehaviour:counts400.map((k,b) => {
    const values = Array.from({length:k}, (_,i) => wave(i,b)), sorted = [...values].sort((x,y) => x - y);
    return {behaviour:'B' + (b + 1), values, n:k, median:(sorted[(k >> 1) - 1] + sorted[k >> 1]) / 2, min:sorted[0], max:sorted[k - 1]};
  }),
};
