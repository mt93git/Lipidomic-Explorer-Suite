// The frame every follow-up figure shares: a left title row above the plot, a muted note row under it (left: the test or
// the reason there is none; right: a key), and a centred message when there is nothing to draw. Presentation only.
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
/** The card's title row: room for the title (12 px, ink) and the note row above the plot. */
export function withTitle(figure: Figure, text: string): Figure {
  figure.layout.title = {text, x:0, xref:'paper', xanchor:'left', y:1, yref:'container', yanchor:'top', pad:{t:8}, font:{size:12,color:LEDGER_INK}};
  figure.layout.margin = {...figure.layout.margin, t:52};
  return figure;
}
