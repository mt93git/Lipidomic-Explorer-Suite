// Switches between behaviours: small 5x5 matrices of window transitions, one per draw or per group
// (behaviour-dataset.md sections 3.5 and 11, "Transitions"). Row shares `count / row sum` for a `from` row whose sum is
// above 0; a row summing to 0 has "no windows", never shares of 0; a `missing` item says why, never zeros. These are
// window behaviours, not track behaviours, and every plot says so with the window settings.
import type { Figure } from '../editor/applyEditor';
import { empty, subtitle } from '../followUpCharts/frame';
import { HEAT_PRESETS } from '../ui/PlotEditor/heatPresets';
import { GREY, INK, PENDING, byNote, notesUnder, pendingNote, plural, summaryNote, wrap } from './style';
import { visitStatusText } from './drawReasons';
import { dayAxis } from './visits';
import { BEHAVIOURS, type BehaviourDay, type GroupTransitionsAnswer, type TransitionItem, type TransitionsAnswer,
  type WindowSettings } from './types';

const SETTINGS_WORDS = 'the movies of this draw were analysed with other (or unknown) window settings';
const REASONS: Record<string,string> = {
  window_settings_unknown: SETTINGS_WORDS, window_settings_differ: SETTINGS_WORDS,
  transitions_bad_state: 'a window state outside B1..B5', transitions_no_windows: 'no windows in this sample',
};
/** Why a `missing` item has no matrix, in words; an unknown reason code is shown as given. */
export const missingText = (reason: string | null) =>
  'Not available' + (reason && REASONS[reason] ? ': ' + REASONS[reason] : reason ? ' (' + reason + ')' : '');
export const NO_DRAW = 'No draw at this visit';
/** The axis words of every transitions plot: window behaviours, never the track behaviour of the other plots. */
export const WINDOW_FROM = 'Window behaviour: from', WINDOW_TO = 'to';
/** The note every transitions plot carries (section 3.5): what is drawn, then the window settings on the next row. */
export const WINDOW_SUBTITLE = 'Window behaviours, not track behaviours';
export const windowSettings = (s: WindowSettings) =>
  (s.windowFrames ? s.windowFrames + '-frame windows' : 'window length unknown') + ' · smoothing ' + s.smoothing;
export const windowNote = (s: WindowSettings) => WINDOW_SUBTITLE + ' · ' + windowSettings(s);

/** Row shares in percent; null for a `from` row with no windows. */
export function rowShares(counts: number[][]) {
  return BEHAVIOURS.map((_,r) => {
    const row = counts[r] ?? [], sum = row.reduce((a,b) => a + (Number.isFinite(b) ? b : 0), 0);
    return BEHAVIOURS.map((__,c) => sum > 0 && Number.isFinite(row[c]) ? row[c] / sum * 100 : null);
  });
}

/** A drawn matrix: the cells in percent (null: no windows in that row), the hover's customdata and template. */
export interface Matrix { z: (number | null)[][]; customdata: unknown[][]; hovertemplate: string;
  /** What an all-empty row says instead of "no windows" (a group row whose patients are too few for a median). */
  rowMarks?: (string | null)[];
  /** Cells observed in one patient only (a group matrix, CANDASTRA-9): that patient's share in percent, null elsewhere,
   *  drawn over the matrix and marked "n = 1", never as a median. */
  alone?: (number | null)[][] }
/** A panel: its title and its matrix, or why it has none (`mark` inside the panel, `why` as a note row when given). */
export interface Panel { title: string; matrix: Matrix | null; why: string; mark?: string }
const scale = HEAT_PRESETS.find(p => p.id === 'cividis')!.stops;
/** Panels per row: beyond 6 the matrices wrap to further rows, so up to 16 days (and more) keep a readable width. */
export const PER_ROW = 6;
const round = (v: number) => Math.max(0, Math.round(v * 1e6) / 1e6);
/** Lay the panels out in rows of at most PER_ROW, every domain inside [0, 1] and increasing. The first drawn panel of
 *  each row carries the From labels; a panel too narrow for its reason says "missing" and the reason goes to a note. */
