// What every behaviour figure shares: Max's B1..B5 colours, percent and point formatting, the median-and-range line,
// the stacked 100 % bars and the dot strip. Presentation only: shares arrive 0..1 from the API and are drawn in percent
// (behaviour-dataset.md section 11: "shown in percent; rounding is for display only").
import type { Figure } from '../editor/applyEditor';
import { LEDGER_GREY, LEDGER_INK } from '../ledger/model';
import { empty, subtitle, withLensNotes, withTitle } from '../followUpCharts/frame';
import { BEHAVIOURS, type Behaviour, type MixRow } from './types';

/** Max's palette (ATLAS app/app/globals.css:13). Only B1..B5 exist. */
export const BEHAVIOUR_COLOURS: Readonly<Record<Behaviour,string>> = {B1:'#E8E654', B2:'#5EC468', B3:'#C780CF', B4:'#DB5390', B5:'#5DACF5'};
/** The grey of the atlas background behind a cell map. */
export const ATLAS_GREY = '#d4d7dd';
export const INK = LEDGER_INK, GREY = LEDGER_GREY;
/** Diagnosis pending never enters a group plot (CONTEXT.md decision 6); such patients are counted apart. */
export const PENDING = 'Diagnosis pending';
export const SHARE_AXIS = 'Share of cells (%)';
export const CHANGE_AXIS = 'Change (percentage points)';

/** A share 0..1 as a percent, for drawing. */
export const percent = (share: number) => share * 100;
/** A number at one decimal with a true minus sign; a value that rounds to zero carries no sign. */
export function decimal(value: number, signed = false) {
  const text = Math.abs(value).toFixed(1), zero = Number(text) === 0;
  return (zero ? '' : value < 0 ? '−' : signed ? '+' : '') + text;
}
/** Median and range of a share (percent) or of a change (points), in the words of section 11. Fewer than 2 values have
 *  no median and no range; the API's own note follows, else the Atlas's "too small" rule below 3 patients. */
export function medianLine(s: {n: number; median: number | null; min: number | null; max: number | null}, kind: 'share'|'change', who = 'patients') {
  if (!s.n) return 'No ' + who;
  if (s.n < 2 || s.median === null || s.min === null || s.max === null) return 'n = ' + s.n + ': drawn alone, no median or range';
  const signed = kind === 'change', unit = kind === 'change' ? ' points' : ' %';
  return 'Median' + (signed ? ' change ' : ' ') + decimal(percent(s.median), signed) + unit + ' · range ' +
    decimal(percent(s.min), signed) + ' to ' + decimal(percent(s.max), signed) + unit + ' · n = ' + s.n;
}
export const TOO_SMALL = 'Too small to compare: fewer than 3 patients';
/** The note a summary carries: the API's when it gives one, else "too small" for 1 or 2 patients. */
export const summaryNote = (s: {n: number; note: string | null}) => s.note ?? (s.n > 0 && s.n < 3 ? TOO_SMALL : null);
export const lowKey = (minCells: number) => 'Hollow: low sample (< ' + minCells + ' cells)';
export const symbolFor = (low: boolean) => low ? 'circle-open' : 'circle';

export const hatchKey = (minCells: number) => 'Hatched: low sample (< ' + minCells + ' cells)';
/** Stacked 100 % bars of B1..B5, one bar per row in the given order. A share is `count / cells` (section 11); a row
 *  without cells has no bar and says so. A low row is hatched, never dropped. */
export function mixBars(rows: (Pick<MixRow,'counts'|'cells'|'low'> & {label: string})[], minCells: number, none: string): Figure {
  const x = rows.map(r => r.label);
  const data: Figure['data'] = BEHAVIOURS.map((b,i) => ({type:'bar', name:b, x,
    y:rows.map(r => r.cells >= 1 && Number.isFinite(r.counts[i]) ? percent(r.counts[i] / r.cells) : null),
    customdata:rows.map(r => r.counts[i] ?? null),
    marker:{color:BEHAVIOUR_COLOURS[b], line:{color:INK,width:.5}, pattern:{shape:rows.map(r => r.low ? '/' : ''), fillmode:'overlay', fgcolor:INK, size:6, solidity:.25}},
    hovertemplate:'%{x}<br>' + b + ' %{y:.1f} % · %{customdata} cells<extra></extra>'}));
  const annotations = [
    ...rows.filter(r => r.cells < 1).map(r => ({text:'no cells', showarrow:false, xref:'x', yref:'paper', x:r.label, y:.5, font:{size:10,color:GREY}})),
    ...(!rows.length ? [empty(none)] : []),
  ];
  return {data, layout:{barmode:'stack', margin:{l:56,r:18,t:46,b:64}, annotations,
    legend:{font:{size:10}, title:{text:'Behaviour',font:{size:10}}, traceorder:'normal'},
    xaxis:{type:'category', categoryorder:'array', categoryarray:x, automargin:true},
    yaxis:{title:SHARE_AXIS, range:[0,100]}}};
}

