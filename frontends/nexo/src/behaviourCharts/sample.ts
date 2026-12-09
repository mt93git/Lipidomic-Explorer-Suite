// Level 1: one patient at one visit (behaviour-dataset.md section 11, "Level 1"). The cell plots are a picture of up to
// 400 cells of the sample, never a statistic of shares (section 3.6): shares always come from the mix.
import type { Figure } from '../editor/applyEditor';
import { empty } from '../followUpCharts/frame';
import { ATLAS_GREY, BEHAVIOUR_COLOURS, INK, MEASURE_FORMAT, RANGE_KEY, TRACK_LEGEND, dotStrip, frame, hatchKey, hatched,
  hoverOn, mixBars, plural } from './style';
import { BEHAVIOURS, isBehaviour, type CellsAnswer, type MeasureColumn, type MeasuresAnswer, type MixRow } from './types';

/** The mix of one draw by condition, in the API's order (the reference condition first). */
export function mixByCondition(rows: MixRow[], minCells: number): Figure {
  const figure = mixBars(rows.map(r => ({...r, label:r.label + '<br>' + plural(r.cells ?? 0, 'cell')})), 'No condition in this draw');
  return frame(figure, 'Share of cells by condition in this draw', hatched(rows) ? [hatchKey(minCells)] : []);
}

/** Why a cell map has no grey atlas behind it (section 3.7): `none` and `withheld` are never confused. */
export function backgroundNote(status: string, rows: number): string[] {
  if (status === 'ok') return rows ? [] : ['Atlas background unavailable'];
  return status === 'none' ? ['Atlas background unavailable', 'The Atlas has no atlas cells to draw behind this map']
    : status === 'withheld' ? ['Atlas background unavailable', 'The Atlas withheld the atlas background (an atlas cell had a behaviour outside B1..B5)']
    : ['Atlas background unavailable (' + status + ')'];
}
const placedAt = (c: {x: number | null; y: number | null}) => c.x !== null && c.y !== null && Number.isFinite(c.x) && Number.isFinite(c.y);
/** The cells of one sample on the atlas map, coloured B1..B5, over the grey atlas background when it is available. A
 *  cell without a map position is counted, not drawn; a behaviour outside B1..B5 is never drawn. */
export function cellMap(answer: CellsAnswer, cap = 400): Figure {
  const placed = answer.cells.filter(c => placedAt(c) && isBehaviour(c.behaviour));
  const unplaced = answer.cells.filter(c => !placedAt(c)).length;
  const background = answer.backgroundStatus === 'ok' ? answer.background.filter(placedAt) : [];
  const data: Figure['data'] = [];
  if (background.length) data.push({type:'scatter', mode:'markers', name:'Atlas', x:background.map(c => c.x), y:background.map(c => c.y),
    marker:{size:3,color:ATLAS_GREY}, hoverinfo:'skip'});
  for (const b of BEHAVIOURS) {
    const cells = placed.filter(c => c.behaviour === b);
    if (cells.length) data.push({type:'scatter', mode:'markers', name:b, x:cells.map(c => c.x), y:cells.map(c => c.y),
      customdata:cells.map(c => c.seq), marker:{size:6,color:BEHAVIOUR_COLOURS[b],line:{color:INK,width:.4}},
      hoverlabel:hoverOn(BEHAVIOUR_COLOURS[b]), hovertemplate:b + ' · cell %{customdata}<extra></extra>'});
  }
  const missing = backgroundNote(answer.backgroundStatus, background.length);
  const figure: Figure = {data, layout:{margin:{l:24,r:18,t:46,b:24}, legend:{font:{size:10}, title:{text:TRACK_LEGEND,font:{size:10}}},
    annotations:!answer.cells.length ? [empty('No cells in this sample')] : [],
    xaxis:{showticklabels:false, showgrid:false, zeroline:false, title:''},
    yaxis:{showticklabels:false, showgrid:false, zeroline:false, title:'', scaleanchor:'x'}}};
  return frame(figure, placed.length + ' of ' + plural(answer.cells.length, 'cell') + ' on the map · of up to ' + cap + ' cells per sample',
    [...(unplaced ? [unplaced + (unplaced === 1 ? ' cell has' : ' cells have') + ' no map position'] : []), ...missing]);
}

/** The note every measure plot carries: the API's units note, else "Units not confirmed" (CONTEXT.md, the 27 measures
 *  are left without units). */
export const UNITS_NOT_CONFIRMED = 'Units not confirmed';
const measured = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v);
/** The cells of a behaviour without a measurement: the API's `missing`, else (an older answer) its null values. */
export const missingIn = (row: Pick<MeasureColumn, 'values' | 'missing'>) =>
  typeof row.missing === 'number' && Number.isFinite(row.missing) ? row.missing : row.values.filter(v => !measured(v)).length;
/** "1 cell without a value", "2 cells without a value". */
export const withoutValue = (n: number) => plural(n, 'cell') + ' without a value';
/** One measure of the sample's cells by track behaviour: every measured cell a dot, with the API's median bar and range
 *  line where a behaviour has 2 or more values (section 11; the client never recomputes them). All five behaviours keep
 *  their column, with its number of cells, those without a measurement included and said (CANDASTRA-10); they are
 *  never drawn and never 0. No unit is ever added. */
export function measuresByBehaviour(answer: MeasuresAnswer, cap = 400): Figure {
  const columns = BEHAVIOURS.map(b => ({b, row:answer.byBehaviour.find(r => r.behaviour === b)}));
  const blank = columns.reduce((n,c) => n + (c.row ? missingIn(c.row) : 0), 0);
  const strips = columns.map(({b, row}) => {
    const values = (row?.values ?? []).filter(measured), without = row ? missingIn(row) : 0;
    const usable = row && row.n >= 2 && row.median !== null && row.min !== null && row.max !== null;
    return {label:b + '<br>' + plural(values.length + without, 'cell') + (without ? ' (' + without + ' without a value)' : ''), colour:BEHAVIOUR_COLOURS[b],
      points:values.map(y => ({y, low:false, text:b})),
      summary:usable ? {median:row.median!, min:row.min!, max:row.max!, n:row.n} : null};
  });
  const figure = dotStrip(strips, answer.measure, MEASURE_FORMAT, 'No cells with this measure');
  const lines = [answer.unitsNote ?? UNITS_NOT_CONFIRMED, RANGE_KEY,
    ...(blank ? [withoutValue(blank)] : [])];
  return frame(figure, answer.measure + ' by track behaviour · median and range of up to ' + cap + ' cells per sample', lines);
}
