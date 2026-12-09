// What every behaviour figure shares: Max's B1..B5 colours, percent and point formatting, the median-and-range line,
// the low-sample mark, the stacked 100 % bars and the dot strip. Presentation only: shares arrive 0..1 from the API and
// are drawn in percent (behaviour-dataset.md section 11: "shown in percent; rounding is for display only").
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
/** The legend title of every plot of track behaviours; window plots say "Window behaviour" (section 3.5). */
export const TRACK_LEGEND = 'Track behaviour';
/** A light behaviour colour (B1 yellow) never carries its own hover text: dark text and border on the colour. */
export const hoverOn = (colour: string) => ({bgcolor:colour, bordercolor:INK, font:{color:INK}});

/** A share 0..1 as a percent, for drawing. */
export const percent = (share: number) => share * 100;
/** "1 cell", "2 cells". */
export const plural = (n: number, one: string, many = one + 's') => n + ' ' + (n === 1 ? one : many);
/** A number at one decimal with a true minus sign; a value that rounds to zero carries no sign. */
export function decimal(value: number, signed = false) {
  const text = Math.abs(value).toFixed(1), zero = Number(text) === 0;
  return (zero ? '' : value < 0 ? '−' : signed ? '+' : '') + text;
}
/** Median and range of a share (percent) or of a change (percentage points), in the words of section 11. Fewer than 2
 *  values have no median and no range. */
export function medianLine(s: {n: number; median: number | null; min: number | null; max: number | null}, kind: 'share'|'change', who = 'patients') {
  if (!s.n) return 'No ' + who;
  if (s.n < 2 || s.median === null || s.min === null || s.max === null) return 'n = ' + s.n + ': drawn alone, no median or range';
  // A change is in percentage points, written once after its range; a share in percent after each value.
  const signed = kind === 'change', each = signed ? '' : ' %', unit = signed ? ' percentage points' : ' %';
  return 'Median' + (signed ? ' change ' : ' ') + decimal(percent(s.median), signed) + each + ' · range ' +
    decimal(percent(s.min), signed) + ' to ' + decimal(percent(s.max), signed) + unit + ' · n = ' + s.n;
}
/** The Atlas's own sentence below 3 subjects (ATLAS app/lib/core/compare.ts:449), the only fallback CONTEXT.md allows. */
export const TOO_SMALL = 'A group has fewer than 3 people: shown, but too small to test.';
/** The note a summary carries: the API's whenever it gives one (n = 0 included), else the Atlas sentence for 1 or 2. */
export const summaryNote = (s: {n: number; note: string | null}) => s.note ?? (s.n > 0 && s.n < 3 ? TOO_SMALL : null);
/** One line per distinct note, naming every key that carries it ("D2, D5: A group has fewer than 3 people: ..."). */
export function byNote(entries: [key: string, note: string | null][]): string[] {
  const keys = new Map<string,string[]>();
  for (const [key, note] of entries) if (note) keys.set(note, [...(keys.get(note) ?? []), key]);
  return [...keys].map(([note, named]) => named.join(', ') + ': ' + note);
}
/** "Diagnosis pending: 2 patients counted apart (not a group)". */
export const pendingNote = (n: number | null) =>
  PENDING + ': ' + (n === null ? 'counted apart' : plural(n, 'patient') + ' counted apart') + ' (not a group)';

/** The low-sample mark, the same on every behaviour figure: a dot crossed in ink with an ink outline, distinct from any
 *  shape a plot uses for its own meaning and visible on white even for B1 yellow. Never hollow. */
export const lowKey = (minCells: number) => 'Crossed dot: low sample (< ' + minCells + ' cells)';
export const LOW_LINE = 1.6;
/** The marker of a column of dots of one shape: `-x` and an ink line on the low ones, a thin ink outline on the others. */
export function markWith(shape: 'circle' | 'square', lows: boolean[]) {
  return {symbol:lows.map(l => l ? shape + '-x' : shape), line:{color:INK, width:lows.map(l => l ? LOW_LINE : .5)}};
}
export const hatchKey = (minCells: number) => 'Hatched: low sample (< ' + minCells + ' cells)';
/** The empty-plot message on several lines, so a long condition label stays inside the card. */
export function wrap(text: string, width = 36): string {
  if (text.includes('<br>')) return text.split('<br>').map(part => wrap(part, width)).join('<br>');
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && (last + ' ' + word).length <= width) lines[lines.length - 1] = last + ' ' + word; else lines.push(word);
  }
  return lines.join('<br>');
}

/** Stacked 100 % bars of B1..B5, one bar per row in the given order. A sample's share is `count / cells` (section 11);
 *  a group row's share is the API's `shares` (the mean of its subjects' shares, interface correction after P4), never
 *  recomputed. A row without cells (or without shares) has no bar and says so. A low row is hatched, never dropped. */
