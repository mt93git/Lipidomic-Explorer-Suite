// Level 1: one patient at one visit (behaviour-dataset.md section 11, "Level 1"). The cell plots are a picture of up to
// 400 cells of the sample, never a statistic of shares (section 3.6): shares always come from the mix.
import type { Figure } from '../editor/applyEditor';
import { empty } from '../followUpCharts/frame';
import { ATLAS_GREY, BEHAVIOUR_COLOURS, INK, dotStrip, frame, hatchKey, mixBars } from './style';
import { BEHAVIOURS, isBehaviour, type CellsAnswer, type MeasuresAnswer, type MixRow } from './types';

/** The mix of one draw by condition, in the API's order (the reference condition first). */
export function mixByCondition(rows: MixRow[], minCells: number): Figure {
  const figure = mixBars(rows.map(r => ({...r, label:r.label + '<br>' + r.cells + ' cells'})), minCells, 'No condition in this draw');
  return frame(figure, 'Share of cells by condition in this draw', rows.some(r => r.low) ? [hatchKey(minCells)] : []);
}

/** Why a cell map has no grey atlas behind it (section 3.7): `none` and `withheld` are never confused. */
export function backgroundNote(status: string, rows: number): string[] {
  if (status === 'ok') return rows ? [] : ['Atlas background unavailable'];
  return status === 'none' ? ['Atlas background unavailable', 'The Atlas has no atlas cells to draw behind this map']
    : status === 'withheld' ? ['Atlas background unavailable', 'The Atlas withheld the atlas background (an atlas cell had a behaviour outside B1..B5)']
    : ['Atlas background unavailable (' + status + ')'];
}
/** The cells of one sample on the atlas map, coloured B1..B5, over the grey atlas background when it is available. A
 *  cell without a map position is counted, not drawn; a behaviour outside B1..B5 is never drawn. */
export function cellMap(answer: CellsAnswer, cap = 400): Figure {
  const placed = answer.cells.filter(c => c.x !== null && c.y !== null && isBehaviour(c.behaviour));
  const unplaced = answer.cells.filter(c => c.x === null || c.y === null).length;
  const background = answer.backgroundStatus === 'ok' ? answer.background.filter(c => Number.isFinite(c.x) && Number.isFinite(c.y)) : [];
  const data: Figure['data'] = [];
  if (background.length) data.push({type:'scatter', mode:'markers', name:'Atlas', x:background.map(c => c.x), y:background.map(c => c.y),
    marker:{size:3,color:ATLAS_GREY}, hoverinfo:'skip'});
  for (const b of BEHAVIOURS) {
    const cells = placed.filter(c => c.behaviour === b);
    if (cells.length) data.push({type:'scatter', mode:'markers', name:b, x:cells.map(c => c.x), y:cells.map(c => c.y),
      customdata:cells.map(c => c.seq), marker:{size:6,color:BEHAVIOUR_COLOURS[b],line:{color:INK,width:.4}},
      hovertemplate:b + ' · cell %{customdata}<extra></extra>'});
  }
  const missing = backgroundNote(answer.backgroundStatus, answer.background.length);
  const figure: Figure = {data, layout:{margin:{l:24,r:18,t:46,b:24}, legend:{font:{size:10}},
    annotations:!answer.cells.length ? [empty('No cells in this sample')] : [],
    xaxis:{showticklabels:false, showgrid:false, zeroline:false, title:''},
    yaxis:{showticklabels:false, showgrid:false, zeroline:false, title:'', scaleanchor:'x'}}};
  return frame(figure, placed.length + ' of ' + answer.cells.length + ' cells on the map · of up to ' + cap + ' cells per sample',
    [...(unplaced ? [unplaced + (unplaced === 1 ? ' cell has' : ' cells have') + ' no map position'] : []), ...missing]);
}

/** The median and range of one column of cells (section 11: the median is the middle value, or the mean of the two
 *  middle values; the range is the smallest and the largest). The measures answer carries the cells' values only, so the
 *  cell plot draws their median here; no other percentile. Null below 2 values. */
export function medianRange(values: number[]) {
  if (values.length < 2) return null;
  const sorted = [...values].sort((a,b) => a - b), mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {median, min:sorted[0], max:sorted.at(-1)!};
}
/** One measure of the sample's cells by behaviour: every cell a dot, with a median bar and a range line (a box that
 *  shows only what section 11 allows). The units note is the API's, as given; no unit is ever added. */
export function measuresByBehaviour(answer: MeasuresAnswer, cap = 400): Figure {
  const columns = BEHAVIOURS.map(b => ({b, values:answer.byBehaviour.filter(r => r.behaviour === b).flatMap(r => r.values)}));
  const blank = columns.reduce((n,c) => n + c.values.filter(v => v === null || !Number.isFinite(v)).length, 0);
  const strips = columns.filter(c => c.values.length).map(c => {
    const values = c.values.filter((v): v is number => v !== null && Number.isFinite(v));
    return {label:c.b + '<br>' + values.length + ' cells', colour:BEHAVIOUR_COLOURS[c.b],
      points:values.map(y => ({y, hollow:false, text:c.b})), summary:medianRange(values)};
  });
  const figure = dotStrip(strips, answer.measure, '', 'No cells with this measure');
  const lines = [...(answer.unitsNote ? [answer.unitsNote] : []), ...(blank ? [blank + (blank === 1 ? ' cell has' : ' cells have') + ' no value'] : [])];
  return frame(figure, answer.measure + ' by behaviour · median and range of up to ' + cap + ' cells per sample', lines);
}
