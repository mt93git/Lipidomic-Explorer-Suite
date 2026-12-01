// The follow-up volcano's scale, threshold lines, labels and hover text. Presentation only: every number drawn or shown is
// the API's (a synthetic answer shaped like the real nexo-api on tests/dual-ui/fixtures/followup-synthetic.xlsx, and the
// mock follow-up dataset); the figure only chooses ranges, which lines to draw and how to print the values.
import { expect, it } from 'vitest';
import { volcano } from './volcano';
import { labelBox, overlaps, PLOT_AREA, readable, shortLabel } from './labels';
import { chartOptions, changeCsv } from './model';
import { mockFollowUpChange, mockFollowUpInfo } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import type { ChangeRow } from '../api/followUp';
import type { Session } from '../api/types';

const row = (feature: string, meanChange: number, p: number, q: number): ChangeRow =>
  ({feature, class:'GP', timepoint:'D7', day:7, nPairs:7, meanChange, sd:0.01, p, q});
// Tiny paired changes, nothing near the default cut-offs (|change| ≥ 0.58, q ≤ 0.05): what the real API answers on the
// synthetic follow-up workbook at D7 vs D0. Most q values tie, so most points share one height.
const tiny: ChangeRow[] = [
  row('PE(18:0_22:6)+H', 0.0120114551307943, 0.00310775467284371, 0.0932326401853114),
  row('LPC(20:4)+AcO', 0.00967033968199717, 0.0415336288726692, 0.623004433090038),
  row('SM(d18:1/20:0)+H', 0.00873660152231334, 0.0964788161072699, 0.746031344722193),
  row('PE(16:0_18:2)+H', 0.00748570125357923, 0.21996275697211, 0.746031344722193),
  row('Cer(d18:1/20:0)+ H', 0.00712919900856944, 0.208755915398607, 0.746031344722193),
  row('PE(16:0_18:1)+H', 0.00592077127505622, 0.167620634611275, 0.746031344722193),
  row('LPC(18:1)+AcO', 0.00391526550321635, 0.223809403416658, 0.746031344722193),
  row('TAG(16:0_18:1_18:2)+NH4', 0.00366374521576723, 0.184403018395363, 0.746031344722193),
  row('PC(18:0_20:4)+AcO', -0.00412214621339201, 0.31447282103914, 0.796122416502541),
  row('PC(16:0_18:1)+AcO', -0.00187421034401231, 0.40311447026377, 0.84125100912741),
  row('SM(d18:1/16:0)+H', 0.00102145221001201, 0.61188215099601, 0.912003366511174),
  row('TAG(48:0)+NH4', -0.000823112040441, 0.88112440913317, 1),
  row('Cer(d18:1/24:0)+H', -0.00694013220145, 0.29810044710031, 0.796122416502541),
  row('LPC(16:0)+AcO', 0.000412340012, 0.97113004201, 1),
];
const options = chartOptions('volcano', {});
type Label = {x:number; y:number; ax:number; ay:number; text:string; hovertext?:string; xref:string; yref:string};
type Shape = {x0:number; x1:number; y0:number; y1:number; xref:string; yref:string};
const labelsOf = (figure: ReturnType<typeof volcano>): Label[] => figure.layout.annotations.filter((a: Label) => a.xref === 'x' && a.yref === 'y');
const subtitleOf = (figure: ReturnType<typeof volcano>): string => figure.layout.annotations[0].text;
/** The label boxes in the plot's pixels, through the figure's own ranges (the way labels.ts placed them). */
function boxes(figure: ReturnType<typeof volcano>) {
  const [x0, x1] = figure.layout.xaxis.range, [y0, y1] = figure.layout.yaxis.range;
  return labelsOf(figure).map(l => labelBox({x:(l.x - x0) / (x1 - x0) * PLOT_AREA.width, y:PLOT_AREA.height - (l.y - y0) / (y1 - y0) * PLOT_AREA.height,
    text:l.text}, {dx:l.ax, dy:l.ay}));
}
/** Every threshold line lies inside the plotted ranges. */
function inside(figure: ReturnType<typeof volcano>) {
  const [x0, x1] = figure.layout.xaxis.range, [y0, y1] = figure.layout.yaxis.range;
  for (const s of figure.layout.shapes as Shape[]) {
    if (s.xref === 'x') for (const x of [s.x0, s.x1]) { expect(x).toBeGreaterThan(x0); expect(x).toBeLessThan(x1); }
    if (s.yref === 'y') for (const y of [s.y0, s.y1]) { expect(y).toBeGreaterThan(y0); expect(y).toBeLessThan(y1); }
  }
}

