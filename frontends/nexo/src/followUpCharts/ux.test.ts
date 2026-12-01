// The follow-up cards' presentation (UX review gate): names, sizes, titles, notes and lenses. No statistic is computed here:
// every number on these figures is the API's (mock answers of the follow-up dataset, P01–P08 at BL, D7, Day 28, Relapse).
import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { volcano } from './volcano';
import { heatmap } from './heatmap';
import { trajectories } from './trajectories';
import { pairedChange, pairedLens, pairsFor } from './pairedChange';
import { chartKinds, chartOptions, chooseFeature, dayNote, entries, figureTitle, lensNotes, patientNote } from './model';
import { withLensNotes, withTitle } from './frame';
import { iconFor } from '../ui/Library/icons';
import { ChartFields } from '../ui/Inspector/FollowUpSection';
import { mockFollowUpChange, mockFollowUpInfo, mockFollowUpTrajectories } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import catalog from '../mock/catalog.json';
import type { Session } from '../api/types';

const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
const info = mockFollowUpInfo(session);
const rows = mockFollowUpChange(info, {level:'class', reference:'BL', test:'t'}).rows;
const feature = chooseFeature(rows);
const points = mockFollowUpTrajectories(info, {level:'class', feature}).points;
const days = info.timepoints.filter(v => v.label !== 'BL').map(v => v.label);
const notes = (figure: {layout: {annotations?: {text: string}[]}}) => (figure.layout.annotations ?? []).map(a => a.text);

it('names the Library entries plainly, like the rest of the catalog, at the standard card width', () => {
  const standard = (catalog.outputs as {id:string;defaultSize:{width:number}}[]).find(e => e.id === 'results_dashboard-plot_pca')!.defaultSize.width;
  expect(entries.map(e => e.label)).toEqual(['Follow-up volcano','Follow-up heatmap','Patient trajectories','Paired change']);
  for (const entry of entries) {
    expect(entry.label.length).toBeLessThanOrEqual(20); // two Library tile lines, the whole inspector title
    expect(entry.description).toMatch(/^[A-Z].*\.$/);
    expect(entry.defaultSize.width).toBe(standard);
  }
  const icons = entries.map(iconFor);
  expect(new Set(icons).size).toBe(chartKinds.length);
  expect(icons.at(-1)).toBe('nx-lollipop');
});

it('gives every card the same left-aligned title row', () => {
  const at = {day:'Day 28', reference:'BL', feature:'PC'};
  expect(chartKinds.map(kind => figureTitle(kind, at))).toEqual(['Day 28 vs BL','Mean change from BL','PC','PC · Day 28 vs BL']);
  const figure = withTitle(heatmap(rows, days, true), 'Mean change from BL');
  expect(figure.layout.title).toMatchObject({text:'Mean change from BL', x:0, xref:'paper', xanchor:'left', font:{size:12}});
  expect(figure.layout.margin.t).toBeGreaterThanOrEqual(48);
});

it('draws the volcano thresholds and says which test and cut-offs colour the points', () => {
  const options = {...chartOptions('volcano', {}), level:'class' as const};
  const figure = volcano(rows, options, true, 'Day 28');
  const lines = figure.layout.shapes;
  expect(lines.filter((s: {x0:number}) => s.x0 === 0.58 || s.x0 === -0.58)).toHaveLength(2);
  expect(lines.find((s: {y0:number}) => s.y0 === -Math.log10(0.05))).toBeTruthy();
  expect(notes(figure)[0]).toBe('Paired t-test · coloured when q ≤ 0.05 and |change| ≥ 0.58');
  expect(volcano(rows, {...options, axis:'p'}, true, 'Day 28').layout.shapes).toHaveLength(2);
  expect(notes(volcano(rows, options, false, 'Day 28'))[0]).toBe('Statistics are off for this design');
  expect(volcano(rows, options, false, 'Day 28').layout.shapes ?? []).toHaveLength(0);
});