/** A column of dots, its median bar and its range line. `summary` is null when the column has none to show. */
export interface Strip {
  label: string; colour: string; points: {y: number; hollow: boolean; text: string}[];
  summary: {median: number; min: number; max: number} | null;
}
/** Where the j-th of k dots sits around its column, with no randomness: evenly spread up to 12 dots, then by the golden
 *  ratio so 400 cells fill the column without stacking. */
export function spread(j: number, k: number) {
  if (k <= 1) return 0;
  return k <= 12 ? -.22 + .44 * j / (k - 1) : ((j * 0.6180339887498949) % 1 - .5) * .44;
}
/** One dot per value in columns, with a thick median bar and a thin range line where the column has a summary. */
export function dotStrip(strips: Strip[], yTitle: string, hoverUnit: string, none: string): Figure {
  const data: Figure['data'] = [];
  strips.forEach((s,i) => {
    if (s.summary) {
      const {median, min, max} = s.summary;
      data.push({type:'scatter', mode:'lines', x:[i,i], y:[min,max], line:{color:INK,width:1.2}, hoverinfo:'skip', showlegend:false, meta:{strip:s.label,mark:'range'}});
      data.push({type:'scatter', mode:'lines', x:[i-.3,i+.3], y:[median,median], line:{color:INK,width:3.5}, showlegend:false,
        meta:{strip:s.label,mark:'median'}, customdata:[[min,max],[min,max]],
        hovertemplate:s.label + '<br>Median %{y:.1f}' + hoverUnit + ' · range %{customdata[0]:.1f} to %{customdata[1]:.1f}<extra></extra>'});
    }
    data.push({type:'scatter', mode:'markers', name:s.label, showlegend:false, meta:{strip:s.label,mark:'points'},
      x:s.points.map((_,j) => i + spread(j,s.points.length)), y:s.points.map(p => p.y), text:s.points.map(p => p.text),
      marker:{size:7, color:s.colour, symbol:s.points.map(p => symbolFor(p.hollow)), line:{color:s.points.map(p => p.hollow ? s.colour : INK), width:s.points.map(p => p.hollow ? 1.6 : .5)}},
      hovertemplate:'%{text}<br>%{y:.1f}' + hoverUnit + '<extra></extra>'});
  });
  return {data, layout:{margin:{l:60,r:18,t:46,b:64}, showlegend:false,
    annotations:!strips.some(s => s.points.length) ? [empty(none)] : [],
    xaxis:{tickmode:'array', tickvals:strips.map((_,i) => i), ticktext:strips.map(s => s.label), range:[-.6,Math.max(strips.length,1)-.4],
      zeroline:false, showgrid:false, automargin:true},
    yaxis:{title:yTitle, zeroline:false}}};
}

/** The note rows: the subtitle, then one line per note under it (a key, the API's notes, what is counted apart), each
 *  on its own line so nothing runs into the next (frame.ts withLensNotes). */
export function frame(figure: Figure, line: string, lines: string[] = []) {
  figure.layout.annotations = [subtitle(line), ...(figure.layout.annotations ?? [])];
  return withLensNotes(figure, lines);
}
/** The card's title row above the note rows. The follow-up withTitle sets the top margin for one note row; a behaviour
 *  figure keeps the room its extra note lines took (P5b titles behaviour cards with this, not with withTitle). */
export function withBehaviourTitle(figure: Figure, text: string): Figure {
  const shifts = (figure.layout.annotations ?? []).filter((a: {yref?: string; y?: number; yanchor?: string}) =>
    a.yref === 'paper' && a.y === 1 && a.yanchor === 'bottom').map((a: {yshift?: number}) => a.yshift ?? 0);
  const lift = Math.max(6, ...shifts) - 6;
  withTitle(figure, text);
  figure.layout.margin = {...figure.layout.margin, t:figure.layout.margin.t + lift};
  return figure;
}