export function matrixPanels(panels: Panel[], settings: WindowSettings, extra: string[] = [], none = 'No transitions to show',
  titlesBelow = false): Figure {
  const k = panels.length, cols = Math.max(1, Math.min(k, PER_ROW)), rows = Math.max(1, Math.ceil(k / cols));
  const hgap = cols > 1 ? Math.min(.07, .3 / (cols - 1)) : 0, width = (1 - hgap * (cols - 1)) / cols;
  // Characters that fit across one panel (9-11 px text on a default card's ~300 px of matrices).
  const chars = Math.round(56 * width), titles = panels.map(p => wrap(p.title, Math.max(8, chars)));
  const titleLines = Math.max(1, ...titles.map(t => t.split('<br>').length));
  // Room above each row of matrices for its titles (about 14 px a line on a default card), and under it for the ticks.
  let titleRoom = titlesBelow ? .02 : .02 + .09 * titleLines, vgap = rows > 1 ? titleRoom + .12 : 0;
  // A long follow-up (many rows of panels) shares out at most 60 % of the height as gaps, so a domain never reverses.
  const gaps = titleRoom + vgap * (rows - 1);
  if (gaps > .6) { titleRoom *= .6 / gaps; vgap *= .6 / gaps; }
  const height = (1 - titleRoom - vgap * (rows - 1)) / rows, narrow = chars < 10;
  const data: Figure['data'] = [], annotations: Figure['data'] = [subtitle(WINDOW_SUBTITLE)], untold: [string, string][] = [];
  const layout: Figure['layout'] = {margin:{l:52,r:18,t:46,b:52}, coloraxis:{cmin:0, cmax:100,
    colorscale:scale.map((c,i) => [i/2,c]), colorbar:{title:{text:'Row share (%)'},thickness:12}}};
  const labelled = new Set<number>();
  for (let r = 0; r < rows; r++) {
    const first = panels.findIndex((p,i) => Math.floor(i / cols) === r && p.matrix);
    if (first >= 0) labelled.add(first);
  }
  panels.forEach((panel,i) => {
    const s = i ? String(i + 1) : '', row = Math.floor(i / cols), col = i % cols;
    const x0 = round(col * (width + hgap)), centre = round(x0 + width / 2), top = round(1 - titleRoom - row * (height + vgap)), y0 = round(top - height);
    const drawn = !!panel.matrix, label = labelled.has(i), bottom = row === rows - 1 || i + cols >= k;
    layout['xaxis' + s] = {domain:[x0, Math.min(1, round(x0 + width))], anchor:'y' + s, type:'category', categoryorder:'array', categoryarray:[...BEHAVIOURS],
      title:titlesBelow ? {text:titles[i],font:{size:10,color:INK}} : bottom ? {text:WINDOW_TO,font:{size:10}} : '', tickfont:{size:9},
      visible:drawn || titlesBelow, showticklabels:drawn && bottom, showgrid:false, zeroline:false, showline:false, ticks:'', automargin:true};
    layout['yaxis' + s] = {domain:[y0, top], anchor:'x' + s, type:'category', categoryorder:'array', categoryarray:[...BEHAVIOURS],
      autorange:'reversed', showticklabels:label, title:label ? {text:rows > 1 ? 'from' : WINDOW_FROM,font:{size:10}} : '', tickfont:{size:9}, visible:drawn};
    if (!titlesBelow) annotations.push({text:titles[i], showarrow:false, xref:'paper', yref:'paper', x:centre, y:top + .01,
      xanchor:'center', yanchor:'bottom', font:{size:narrow ? 10 : 11,color:INK}});
    if (!panel.matrix) {
      // Inside the panel only the word; the reason is a note row, never text spilling into the next panel.
      // Left of centre when the next panel's From labels reach into this one.
      const shifted = labelled.has(i + 1) && col < cols - 1 ? round(x0 + width * .3) : centre;
      annotations.push({text:panel.mark ?? 'missing', showarrow:false, xref:'paper', yref:'paper', x:shifted, y:(y0 + top) / 2, font:{size:9,color:GREY}});
      if (panel.why) untold.push([panel.title.replaceAll('<br>',' '), (panel.mark ?? 'missing') + ' · ' + panel.why]);
      return;
    }
    const {z, customdata, hovertemplate, rowMarks, alone} = panel.matrix;
    data.push({type:'heatmap', xaxis:'x' + s, yaxis:'y' + s, x:[...BEHAVIOURS], y:[...BEHAVIOURS], z, coloraxis:'coloraxis',
      xgap:1, ygap:1, hoverongaps:false, customdata, hovertemplate:hovertemplate + '<extra>' + panel.title.replaceAll('<br>',' ') + '</extra>'});
    if (alone?.some(row => row.some(v => v !== null))) data.push({type:'heatmap', name:ONE_PATIENT, xaxis:'x' + s, yaxis:'y' + s, x:[...BEHAVIOURS],
      y:[...BEHAVIOURS], z:alone, coloraxis:'coloraxis', xgap:1, ygap:1, hoverongaps:false,
      text:alone.map(row => row.map(v => v === null ? '' : 'n = 1')), texttemplate:'%{text}', textfont:{size:9},
      hovertemplate:'%{y} → %{x}<br>one patient: %{z:.1f} % of the row · no median or range<extra>' + panel.title.replaceAll('<br>',' ') + '</extra>'});
    z.forEach((cells,r) => { if (cells.every((v,c) => v === null && (alone?.[r]?.[c] ?? null) === null)) annotations.push({text:rowMarks?.[r] ?? (narrow ? '∅' : 'no windows'), showarrow:false,
      xref:'x' + s, yref:'y' + s, x:'B3', y:BEHAVIOURS[r], font:{size:9,color:GREY}}); });
  });
  const notes = [windowSettings(settings), ...byNote(untold),
    ...(narrow && panels.some(p => p.matrix?.z.some(row => row.every(v => v === null))) ? ['∅: a row with no windows'] : [])];
  if (!k) annotations.push(empty(wrap(none)));
  return notesUnder({data, layout:{...layout, annotations}}, [...notes, ...extra]);
}

