// Switches between behaviours: small 5x5 matrices of window transitions, one per draw (behaviour-dataset.md sections 3.5
// and 11, "Transitions"). Row shares `count / row sum` for a `from` row whose sum is above 0; a row summing to 0 has "no
// windows", never shares of 0; a `missing` item says why, never zeros. These are window behaviours, not track behaviours,
// and every plot says so with the window settings.
import type { Figure } from '../editor/applyEditor';
import { withLensNotes, empty, subtitle } from '../followUpCharts/frame';
import { HEAT_PRESETS } from '../ui/PlotEditor/heatPresets';
import { GREY, INK } from './style';
import { BEHAVIOURS, type BehaviourDay, type TransitionItem, type TransitionsAnswer, type WindowSettings } from './types';

const SETTINGS_WORDS = 'the movies of this draw were analysed with other (or unknown) window settings';
const REASONS: Record<string,string> = {
  window_settings_unknown: SETTINGS_WORDS, window_settings_differ: SETTINGS_WORDS,
  transitions_bad_state: 'a window state outside B1..B5', transitions_no_windows: 'no windows in this sample',
};
/** Why a `missing` item has no matrix, in words; an unknown reason code is shown as given. */
export const missingText = (reason: string | null) =>
  'Not available' + (reason && REASONS[reason] ? ': ' + REASONS[reason] : reason ? ' (' + reason + ')' : '');
export const NO_DRAW = 'No draw at this visit';
/** The note every transitions plot carries (section 3.5). */
export const windowNote = (s: WindowSettings) => 'Window behaviours, not track behaviours · ' +
  (s.windowFrames ? s.windowFrames + '-frame windows' : 'window length unknown') + ' · smoothing ' + s.smoothing;

/** Row shares in percent; null for a `from` row with no windows. */
export function rowShares(counts: number[][]) {
  return BEHAVIOURS.map((_,r) => {
    const row = counts[r] ?? [], sum = row.reduce((a,b) => a + (Number.isFinite(b) ? b : 0), 0);
    return BEHAVIOURS.map((__,c) => sum > 0 && Number.isFinite(row[c]) ? row[c] / sum * 100 : null);
  });
}
// Short lines inside a small panel.
function wrap(text: string, width: number) {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && (last + ' ' + word).length <= width) lines[lines.length - 1] = last + ' ' + word; else lines.push(word);
  }
  return lines.join('<br>');
}

/** A panel: its title and the item drawn, or null for a visit without a draw. */
export interface Panel { title: string; item: TransitionItem | null }
const scale = HEAT_PRESETS.find(p => p.id === 'cividis')!.stops;
export function matrixPanels(panels: Panel[], settings: WindowSettings, extra: string[] = [], none = 'No transitions to show'): Figure {
  const k = panels.length, gap = .07, width = k ? (1 - gap * (k - 1)) / k : 1;
  const data: Figure['data'] = [], annotations: Figure['data'] = [subtitle(windowNote(settings))];
  const layout: Figure['layout'] = {margin:{l:52,r:18,t:46,b:52}, coloraxis:{cmin:0, cmax:100,
    colorscale:scale.map((c,i) => [i/2,c]), colorbar:{title:{text:'Row share (%)'},thickness:12}}};
  panels.forEach((panel,i) => {
    const s = i ? String(i + 1) : '', x0 = i * (width + gap), centre = x0 + width / 2, item = panel.item;
    const drawn = item?.status === 'ok' && Array.isArray(item.counts);
    layout['xaxis' + s] = {domain:[x0, x0 + width], anchor:'y' + s, type:'category', categoryorder:'array', categoryarray:[...BEHAVIOURS],
      title:{text:'To',font:{size:10}}, tickfont:{size:9}, visible:drawn};
    layout['yaxis' + s] = {domain:[0,.86], anchor:'x' + s, type:'category', categoryorder:'array', categoryarray:[...BEHAVIOURS],
      autorange:'reversed', showticklabels:!i, title:i ? '' : {text:'From',font:{size:10}}, tickfont:{size:9}, visible:drawn};
    annotations.push({text:panel.title, showarrow:false, xref:'paper', yref:'paper', x:centre, y:.88, xanchor:'center', yanchor:'bottom', font:{size:11,color:INK}});
    if (!drawn) {
      const text = !item ? NO_DRAW : missingText(item.reason);
      annotations.push({text:'missing<br>' + wrap(text, Math.max(10, Math.round(44 * width))), showarrow:false, xref:'paper', yref:'paper', x:centre, y:.43, font:{size:9,color:GREY}});
      return;
    }
    const counts = item.counts!, z = rowShares(counts);
    data.push({type:'heatmap', xaxis:'x' + s, yaxis:'y' + s, x:[...BEHAVIOURS], y:[...BEHAVIOURS], z, coloraxis:'coloraxis',
      xgap:1, ygap:1, hoverongaps:false, customdata:BEHAVIOURS.map((_,r) => BEHAVIOURS.map((__,c) => counts[r]?.[c] ?? null)),
      hovertemplate:'%{y} → %{x}<br>%{z:.1f} % of the row · %{customdata} windows<extra>' + panel.title + '</extra>'});
    z.forEach((row,r) => { if (row.every(v => v === null)) annotations.push({text:'no windows', showarrow:false, xref:'x' + s, yref:'y' + s,
      x:'B3', y:BEHAVIOURS[r], font:{size:9,color:GREY}}); });
  });
  if (!k) annotations.push(empty(none));
  return withLensNotes({data, layout:{...layout, annotations}}, extra);
}

/** Level 3: one matrix per numbered day of one patient, in day order; a day without a draw and a `missing` item are
 *  shown as missing; undated draws are never on the day axis and are counted apart. */
export function switchesByVisit(answer: TransitionsAnswer, days: BehaviourDay[], settings: WindowSettings): Figure {
  const dated = answer.items.filter(i => i.day !== null), undated = answer.items.length - dated.length;
  const visits = [...days].sort((a,b) => a.day - b.day);
  const panels: Panel[] = visits.flatMap((v): Panel[] => {
    const items = dated.filter(i => i.day === v.day);
    return items.length ? items.map((item,j) => ({title:v.label + (items.length > 1 ? ' (' + (j + 1) + ')' : ''), item})) : [{title:v.label, item:null}];
  });
  for (const item of dated) if (!visits.some(v => v.day === item.day)) panels.push({title:'D' + item.day, item});
  return matrixPanels(panels, settings, undated ? [undated + ' undated draw' + (undated > 1 ? 's are' : ' is') + ' not on the day axis'] : []);
}

/** Level 1: the switches in one draw's video. */
export function switchesInVideo(item: TransitionItem | undefined, settings: WindowSettings, title = 'Switches'): Figure {
  return matrixPanels(item ? [{title, item}] : [], settings, [], 'No transitions for this draw');
}