it('explains the heatmap dots in the figure and names the colour scale like the other cards', () => {
  const figure = heatmap(rows, days, true, 'wilcoxon');
  expect(notes(figure)[0]).toBe('Wilcoxon signed-rank test · dot: q < 0.05 (BH)');
  expect(figure.data[0].colorbar.title.text).toBe('Mean change<br>(log2)');
  expect(notes(heatmap(rows, days, false))[0]).toBe('Statistics are off for this design');
  expect(notes(heatmap([], days, true))).toContain('No paired results at these visits');
});

it('explains the dashed segment to an undated visit and titles the patient legend', () => {
  const figure = trajectories(info, points, [], 'value', {}, '#141b24');
  expect(notes(figure)).toContain('Dashed: Relapse has no day, drawn after the last dated visit');
  expect(figure.layout.legend.title.text).toBe('Patient');
  // With the mean ± SD entry first, a 'Patient' heading would sit over it: change mode has none.
  expect(trajectories(info, points, rows.filter(r => r.feature === feature), 'change', {}, '#141b24').layout.legend.title).toBeUndefined();
  const dated = {...info, timepoints:info.timepoints.filter(v => v.day !== null)};
  expect(notes(trajectories(dated, points.filter(p => p.timepoint !== 'Relapse'), [], 'value', {}, '#141b24'))).toEqual([]);
  expect(notes(trajectories(info, [], [], 'value', {}, '#141b24'))).toContain('No values for this feature');
});

it('highlights the canvas patient on the paired card instead of ignoring the lens', () => {
  const pairs = pairsFor(points, 'BL', 'Day 28');
  const figure = pairedChange(pairs, rows.find(r => r.feature === feature && r.timepoint === 'Day 28'), true, 't', 'BL', 'Day 28', '#141b24');
  const view = pairedLens(figure, {patient:'P03'}, .3);
  expect(view.caption).toBe('Patient P03 highlighted');
  const lines = view.figure.data.filter(t => t.mode === 'lines');
  expect(lines.find(t => t.y[0] === 'P03')!.opacity).toBe(1);
  expect(lines.filter(t => t.y[0] !== 'P03').every(t => t.opacity === .3)).toBe(true);
  const dots = view.figure.data.filter(t => t.mode === 'markers');
  for (const trace of dots) expect(trace.marker.opacity).toEqual(trace.y.map((p: string) => p === 'P03' ? 1 : .3));
  expect(view.figure.data.map(t => t.x)).toEqual(figure.data.map(t => t.x));
  expect(pairedLens(figure, {}, .3)).toMatchObject({figure, caption:''});
});

it('says on the paired card when the canvas patient has no pair at this visit', () => {
  // A patient missing this visit (or the baseline): every pair stays as drawn and a lens note says why, like the volcano's.
  const figure = pairedChange(pairsFor(points, 'BL', 'Day 28'), rows.find(r => r.feature === feature && r.timepoint === 'Day 28'), true, 't', 'BL', 'Day 28', '#141b24');
  const view = pairedLens(figure, {patient:'P99', day:'Day 28'}, .3);
  expect(view.caption).toBe('');
  expect(view.figure.data).toEqual(figure.data);
  expect(notes(view.figure)).toContain('P99 has no pair at this visit (Patient lens not applied)');
  expect(view.figure.layout.margin.t).toBeGreaterThan(figure.layout.margin.t);
  expect(notes(pairedChange([], undefined, true, 't', 'BL', 'D7', '#141b24'))).toContain('No complete pairs at this visit');
});

it('names the Patient lens like the Day filter note, only on the cards that summarise all patients', () => {
  expect(patientNote).toBe('All patients (Patient lens not applied)');
  const fields = (kind: 'volcano'|'heatmap'|'paired') => renderToStaticMarkup(createElement(ChartFields, {kind, options:chartOptions(kind,{}),
    days, day:'Day 28', inference:true, features:['PC'], feature:'PC', change:() => {}}));
  expect(fields('volcano')).toContain(patientNote);
  expect(fields('heatmap')).toContain(patientNote);
  expect(fields('paired')).not.toContain(patientNote);
});

