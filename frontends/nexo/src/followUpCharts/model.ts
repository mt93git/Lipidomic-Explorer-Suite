import type { CatalogEntry } from '../api/types';
import type { ChangeRow, Level, Test, Visit } from '../api/followUp';
import type { FollowUpSelection } from '../followUpView/model';

/** The four Nexo-owned follow-up cards. A card's node carries instance.source `nexo_followup-<kind>` and its settings in
 *  instance.inputs; the node itself is kept in Nexo's checkpoint member (checkpoint.ts), never in Team's canvas. */
export const chartKinds = ['volcano','heatmap','trajectories','paired'] as const;
export type ChartKind = typeof chartKinds[number];
export const chartSource = (kind: ChartKind) => 'nexo_followup-' + kind;
export function chartKind(source?: string): ChartKind | undefined {
  return chartKinds.find(kind => source === chartSource(kind));
}
// Plain names like the rest of the catalog, at Nexo's standard card width so their 10 px text sits at the same scale as
// the neighbouring cards on the canvas, the figure page and exports.
const catalog: Record<ChartKind,{label:string;description:string;height:number}> = {
  volcano: {label:'Follow-up volcano', description:'Mean paired change and its significance at one visit, against baseline.', height:360},
  heatmap: {label:'Follow-up heatmap', description:'Mean paired change of each class at every visit, against baseline.', height:330},
  trajectories: {label:'Patient trajectories', description:'One feature across the visits, one line per patient.', height:420},
  paired: {label:'Paired change', description:'Each patient’s baseline and later value for one feature, with the paired test.', height:400},
};
export const entries: CatalogEntry[] = chartKinds.map(kind => ({
  id: chartSource(kind), family: 'nexo_followup', group:'Follow-up', output:kind, render:'plotly', needs:null,
  label: catalog[kind].label, description: catalog[kind].description,
  defaultSize:{width:440,height:catalog[kind].height}, allowedInputs:[], defaults:{}, tabs:{}, shownBy:{},
}));
export const changesOnly = 'Statistics are off for this design: showing changes only';
/** On the cards that summarise all patients (volcano, heatmap), worded like Team's "All days (Day filter not applied)". */
export const patientNote = 'All patients (Patient lens not applied)';
/** Kinds that summarise all patients: the canvas Patient lens does not apply to them. */
export const summarisesPatients = (kind: ChartKind) => kind === 'volcano' || kind === 'heatmap';
/** The heatmap shows every visit whatever the canvas Day, worded like Team's note. */
export const dayNote = 'All days (Day filter not applied)';
/** What the canvas Day and Patient do not change on this card, one note per line under its subtitle (frame.ts). */
export const lensNotes = (kind: ChartKind, selection: FollowUpSelection) => [
  ...(summarisesPatients(kind) && selection.patient ? [patientNote] : []),
  ...(kind === 'heatmap' && selection.day ? [dayNote] : []),
];
/** Kinds that show one visit: they follow the canvas Day unless the card pins one. */
export const showsOneVisit = (kind: ChartKind) => kind === 'volcano' || kind === 'paired';
/** Kinds that draw one feature for each patient. */
export const showsOneFeature = (kind: ChartKind) => kind === 'trajectories' || kind === 'paired';
export const levelsFor = (kind: ChartKind): Level[] => kind === 'heatmap' ? ['category','class','subclass'] : ['category','class','subclass','lipid'];

/** The title row of each card: the visit or the feature it draws, against the reference. */
export function figureTitle(kind: ChartKind, at: {day: string; reference: string; feature: string}) {
  return kind === 'volcano' ? at.day + ' vs ' + at.reference : kind === 'heatmap' ? 'Mean change from ' + at.reference
    : kind === 'trajectories' ? at.feature : at.feature + ' · ' + at.day + ' vs ' + at.reference;
}
export const testName = (test: Test) => test === 't' ? 'Paired t-test' : 'Wilcoxon signed-rank test';

export interface ChartOptions {
  level: Level; test: Test; axis: 'p'|'q'; timepoint: string; change: number; q: number; feature: string; mode: 'value'|'change';
}
export function chartOptions(kind: ChartKind, raw: Record<string,unknown>): ChartOptions {
  const number = (value: unknown, fallback: number, max = Infinity) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : fallback;
  const level = levelsFor(kind).find(l => l === raw.level) ?? (kind === 'volcano' ? 'lipid' : 'class');
  return {
    level, test: raw.test === 'wilcoxon' ? 'wilcoxon' : 't', axis: raw.axis === 'p' ? 'p' : 'q',
    timepoint: typeof raw.timepoint === 'string' ? raw.timepoint : '', change:number(raw.change,0.58), q:number(raw.q,0.05,1),
    feature: typeof raw.feature === 'string' ? raw.feature : '', mode: raw.mode === 'change' ? 'change' : 'value',
  };
}
/** The pinned visit, else the canvas Day when it is a later visit, else the latest dated visit. */
export function selectedDay(visits: Visit[], reference: string | null, options: ChartOptions, canvas?: string) {
  const days = visits.filter(v => v.label !== reference);
  for (const choice of [options.timepoint,canvas]) if (days.some(v => v.label === choice)) return choice!;
  return days.filter(v => v.day !== null).sort((a,b) => b.day! - a.day!)[0]?.label ?? days[0]?.label ?? '';
}
/** The saved feature when the level has it, else the API row with the largest absolute mean change. */
export function chooseFeature(rows: ChangeRow[], saved?: unknown): string {
  if (rows.some(r => r.feature === saved)) return saved as string;
  let feature = rows[0]?.feature ?? '', largest = -1;
  for (const row of rows) {
    if (row.meanChange === null || Math.abs(row.meanChange) <= largest) continue;
    feature = row.feature; largest = Math.abs(row.meanChange);
  }
  return feature;
}
export function featuresOf(rows: ChangeRow[]) { return [...new Set(rows.map(r => r.feature))]; }

const quote = (value: unknown) => typeof value === 'string' ? '"' + value.replaceAll('"','""') + '"' : String(value ?? '');
export function csvFile(name: string, columns: string[], rows: unknown[][]) {
  const text = [columns,...rows].map(row => row.map(quote).join(',')).join('\r\n');
  return { filename: name + '.csv', blob: new Blob([text], {type:'text/csv;charset=utf-8'}) };
}
export function changeCsv(rows: ChangeRow[], name: string) {
  const fields: (keyof ChangeRow)[] = ['feature','class','timepoint','day','nPairs','meanChange','sd','p','q'];
  return csvFile(name, fields, rows.map(row => fields.map(key => row[key])));
}
