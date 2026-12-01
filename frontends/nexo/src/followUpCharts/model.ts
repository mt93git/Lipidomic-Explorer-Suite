import type { CatalogEntry } from '../api/types';
import type { ChangeRow, Level, Test, Visit } from '../api/followUp';

export type ChartKind = 'volcano' | 'heatmap';
export function chartKind(source?: string): ChartKind | undefined {
  if (source === 'nexo_followup-volcano') return 'volcano';
  if (source === 'nexo_followup-heatmap') return 'heatmap';
}
export const entries: CatalogEntry[] = (['volcano','heatmap'] as const).map(kind => ({
  id: 'nexo_followup-' + kind, family: 'nexo_followup', group:'Follow-up', output:kind, render:'plotly', needs:null,
  label: kind === 'volcano' ? 'Volcano · day vs baseline' : 'Heatmap · class × day',
  description: kind === 'volcano' ? 'Paired changes at one visit' : 'Paired changes across visits',
  defaultSize:{width:640,height:450}, allowedInputs:[], defaults:{}, tabs:{}, shownBy:{},
}));
export const changesOnly = 'Statistics are off for this design: showing changes only';
export const patientNote = 'Patient lens does not apply to paired summaries.';
export interface ChartOptions { level: Level; test: Test; axis: 'p'|'q'; timepoint: string; change: number; q: number }
export function chartOptions(kind: ChartKind, raw: Record<string,unknown>): ChartOptions {
  const number = (value: unknown, fallback: number, max = Infinity) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : fallback;
  return {
    level: raw.level === 'subclass' || raw.level === 'class' ? raw.level : kind === 'volcano' ? 'lipid' : 'class',
    test: raw.test === 'wilcoxon' ? 'wilcoxon' : 't', axis: raw.axis === 'p' ? 'p' : 'q',
    timepoint: typeof raw.timepoint === 'string' ? raw.timepoint : '', change:number(raw.change,0.58), q:number(raw.q,0.05,1),
  };
}
export function selectedDay(visits: Visit[], reference: string, options: ChartOptions, canvas?: string) {
  const days = visits.filter(v => v.label !== reference);
  for (const choice of [options.timepoint,canvas]) if (days.some(v => v.label === choice)) return choice!;
  return days.filter(v => v.day !== null).sort((a,b) => b.day! - a.day!)[0]?.label ?? days[0]?.label ?? '';
}
export function changeCsv(rows: ChangeRow[], name: string) {
  const fields: (keyof ChangeRow)[] = ['feature','class','timepoint','day','nPairs','meanChange','sd','p','q'];
  const quote = (value: ChangeRow[keyof ChangeRow]) => typeof value === 'string'
    ? '"' + value.replaceAll('"','""') + '"' : String(value ?? '');
  const lines = rows.map(row => fields.map(key => quote(row[key])).join(','));
  return { filename: name + '.csv', blob: new Blob([[fields.join(','),...lines].join('\r\n')], {type:'text/csv;charset=utf-8'}) };
}
