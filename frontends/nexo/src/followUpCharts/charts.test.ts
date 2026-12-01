import { expect, it } from 'vitest';
import { trajectories, trajectoryLens } from './trajectories';
import { pairedChange, pairsFor } from './pairedChange';
import { mockChange, mockFollowUp, mockTrajectories } from '../mock/followUpTrajectories';
import { chooseFeature } from './selection';

const info = mockFollowUp(true, true);
const rows = mockChange({level:'class', reference:'BL', test:'t'}, true).rows;
const feature = chooseFeature(rows);
const points = mockTrajectories({level:'class', feature}).points;
const colours = { P01:'red', P02:'blue' };
it('places undated visits after dated days and applies the canvas lens to patient traces only', () => {
  const fig = trajectories(info, points, rows.filter(r => r.feature === feature), 'change', colours, '#141b24');
  const view = trajectoryLens(fig, {day:'Relapse', patient:'P01'}, .45, '#141b24');
  const traces = view.figure.data;
  const patient = traces.filter(t => t.legendgroup === 'P01');
  expect(patient.map(t => t.line.dash)).toEqual(['solid','dash']);
  expect(patient[1].x[1]).toBeGreaterThan(28);
  expect(patient[1].y.at(-1)).toBe(points.find(p => p.patient === 'P01' && p.timepoint === 'Relapse')!.change);
  expect(view.figure.layout.shapes[0].x0).toBe(patient[1].x[1]);
  expect(patient.every(t => t.opacity === 1 && t.line.color === 'red')).toBe(true);
  expect(traces.find(t => t.legendgroup === 'P02')?.opacity).toBe(.45);
  expect(traces.find(t => t.name === 'Mean change ± SD')?.y).toContain(rows.find(r => r.feature === feature)!.meanChange);
  expect(trajectories(info, points, [], 'value', colours, '#141b24').data.some(t => t.fill)).toBe(false);
});

it('orders complete pairs by the API change, reports the selected test, and honours the inference gate', () => {
  const row = rows.find(r => r.timepoint === 'D7' && r.feature === feature)!;
  const pairs = pairsFor(points, 'BL', 'D7');
  expect(pairs.map(p => p.patient)).not.toContain('P04');
  expect(pairs.map(p => p.change)).toEqual(pairs.map(p => p.change).sort((a,b) => a-b));
  const fig = pairedChange(pairs, row, true, 't', 'BL', 'D7', '#141b24');
  expect(fig.layout.annotations[0].text).toContain('Paired t-test p = ');
  expect(fig.layout.annotations[0].text).toContain('7 pairs');
  expect(fig.data.slice(-2).map(t => t.x)).toEqual([pairs.map(p => p.reference), pairs.map(p => p.value)]);
  expect(pairedChange(pairs, row, false, 't', 'BL', 'D7', '#141b24').layout.annotations[0].text).toBe('Statistics are off for this design');
  expect(pairsFor(points.filter(p => p.timepoint !== 'BL'), 'BL', 'D7')).toEqual([]);
});
