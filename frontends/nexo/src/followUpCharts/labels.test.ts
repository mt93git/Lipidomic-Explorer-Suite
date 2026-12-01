// Volcano point labels: placed in the plot's pixel space so no two label boxes overlap and none covers a point.
// Presentation only: the positions come from the API's values as drawn; nothing here is a statistic.
import { expect, it } from 'vitest';
import { labelBox, overlaps, placeLabels, PLOT_AREA, type Mark } from './labels';
import { volcano } from './volcano';
import { chartOptions } from './model';
import { mockFollowUpChange, mockFollowUpInfo } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import type { ChangeRow } from '../api/followUp';
import type { Session } from '../api/types';

const area = {width:330, height:210};
// A crowded corner like the Day 28 lipid volcano: three points within a few pixels, two more pairs nearby.
const marks: Mark[] = [
  {x:250, y:60, text:'SM 34:1'}, {x:256, y:63, text:'PC 34:1'}, {x:268, y:66, text:'LPC 18:1'}, {x:300, y:38, text:'PC O-36:2'},
  {x:120, y:120, text:'TG 54:3'}, {x:112, y:117, text:'Cer 34:1'}, {x:95, y:127, text:'PE 36:2'},
  {x:212, y:150, text:'TG 52:2'}, {x:220, y:149, text:'TG 50:1'}, {x:130, y:180, text:''},
];
function check(placed: ReturnType<typeof placeLabels>, from: Mark[]) {
  const boxes = placed.map(p => labelBox(from[p.index], p));
  for (const [i, a] of boxes.entries()) {
    for (const b of boxes.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
    // Inside the plot and clear of every point, labelled or not.
    expect(a.left).toBeGreaterThanOrEqual(0); expect(a.top).toBeGreaterThanOrEqual(0);
    expect(a.right).toBeLessThanOrEqual(area.width); expect(a.bottom).toBeLessThanOrEqual(area.height);
    for (const m of from) expect(overlaps(a, {left:m.x - 4, right:m.x + 4, top:m.y - 4, bottom:m.y + 4})).toBe(false);
  }
}
it('places crowded labels without two boxes overlapping or covering a point, the same way every time', () => {
  const wanted = marks.map((_, i) => i).filter(i => marks[i].text);
  const placed = placeLabels(marks, wanted, area);
  check(placed, marks);
  expect(placed.map(p => marks[p.index].text)).toEqual(expect.arrayContaining(['SM 34:1', 'PC 34:1', 'LPC 18:1', 'TG 52:2', 'TG 54:3']));
  expect(placeLabels(marks, wanted, area)).toEqual(placed);
  expect(placed[0].index).toBe(wanted[0]); // the first wanted point is labelled first
});
it('drops a label that still collides instead of drawing it over another', () => {
  const pile: Mark[] = Array.from({length:40}, (_, i) => ({x:160 + (i % 5), y:100 + (i % 3), text:'PC 3' + i + ':1'}));
  const placed = placeLabels(pile, pile.map((_, i) => i), area);
  expect(placed.length).toBeGreaterThan(0);
  expect(placed.length).toBeLessThan(pile.length);
  check(placed, pile);
});

// The mock follow-up dataset at lipid level, Day 28 against BL: the card that showed "SM 34:1", "PC 34:1" and "LPC 18:1"
// on top of each other.
const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
const info = mockFollowUpInfo(session);
const lipids = mockFollowUpChange(info, {level:'lipid', reference:'BL', test:'t'}).rows;
type Label = {x:number; y:number; ax:number; ay:number; text:string; xref:string; yref:string; showarrow:boolean};
it('labels only the highlighted points and a few top ones on the volcano, with no two labels overlapping', () => {
  const options = chartOptions('volcano', {});
  const {data, layout} = volcano(lipids, options, true, 'Day 28');
  const trace = data[0];
  expect(trace.mode).toBe('markers');
  const labels: Label[] = layout.annotations.filter((a: Label) => a.xref === 'x' && a.yref === 'y');
  expect(labels.length).toBeGreaterThan(0);
  const rows = lipids.filter(r => r.timepoint === 'Day 28');
  const significant = (r: ChangeRow) => r.q !== null && r.q <= options.q && Math.abs(r.meanChange!) >= options.change;
  const top = (trace.customdata as unknown[][]).slice(0, 3).map(c => c[0]);
  for (const label of labels) {
    const row = rows.find(r => r.feature === label.text)!;
    expect(significant(row) || top.includes(row.feature)).toBe(true);
    expect(label.x).toBe(row.meanChange); // anchored on the API's value
    expect(label.showarrow).toBe(true);
  }
  // Back to the plot's pixels through the figure's own fixed ranges: no two label boxes overlap.
  const [x0, x1] = layout.xaxis.range, [y0, y1] = layout.yaxis.range;
  const px = (l: Label) => ({x:(l.x - x0) / (x1 - x0) * PLOT_AREA.width, y:PLOT_AREA.height - (l.y - y0) / (y1 - y0) * PLOT_AREA.height, text:l.text});
  const boxes = labels.map(l => labelBox(px(l), {dx:l.ax, dy:l.ay}));
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
  expect(labels.map(l => l.text)).toEqual(expect.arrayContaining(['SM 34:1', 'PC 34:1', 'LPC 18:1']));
});
