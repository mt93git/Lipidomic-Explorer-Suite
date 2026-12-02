// The frame every follow-up figure shares: a left title row above the plot, a muted note row under it (left: the test or
// the reason there is none; right: a key), the canvas lens notes under that, and a centred message when there is nothing
// to draw. Presentation only.
import { LEDGER_GREY, LEDGER_INK } from '../ledger/model';
import type { Figure } from '../editor/applyEditor';

const note = (text: string, side: 'left'|'right') => ({text, showarrow:false, xref:'paper', yref:'paper', x:side === 'left' ? 0 : 1, y:1,
  xanchor:side, yanchor:'bottom', yshift:6, font:{size:10,color:LEDGER_GREY}});
/** The muted line under the title, at the plot's left edge. */
export const subtitle = (text: string) => note(text,'left');
/** A key at the right of the note row (what a dot or a dashed line means). */
export const key = (text: string) => note(text,'right');
/** Shown in the middle of an empty plot. */
export const empty = (text: string) => ({text, showarrow:false, xref:'paper', yref:'paper', x:.5, y:.5, font:{size:12,color:LEDGER_GREY}});
/** One note line: 10 px text at Plotly's 1.3 line height, with a pixel to spare. */
const NOTE_ROW = 14;
/** The canvas lens notes, each on its own line between the subtitle and the plot: the top margin grows by one line per
 *  note and the note row (subtitle, key) moves up by as much, so nothing reaches the title. A view of the figure. */
export function withLensNotes(figure: Figure, notes: string[]): Figure {
  if (!notes.length) return figure;
  const lift = NOTE_ROW * notes.length, margin = figure.layout.margin ?? {};
  const rows = (figure.layout.annotations ?? []).map((a: {y?:number; yref?:string; yanchor?:string; yshift?:number}) =>
    a.yref === 'paper' && a.y === 1 && a.yanchor === 'bottom' ? {...a, yshift:(a.yshift ?? 0) + lift} : a);
  return {...figure, layout:{...figure.layout, margin:{...margin, t:(margin.t ?? 0) + lift},
    annotations:[...rows, ...notes.map((text,i) => ({...note(text,'left'), yshift:6 + NOTE_ROW * (notes.length - 1 - i)}))]}};
}
/** The card's title row: room for the title (12 px, ink) and the note row above the plot. */
export function withTitle(figure: Figure, text: string): Figure {
  figure.layout.title = {text, x:0, xref:'paper', xanchor:'left', y:1, yref:'container', yanchor:'top', pad:{t:8}, font:{size:12,color:LEDGER_INK}};
  figure.layout.margin = {...figure.layout.margin, t:52};
  return figure;
}
