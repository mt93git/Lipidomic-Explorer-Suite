// The behaviour quality check (phase P5b item 1): cells per sample with the low line, and minutes by condition, from
// GET /behaviour/quality (CONTEXT.md, "P4/P5 interface"; positionsAgree is empty in workbook v1 and the API's
// positionsAgreeNote says so). The check screen and the Quality check cards draw these same figures. No statistic is
// computed here: a bar is the API's cell count, a dot the API's minutes; low samples are marked, never dropped.
import type { Figure } from '../editor/applyEditor';
import { empty } from '../followUpCharts/frame';
import { GREY, INK, dotStrip, frame, hoverOn, plural, wrap } from '../behaviourCharts/style';
import type { DrawInfo, QualityAnswer, SampleInfo } from '../behaviourCharts/types';

const OK = '#5b8db8', LOW = '#d97706';
/** "PX-10 · D0 · Control": a sample by its patient, its day (or its undated draw) and its condition. */
export function sampleName(sample: SampleInfo | undefined, draws: DrawInfo[] = [], fallback = '') {
  if (!sample) return fallback;
  const draw = draws.find(d => d.drawId === sample.drawId);
  const when = draw ? draw.day === null ? 'undated ' + draw.drawOrder : 'D' + draw.day : sample.drawId;
  return sample.patient + ' · ' + when + ' · ' + sample.condition;
}
/** The note the panel shows for the gap between positions (empty in workbook v1, with the API's note). */
export const POSITIONS_FALLBACK = 'Not available: positions are pooled in the dataset.';
export const positionsNote = (quality: Pick<QualityAnswer, 'positionsAgree' | 'positionsAgreeNote'>) =>
  quality.positionsAgree.length ? null : quality.positionsAgreeNote ?? POSITIONS_FALLBACK;

/** One bar per sample (its tracked cells), the low ones in amber, and the dashed line at the minimum (30 cells). */
export function cellsPerSample(quality: QualityAnswer, minCells: number, samples: SampleInfo[] = [], draws: DrawInfo[] = [], condition?: string): Figure {
  const byId = new Map(samples.map(s => [s.sampleId, s]));
  const rows = quality.cellsPerSample.filter(r => !condition || byId.get(r.sampleId)?.condition === condition);
  const x = rows.map(r => sampleName(byId.get(r.sampleId), draws, r.sampleId)), lows = rows.filter(r => r.low).length;
  const figure: Figure = {data: [{type: 'bar', name: 'Cells', x, y: rows.map(r => r.cells), customdata: rows.map(r => r.low ? 'low sample' : 'enough cells'),
    marker: {color: rows.map(r => r.low ? LOW : OK), line: {color: INK, width: .3}}, hoverlabel: hoverOn('#ffffff'),
    hovertemplate: '%{x}<br>%{y} cells · %{customdata}<extra></extra>'}],
  layout: {margin: {l: 56, r: 18, t: 46, b: 40}, showlegend: false, bargap: .15,
    shapes: [{type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: minCells, y1: minCells, line: {color: INK, dash: 'dash', width: 1}}],
    annotations: [{text: 'Low below ' + minCells + ' cells', xref: 'paper', x: 1, xanchor: 'right', yref: 'y', y: minCells, yanchor: 'bottom', showarrow: false, font: {size: 9, color: INK}},
      ...(!rows.length ? [empty('No sample to show')] : [])],
    xaxis: {type: 'category', showticklabels: false, title: {text: plural(rows.length, 'sample') + (condition ? ' in ' + condition : ''), font: {size: 10}}},
    yaxis: {title: 'Tracked cells', rangemode: 'tozero', automargin: true}}};
  return frame(figure, 'Cells per sample' + (condition ? ' · ' + condition : ''),
    [plural(lows, 'low sample') + ' (< ' + minCells + ' cells): marked, kept in every median', ...(positionsNote(quality) ? ['Positions: ' + positionsNote(quality)] : [])]);
}

/** One dot per sample by condition: minutes from the patient's first recording. Samples without minutes are counted. */
export function minutesByCondition(quality: QualityAnswer, conditions: string[], samples: SampleInfo[] = [], draws: DrawInfo[] = []): Figure {
  const byId = new Map(samples.map(s => [s.sampleId, s]));
  const order = [...new Set([...conditions, ...quality.minutes.map(m => m.condition)])];
  const strips = order.map(condition => ({label: wrap(condition, 14), colour: GREY, summary: null,
    points: quality.minutes.filter(m => m.condition === condition && m.minutes !== null)
      .map(m => ({y: m.minutes!, low: false, text: sampleName(byId.get(m.sampleId), draws, m.sampleId)}))}));
  const missing = quality.minutes.filter(m => m.minutes === null).length;
  return frame(dotStrip(strips, 'Minutes since first recording', {format: '.0f', unit: ' min'}, 'No sample has minutes'),
    'Minutes by condition, one dot per sample', missing ? [plural(missing, 'sample') + ' without minutes (not drawn)'] : []);
}

/** The check screen's copy of a figure: its card already says the title and the notes in words, so the note rows above
 *  the plot (yref paper, y 1, anchored at the bottom) are left out and the top margin closes up. Nothing else changes. */
export function withoutHeaderRows(figure: Figure): Figure {
  const header = (a: {yref?: string; y?: number; yanchor?: string}) => a.yref === 'paper' && a.y === 1 && a.yanchor === 'bottom';
  return {...figure, layout: {...figure.layout, margin: {...figure.layout.margin, t: 16}, annotations: (figure.layout.annotations ?? []).filter((a: object) => !header(a))}};
}

/** A sample the quality check flags: low (fewer than minCells cells) or without minutes since the first recording. */
export interface FlaggedSample { sampleId: string; name: string; cells: number | null; low: boolean; minutes: number | null; condition: string }
/** The flagged samples in the API's order, each named by its patient, day (or undated draw) and condition, so the check
 *  lists them in words, not only as bars and dots (decision G7.7). */
export function flaggedSamples(quality: QualityAnswer, summary: {sampleList?: SampleInfo[]; drawList?: DrawInfo[]}): FlaggedSample[] {
  const byId = new Map((summary.sampleList ?? []).map(s => [s.sampleId, s]));
  const cells = new Map(quality.cellsPerSample.map(r => [r.sampleId, r])), minutes = new Map(quality.minutes.map(m => [m.sampleId, m]));
  const ids = [...new Set([...quality.cellsPerSample.map(r => r.sampleId), ...quality.minutes.map(m => m.sampleId)])];
  return ids.flatMap(id => {
    const c = cells.get(id), m = minutes.get(id), low = !!c?.low, noMinutes = !!m && m.minutes === null;
    if (!low && !noMinutes) return [];
    const sample = byId.get(id);
    return [{sampleId: id, name: sampleName(sample, summary.drawList, id), cells: c?.cells ?? null, low, minutes: noMinutes ? null : m?.minutes ?? null,
      condition: sample?.condition ?? m?.condition ?? ''}];
  });
}