it('fits the axes to tiny changes instead of stretching them out to the |change| threshold', () => {
  const figure = volcano(tiny, options, true, 'D7');
  const [x0, x1] = figure.layout.xaxis.range, widest = Math.max(...tiny.map(r => Math.abs(r.meanChange!)));
  expect(x0).toBe(-x1); // symmetric around no change
  expect(x1).toBeGreaterThanOrEqual(widest * 1.1);
  expect(x1).toBeLessThanOrEqual(widest * 1.2); // the points spread across the plot, not stacked on x = 0
  const [y0, y1] = figure.layout.yaxis.range, highest = -Math.log10(0.0932326401853114);
  expect(y0).toBe(0);
  expect(y1).toBeGreaterThan(highest);
  expect(y1).toBeLessThanOrEqual(highest * 1.15);
  // A handful of near-zero changes still get a span to sit in; a lone zero does not make an empty range.
  const zero = volcano([row('PC 34:1', 0, 0.5, 1)], options, true, 'D7').layout.xaxis.range;
  expect(zero[1]).toBeGreaterThan(0);
  expect(zero[0]).toBe(-zero[1]);
});

it('draws no threshold line outside the data and says which cut-off no feature reaches', () => {
  const figure = volcano(tiny, options, true, 'D7');
  expect(figure.layout.shapes).toHaveLength(0); // no dashed box along the plot edges
  expect(subtitleOf(figure)).toBe('Paired t-test · no feature reaches q ≤ 0.05 or |change| ≥ 0.58');
  // Only the |change| cut-off out of reach: the q line stays, the note names the change.
  const strong = tiny.map((r, i) => ({...r, q:i < 2 ? 0.01 : r.q}));
  const onlyChange = volcano(strong, options, true, 'D7');
  expect(onlyChange.layout.shapes).toHaveLength(1);
  expect(onlyChange.layout.shapes[0].y0).toBe(-Math.log10(0.05));
  inside(onlyChange);
  expect(subtitleOf(onlyChange)).toBe('Paired t-test · no feature reaches |change| ≥ 0.58');
  // Only the q cut-off out of reach: both |change| lines stay, the note names q.
  const wide = tiny.map((r, i) => ({...r, meanChange:i === 0 ? 1.4 : i === 1 ? -0.9 : r.meanChange}));
  const onlyQ = volcano(wide, options, true, 'D7');
  expect((onlyQ.layout.shapes as Shape[]).map(s => s.x0)).toEqual([-0.58, 0.58]);
  inside(onlyQ);
  expect(subtitleOf(volcano(wide, {...options, test:'wilcoxon'}, true, 'D7'))).toBe('Wilcoxon signed-rank test · no feature reaches q ≤ 0.05');
  // The p axis has no q line, but the note still says why nothing is coloured.
  expect(volcano(wide, {...options, axis:'p'}, true, 'D7').layout.shapes).toHaveLength(2);
  // Nothing to draw: the empty message, no note.
  expect(subtitleOf(volcano([], options, true, 'D7'))).toBe('Paired t-test · coloured when q ≤ 0.05 and |change| ≥ 0.58');
});