/** One draw's matrix of row shares, or why it has none. */
export function drawPanel(title: string, item: TransitionItem | null): Panel {
  if (!item || item.status !== 'ok' || !Array.isArray(item.counts)) return {title, matrix:null, why:!item ? NO_DRAW : missingText(item.reason)};
  const counts = item.counts;
  return {title, why:'', matrix:{z:rowShares(counts), customdata:BEHAVIOURS.map((_,r) => BEHAVIOURS.map((__,c) => counts[r]?.[c] ?? null)),
    hovertemplate:'%{y} → %{x}<br>%{z:.1f} % of the row · %{customdata} window transitions'}};
}

/** A numbered day of the patient as the summary's draw list has it: its draw's status and loss codes (`code` or
 *  `code:n`), so a day whose draw was withheld or exported nothing says "no behaviour" with its reason. */
export interface VisitDraw { day: number; status: string; reasons?: string[] }
/** Level 3: one matrix per numbered day of one patient, in day order; a day without a draw and a `missing` item are
 *  shown as missing, a day whose draw has no behaviour (withheld, nothing) as "no behaviour" with its reason; undated
 *  draws are never on the day axis and are counted apart. */
export function switchesByVisit(answer: TransitionsAnswer, days: BehaviourDay[], settings: WindowSettings, draws: VisitDraw[] = []): Figure {
  const dated = answer.items.filter(i => i.day !== null), undated = answer.items.length - dated.length;
  const visits = dayAxis(days, dated.map(i => i.day!));
  const withoutItem = (label: string, day: number): Panel => {
    const draw = draws.find(d => d.day === day);
    if (!draw) return drawPanel(label, null);
    if (draw.status === 'exported') return {title:label, matrix:null, why:'no sample in this condition'};
    const text = visitStatusText({status:draw.status as 'withheld' | 'nothing', reasons:draw.reasons});
    return {title:label, matrix:null, mark:text.mark, why:text.why ?? 'no behaviour'};
  };
  const panels: Panel[] = visits.flatMap((v): Panel[] => {
    const items = dated.filter(i => i.day === v.day);
    return items.length ? items.map((item,j) => drawPanel(v.label + (items.length > 1 ? ' (' + (j + 1) + ')' : ''), item)) : [withoutItem(v.label, v.day)];
  });
  return matrixPanels(panels, settings, undated ? [plural(undated, 'undated draw') + (undated > 1 ? ' are' : ' is') + ' not on the day axis'] : []);
}

/** Level 1: the switches in one draw's video. */
export function switchesInVideo(item: TransitionItem | undefined, settings: WindowSettings, title = 'Switches'): Figure {
  return matrixPanels(item ? [drawPanel(title, item)] : [], settings, [], 'No transitions for this draw');
}

