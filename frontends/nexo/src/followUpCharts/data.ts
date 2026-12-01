import { followUpChange } from '../api/followUp';
import type { Node, Session } from '../api/types';
import { chartKind, chartOptions, changeCsv, selectedDay } from './model';
import { heatmap } from './heatmap';
import { volcano } from './volcano';

async function chartData(session: Session, node: Node, canvasDay?: string) {
  const kind = chartKind(node.instance?.source);
  if (!kind) throw new Error('Unknown follow-up card.');
  const options = chartOptions(kind,node.instance?.inputs ?? {});
  const {info,changes} = await followUpChange(session,options.level,options.test);
  const days = info.timepoints.filter(t=>t.label !== info.reference).map(t=>t.label);
  const day = selectedDay(info.timepoints,info.reference,options,canvasDay);
  const rows = changes.rows.filter(r => kind === 'volcano' ? r.timepoint === day : days.includes(r.timepoint));
  return {kind,options,info,changes,days,day,rows};
}
export async function chartFigure(session: Session, node: Node, canvasDay?: string) {
  const {kind,options,info,changes,days,day,rows} = await chartData(session,node,canvasDay);
  const figure = kind === 'volcano' ? volcano(rows,options,info.inference,day) : heatmap(rows,days,info.inference);
  figure.layout.meta = {followUpInference:info.inference, followUpCaption:kind === 'volcano'
    ? day + ' vs ' + info.reference : 'Mean change from ' + info.reference + (info.inference ? ' · Dot indicates q < 0.05' : '')};
  return {figure,provenance:changes.provenance};
}
export async function chartCsv(session: Session, node: Node, canvasDay?: string) {
  const {rows} = await chartData(session,node,canvasDay);
  return changeCsv(rows,node.label);
}