it('labels at most the top three when nothing is highlighted, never overprinting, with long names shortened', () => {
  const figure = volcano(tiny, options, true, 'D7');
  const labels = labelsOf(figure);
  expect(labels.length).toBeGreaterThan(0);
  expect(labels.length).toBeLessThanOrEqual(3);
  const top = ['PE(18:0_22:6)+H', 'LPC(20:4)+AcO', 'SM(d18:1/20:0)+H'];
  for (const label of labels) expect(top).toContain(label.hovertext ?? label.text);
  expect(labels[0].text).toBe('PE(18:0_22:6)+H');
  const drawn = boxes(figure);
  for (const [i, a] of drawn.entries()) {
    for (const b of drawn.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    expect(a.left).toBeGreaterThanOrEqual(0); expect(a.right).toBeLessThanOrEqual(PLOT_AREA.width);
    expect(a.top).toBeGreaterThanOrEqual(0); expect(a.bottom).toBeLessThanOrEqual(PLOT_AREA.height);
  }
  // A long lipid name: an ellipsis on the plot, the whole name on hover.
  const long = volcano([row('TAG(16:0_18:1_18:2)+NH4', 0.01, 0.001, 0.09), ...tiny.slice(1)], options, true, 'D7');
  const first = labelsOf(long)[0];
  expect(first.text).toBe(shortLabel('TAG(16:0_18:1_18:2)+NH4'));
  expect(first.text.endsWith('…')).toBe(true);
  expect(first.hovertext).toBe('TAG(16:0_18:1_18:2)+NH4');
  expect(long.data[0].customdata[0][0]).toBe('TAG(16:0_18:1_18:2)+NH4');
});

it('shortens only names that are too long for a label', () => {
  expect(shortLabel('PE(18:0_22:6)+H')).toBe('PE(18:0_22:6)+H');
  expect(shortLabel('SM 34:1')).toBe('SM 34:1');
  const cut = shortLabel('TAG(16:0_18:1_18:2)+NH4');
  expect(cut.length).toBeLessThanOrEqual(18);
  expect(cut).toBe('TAG(16:0_18:1_18:…');
});

it('prints p and q readably on hover (three significant digits, scientific below 0.001) and keeps the CSV exact', async () => {
  expect(readable(0.0932326401853114)).toBe('0.0932');
  expect(readable(0.00310775467284371)).toBe('0.00311');
  expect(readable(0.746031344722193)).toBe('0.746');
  expect(readable(1)).toBe('1');
  expect(readable(0.05)).toBe('0.05');
  expect(readable(0.000031077)).toBe('3.11e-5');
  expect(readable(1.2e-12)).toBe('1.20e-12');
  expect(readable(0)).toBe('0');
  expect(readable(null)).toBe('—');
  const trace = volcano(tiny, options, true, 'D7').data[0];
  expect(trace.customdata[0]).toEqual(['PE(18:0_22:6)+H', 'GP', '0.00311', '0.0932', 7]);
  expect(trace.hovertemplate).toContain('p %{customdata[2]} · q %{customdata[3]}');
  // The download is the API's rows at full precision.
  const csv = await changeCsv(tiny, 'Follow-up volcano').blob.text();
  expect(csv).toContain('0.0932326401853114');
});

// The mock follow-up dataset (big effects): Day 28 at lipid level keeps its lines, its note and its labels.
const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
const lipids = mockFollowUpChange(mockFollowUpInfo(session), {level:'lipid', reference:'BL', test:'t'}).rows;
it('keeps the mock volcano as it was: thresholds drawn inside the data, the colouring note, labels placed', () => {
  const figure = volcano(lipids, options, true, 'Day 28');
  const day = lipids.filter(r => r.timepoint === 'Day 28' && r.meanChange !== null && r.q !== null);
  const widest = Math.max(...day.map(r => Math.abs(r.meanChange!)));
  expect(widest).toBeGreaterThan(0.58);
  expect(figure.layout.xaxis.range).toEqual([-widest * 1.15, widest * 1.15]); // the range it always had
  const shapes = figure.layout.shapes as Shape[];
  expect(shapes.map(s => s.x0)).toEqual([-0.58, 0.58, 0]);
  expect(shapes[2].y0).toBe(-Math.log10(0.05));
  inside(figure);
  expect(subtitleOf(figure)).toBe('Paired t-test · coloured when q ≤ 0.05 and |change| ≥ 0.58');
  const labels = labelsOf(figure);
  expect(labels.map(l => l.text)).toEqual(expect.arrayContaining(['SM 34:1', 'PC 34:1', 'LPC 18:1']));
  expect(labels.every(l => l.hovertext === undefined)).toBe(true);
  const drawn = boxes(figure);
  for (const [i, a] of drawn.entries()) for (const b of drawn.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
});