/** What a group matrix shows where the API has no median: fewer than 2 patients (section 11), never 0 %. */
export const NOT_ENOUGH = 'not enough data';
/** The layer of a group matrix that draws a cell observed in one patient: that share alone (CANDASTRA-9). */
export const ONE_PATIENT = 'One patient';
export const ONE_PATIENT_NOTE = '"n = 1": one patient: their share alone, no median or range';
/** Level 2: one matrix per group, each cell the API's median of the patients' row shares (one draw per patient, the
 *  first with the condition), its range on hover; a cell observed in one patient (its `values` hold that one share)
 *  draws that share alone, marked "n = 1", never as a median (CANDASTRA-9); a cell with no patient stays empty; a cell
 *  whose median is null without its values (an older answer) stays empty and a group with nothing to draw says "not
 *  enough data", never 0 %; samples without transitions are counted apart, never as
 *  zeros; the API's note per group, else the Atlas sentence below 3 patients; Diagnosis pending is never a panel and
 *  its patients are counted apart (`pending`: their number, from the group mix, since this route leaves them out). */
export function switchesByGroup(answer: GroupTransitionsAnswer, groups: string[], settings: WindowSettings, condition: string,
  pending?: number | null): Figure {
  const byKey = new Map(answer.groups.map(g => [g.key, g]));
  const order = [...new Set([...groups, ...answer.groups.map(g => g.key)])].filter(g => g !== PENDING);
  const pc = (v: number | null | undefined) => v === null || v === undefined || !Number.isFinite(v) ? null : v * 100;
  let thin = false, single1 = false;
  const panels = order.map((group): Panel => {
    const g = byKey.get(group), title = group + '<br>n = ' + (g?.n ?? 0);
    if (!g || !g.n || g.cells.every(row => row.every(c => c === null))) return {title, matrix:null, why:'', mark:'no patient'};
    const median = (r: number, c: number) => pc(g.cells[r]?.[c]?.median);
    // One patient's share: the cell's own n is 1 (or its values hold one share) and the API gives no median.
    const single = (r: number, c: number) => { const cell = g.cells[r]?.[c];
      return cell && median(r, c) === null && Array.isArray(cell.values) && cell.values.length === 1 && (cell.n ?? 1) === 1 ? pc(cell.values[0]) : null; };
    const alone = BEHAVIOURS.map((_,r) => BEHAVIOURS.map((__,c) => single(r, c)));
    if (BEHAVIOURS.every((_,r) => BEHAVIOURS.every((__,c) => median(r, c) === null && alone[r][c] === null)))
      return {title, matrix:null, mark:NOT_ENOUGH, why:g.n === 1 ? 'one patient, no median or range' : 'no median or range'};
    thin ||= g.cells.some((row,r) => row?.some((c,j) => c !== null && pc(c.median) === null && alone[r][j] === null));
    single1 ||= alone.some(row => row.some(v => v !== null));
    return {title, why:'', matrix:{z:BEHAVIOURS.map((_,r) => BEHAVIOURS.map((__,c) => median(r, c))), alone,
      customdata:BEHAVIOURS.map((_,r) => BEHAVIOURS.map((__,c) => { const cell = g.cells[r]?.[c], lo = pc(cell?.min), hi = pc(cell?.max);
        return cell && cell.median !== null && lo !== null && hi !== null ? [lo, hi] : null; })),
      rowMarks:BEHAVIOURS.map((_,r) => g.cells[r]?.some(c => c !== null) ? NOT_ENOUGH : null),
      hovertemplate:'%{y} → %{x}<br>median %{z:.1f} % of the row · range (min to max) %{customdata[0]:.1f} to %{customdata[1]:.1f} %'}};
  });
  const missing = order.flatMap(group => { const g = byKey.get(group); return g?.missing ? [group + ' ' + g.missing] : []; });
  const lines = byNote(order.map(group => { const g = byKey.get(group); return [group, g ? summaryNote(g) : null]; }));
  const pendingN = pending ?? byKey.get(PENDING)?.n ?? 0;
  return matrixPanels(panels, settings, ['Rows from, columns to · median of row shares (first draw with ' + condition + ')',
    ...(single1 ? [ONE_PATIENT_NOTE] : []), ...(thin ? ['Empty cell: fewer than 2 patients have that row, no median'] : []),
    ...(missing.length ? ['Samples without transitions, counted apart: ' + missing.join(', ')] : []), ...lines,
    ...(pendingN ? [pendingNote(pendingN)] : [])], 'No group has transitions in ' + condition, true);
}
