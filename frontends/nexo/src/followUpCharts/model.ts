import type { CatalogEntry } from '../api/types';
import type { ChangeRow, Level, Test, Visit } from '../api/followUp';

/** The four Nexo-owned follow-up cards. A card's node carries instance.source `nexo_followup-<kind>` and its settings in
 *  instance.inputs; the node itself is kept in Nexo's checkpoint member (checkpoint.ts), never in Team's canvas. */
export const chartKinds = ['volcano','heatmap','trajectories','paired'] as const;
export type ChartKind = typeof chartKinds[number];
export const chartSource = (kind: ChartKind) => 'nexo_followup-' + kind;
export function chartKind(source?: string): ChartKind | undefined {
  return chartKinds.find(kind => source === chartSource(kind));
}
const catalog: Record<ChartKind,{label:string;description:string;height:number}> = {
  volcano: {label:'Volcano · day vs baseline', description:'Paired changes at one visit', height:450},
  heatmap: {label:'Heatmap · class × day', description:'Paired changes across visits', height:450},
  trajectories: {label:'Patient trajectories', description:'Follow one feature across visits for each patient', height:420},
  paired: {label:'Paired change · each patient vs baseline', description:'Compare each patient’s baseline with a later visit', height:420},
};
export const entries: CatalogEntry[] = chartKinds.map(kind => ({
  id: chartSource(kind), family: 'nexo_followup', group:'Follow-up', output:kind, render:'plotly', needs:null,
  label: catalog[kind].label, description: catalog[kind].description,
  defaultSize:{width:640,height:catalog[kind].height}, allowedInputs:[], defaults:{}, tabs:{}, shownBy:{},
}));
export const changesOnly = 'Statistics are off for this design: showing changes only';
export const patientNote = 'Patient lens does not apply to paired summaries.';
/** Kinds that show one visit: they follow the canvas Day unless the card pins one. */
export const showsOneVisit = (kind: ChartKind) => kind === 'volcano' || kind === 'paired';
/** Kinds that draw one feature for each patient. */
export const showsOneFeature = (kind: ChartKind) => kind === 'trajectories' || kind === 'paired';
export const levelsFor = (kind: ChartKind): Level[] => kind === 'heatmap' ? ['class','subclass'] : ['class','subclass','lipid'];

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