export function mixBars(rows: (Pick<MixRow,'counts'|'cells'|'low'|'shares'> & {label: string})[], none: string): Figure {
  const x = rows.map(r => r.label), cellsOf = (r: Pick<MixRow,'cells'>) => r.cells ?? 0;
  const drawn = (r: Pick<MixRow,'cells'|'shares'>) => Array.isArray(r.shares) ? r.shares.length === 5 : cellsOf(r) >= 1;
  const shareOf = (r: Pick<MixRow,'counts'|'cells'|'shares'>, i: number) => Array.isArray(r.shares)
    ? (Number.isFinite(r.shares[i]) ? percent(r.shares[i]) : null)
    : cellsOf(r) >= 1 && Number.isFinite(r.counts?.[i]) ? percent(r.counts![i] / cellsOf(r)) : null;
  const data: Figure['data'] = BEHAVIOURS.map((b,i) => ({type:'bar', name:b, x,
    y:rows.map(r => shareOf(r, i)),
    customdata:rows.map(r => r.counts?.[i] ?? null),
    marker:{color:BEHAVIOUR_COLOURS[b], line:{color:INK,width:.5}, pattern:{shape:rows.map(r => r.low ? '/' : ''), fillmode:'overlay', fgcolor:INK, size:6, solidity:.25}},
    hoverlabel:hoverOn(BEHAVIOUR_COLOURS[b]),
    hovertemplate:rows.some(r => Array.isArray(r.shares))
      ? rows.map(r => Array.isArray(r.shares) ? '%{x}<br>' + b + ' %{y:.1f} % · mean of the patients\' shares<extra></extra>'
        : '%{x}<br>' + b + ' %{y:.1f} % · %{customdata} cells<extra></extra>')
      : '%{x}<br>' + b + ' %{y:.1f} % · %{customdata} cells<extra></extra>'}));
  const annotations = [
    ...rows.filter(r => !drawn(r)).map(r => ({text:'no cells', showarrow:false, xref:'x', yref:'paper', x:r.label, y:.5, font:{size:10,color:GREY}})),
    ...(!rows.length ? [empty(wrap(none))] : []),
  ];
  return {data, layout:{barmode:'stack', margin:{l:56,r:18,t:46,b:64}, annotations,
    legend:{font:{size:10}, title:{text:TRACK_LEGEND,font:{size:10}}, traceorder:'normal'},
    xaxis:{type:'category', categoryorder:'array', categoryarray:x, automargin:true},
    yaxis:{title:SHARE_AXIS, range:[0,100]}}};
}
/** A row is drawn hatched only when it has a bar: a low row without cells shows "no cells" instead. */
export const hatched = (rows: Pick<MixRow,'cells'|'low'>[]) => rows.some(r => r.low && (r.cells ?? 0) >= 1);

/** How a dot strip writes its values: the d3 format and the unit after it. Shares: one decimal and " %"; cell measures:
 *  four significant digits (the workbook's rounding, section 3.6) and no unit. */
export interface StripFormat { format: string; unit: string }
export const SHARE_FORMAT: StripFormat = {format:'.1f', unit:' %'};
export const MEASURE_FORMAT: StripFormat = {format:'.4~g', unit:''};
/** What the bar and the line of a dot strip are, written on every dot strip: never error bars, never an interval. */
export const RANGE_KEY = 'Thick bar: median · thin line: range (min to max)';
/** A column of dots, its median bar and its range line. `summary` is null when the column has none to show. */
export interface Strip {
  label: string; colour: string; points: {y: number; low: boolean; text: string}[];
  summary: {median: number; min: number; max: number; n: number} | null;
}
/** Where the j-th of k dots sits around its column, with no randomness: evenly spread up to 12 dots, then by the golden
 *  ratio so 400 cells fill the column without stacking. */
export function spread(j: number, k: number) {
  if (k <= 1) return 0;
  return k <= 12 ? -.22 + .44 * j / (k - 1) : ((j * 0.6180339887498949) % 1 - .5) * .44;
}
/** One dot per value in columns; where the column has a summary, the range line and the median bar are drawn over the
 *  dots with a white edge, so they stay readable over 400 cells. The range line has no caps. */