// Each text row of the title block, in px from the figure's top: the title (container top + pad) and every note row
// anchored on the plot's top edge (paper y = 1, bottom, shifted up). Plotly draws a line of text at 1.3 × its font size.
type Note = {text:string; xref:string; yref:string; y:number; yanchor:string; yshift:number; font:{size:number}};
function titleRows(figure: {layout: {title: {text:string; pad:{t:number}; font:{size:number}}; margin:{t:number}; annotations: Note[]}}) {
  const {title, margin, annotations} = figure.layout;
  const rows = annotations.filter(a => a.yref === 'paper' && a.y === 1 && a.yanchor === 'bottom')
    .map(a => ({text:a.text, top:margin.t - a.yshift - 1.3 * a.font.size, bottom:margin.t - a.yshift}));
  return [{text:title.text, top:title.pad.t, bottom:title.pad.t + 1.3 * title.font.size}, ...rows].sort((a,b) => a.top - b.top);
}
it('sets the canvas lens notes in the figure, each on its own line under the subtitle, never over the title', () => {
  expect(lensNotes('volcano', {day:'D7', patient:'P01'})).toEqual([patientNote]);
  expect(lensNotes('heatmap', {day:'D7', patient:'P01'})).toEqual([patientNote, dayNote]);
  expect(lensNotes('heatmap', {day:'D7'})).toEqual([dayNote]);
  expect(lensNotes('trajectories', {day:'D7', patient:'P01'})).toEqual([]);
  expect(lensNotes('paired', {day:'D7', patient:'P01'})).toEqual([]);
  expect(dayNote).toBe('All days (Day filter not applied)');
  const volcanoFigure = withTitle(volcano(rows, {...chartOptions('volcano', {}), level:'class'}, true, 'D7'), 'D7 vs BL');
  const heatmapFigure = withTitle(heatmap(rows, days, true), 'Mean change from BL');
  for (const [figure, kind] of [[volcanoFigure,'volcano'], [heatmapFigure,'heatmap']] as const) {
    const before = structuredClone(figure);
    const shown = withLensNotes(figure, lensNotes(kind, {day:'D7', patient:'P01'}));
    expect(figure).toEqual(before); // the card's own figure is untouched: the notes are a view of it
    expect(shown.data).toEqual(figure.data);
    expect(shown.layout.title).toEqual(figure.layout.title);
    const rowsShown = titleRows(shown as never);
    // Title first, then the test subtitle, then one line per lens note, all above the plot and none overlapping.
    expect(rowsShown.map(r => r.text)).toEqual([figure.layout.title.text, notes(figure)[0], ...lensNotes(kind, {day:'D7', patient:'P01'})]);
    for (const [i, row] of rowsShown.entries()) {
      expect(row.top).toBeGreaterThanOrEqual(i ? rowsShown[i-1].bottom : 0);
      expect(row.bottom).toBeLessThanOrEqual(shown.layout.margin.t);
    }
    // Sized like the figure's other notes (px in the figure, so they scale with the card), left-aligned in the plot's width.
    const lens = shown.layout.annotations.filter((a: Note) => a.text.endsWith('not applied)'));
    expect(lens.length).toBe(kind === 'heatmap' ? 2 : 1);
    for (const note of lens) expect(note).toMatchObject({xref:'paper', yref:'paper', x:0, xanchor:'left', font:{size:10}});
    // 10 px text is at most ~0.6 em per character: each note fits the plot's width on a standard 440 px card.
    for (const note of lens) expect(note.text.length * 6).toBeLessThan(440 - shown.layout.margin.l - shown.layout.margin.r);
  }
  expect(withLensNotes(heatmapFigure, [])).toBe(heatmapFigure);
});