export function dotStrip(strips: Strip[], yTitle: string, fmt: StripFormat, none: string): Figure {
  const data: Figure['data'] = [], over: Figure['data'] = [], value = (i: number) => '%{customdata[' + i + ']:' + fmt.format + '}' + fmt.unit;
  strips.forEach((s,i) => {
    const k = s.points.length, dense = k > 60, lows = s.points.map(p => p.low);
    data.push({type:'scatter', mode:'markers', name:s.label, showlegend:false, meta:{strip:s.label,mark:'points'},
      x:s.points.map((_,j) => i + spread(j,k)), y:s.points.map(p => p.y), text:s.points.map(p => p.text),
      marker:{size:dense ? 5 : 7, color:s.colour, opacity:dense ? lows.map(l => l ? 1 : .55) : 1, ...markWith('circle', lows)},
      hoverlabel:hoverOn(s.colour), hovertemplate:'%{text}<br>%{y:' + fmt.format + '}' + fmt.unit + '<extra></extra>'});
    if (!s.summary) return;
    const {median, min, max, n} = s.summary;
    for (const [width, colour] of [[4.5,'#ffffff'],[1.6,INK]] as const)
      over.push({type:'scatter', mode:'lines', x:[i,i], y:[min,max], line:{color:colour,width}, hoverinfo:'skip', showlegend:false,
        meta:{strip:s.label,mark:colour === INK ? 'range' : 'edge'}});
    over.push({type:'scatter', mode:'lines', x:[i-.3,i+.3], y:[median,median], line:{color:'#ffffff',width:7}, hoverinfo:'skip', showlegend:false,
      meta:{strip:s.label,mark:'edge'}});
    over.push({type:'scatter', mode:'lines', x:[i-.3,i+.3], y:[median,median], line:{color:INK,width:3.5}, showlegend:false,
      meta:{strip:s.label,mark:'median'}, customdata:[[median,min,max,n],[median,min,max,n]],
      hovertemplate:s.label + '<br>Median ' + value(0) + ' · range (min to max) ' + value(1) + ' to ' + value(2) + ' · n = %{customdata[3]}<extra></extra>'});
  });
  return {data:[...data, ...over], layout:{margin:{l:60,r:18,t:46,b:64}, showlegend:false, hovermode:'closest',
    annotations:!strips.some(s => s.points.length) ? [empty(wrap(none))] : [],
    xaxis:{tickmode:'array', tickvals:strips.map((_,i) => i), ticktext:strips.map(s => s.label), range:[-.6,Math.max(strips.length,1)-.4],
      zeroline:false, showgrid:false, automargin:true},
    yaxis:{title:yTitle, zeroline:false, automargin:true}}};
}

/** The longest note row, in characters, that stays inside a default card (440 px wide, 10 px notes from the plot's
 *  left edge); a longer note continues on the next row. */
export const NOTE_WIDTH = 70;
const rowsOf = (lines: string[], width = NOTE_WIDTH) => lines.flatMap(line => wrap(line, width).split('<br>'));
/** The note lines under the subtitle, each long one continued on further rows (frame.ts withLensNotes). `width` is
 *  shorter on a figure whose long row labels push the plot's left edge (and so the notes) to the right. */
export const notesUnder = (figure: Figure, lines: string[], width = NOTE_WIDTH) => withLensNotes(figure, rowsOf(lines, width));
/** The note width of a figure with patient or group names as row labels. */
export const NARROW_NOTES = 52;
/** The note rows: the subtitle, then one line per note under it (a key, the API's notes, what is counted apart), each
 *  on its own row so nothing runs into the next; a long subtitle or note continues on the next row. */
export function frame(figure: Figure, line: string, lines: string[] = []) {
  const [first, ...rest] = rowsOf([line]);
  figure.layout.annotations = [subtitle(first), ...(figure.layout.annotations ?? [])];
  return withLensNotes(figure, [...rest, ...rowsOf(lines)]);
}
/** A group's tick label: its name on short lines, then its n. */
export const groupTick = (group: string, n: number | string) => wrap(group, 12) + '<br>n = ' + n;
/** The smallest text a behaviour card draws, in px at 100 % (P5BNEON-7, G7.7): a phone opens a behaviour board at
 *  110 % (canvas/overview.ts behaviourCamera), so every word shows at 11 px or more. */
export const MIN_FONT = 10;
/** The figure with every font, text font and tick font raised to MIN_FONT where it was smaller (a heatmap's cell
 *  labels, the quality line's note, the transition marks). Presentation only: no value changes. */
export function readableFonts(figure: Figure, min = MIN_FONT): Figure {
  const raise = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(raise);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => {
      const font = (k === 'font' || k === 'textfont' || k === 'tickfont') && v && typeof v === 'object' && !Array.isArray(v)
        && typeof (v as {size?: unknown}).size === 'number' && (v as {size: number}).size < min;
      return [k, font ? {...raise(v) as object, size: min} : raise(v)];
    }));
  };
  return {...figure, layout: raise(figure.layout) as Figure['layout'], data: raise(figure.data) as Figure['data']};
}
/** The least card body height (px) that leaves a figure about 140 px of plot under its note rows. Plotly refuses to draw
 *  ("Something went wrong with axis scaling") when the margins leave no plot at all, so P5b sizes a behaviour card to
 *  at least this. */
export const minCardHeight = (figure: Figure, plot = 140) => (figure.layout.margin?.t ?? 0) + (figure.layout.margin?.b ?? 0) + plot;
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
