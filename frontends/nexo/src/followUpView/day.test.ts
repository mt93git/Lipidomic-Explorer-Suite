import { describe, expect, it } from 'vitest';
import { followUpIndex, viewFigure } from './model';

const fields = {
  Subject: { s1: 'P01', s2: 'P02', s3: 'P01', outside: 'P03' },
  TimePoint: { s1: 'BL', s2: 'D7', s3: 'Relapse', outside: 'BL' },
};
const index = followUpIndex({
  patientField: 'Subject',
  timepoints: [{ label: 'BL', day: 0 }, { label: 'Relapse', day: null }, { label: 'D7', day: 7 }],
}, fields, ['s1', 's2', 's3']);
const trace = { type: 'scatter', mode: 'markers', x: [2, 4, 6], y: [1, 3, 5] };

describe('follow-up days', () => {
  it('keeps the confirmed order and uses only the prepared samples', () => {
    expect(index.days).toEqual(['BL', 'Relapse', 'D7']);
    expect(index.samples.get('s3')).toEqual({ patient: 'P01', day: 'Relapse' });
    expect(index.samples.has('outside')).toBe(false);
  });

  it.each([
    { text: ['Sample: s1<br>Value: 1', 'Sample: s2<br>Value: 3', 'Sample: s3<br>Value: 5'] },
    { customdata: [['Treated', 's1'], ['Treated', 's2'], ['Treated', 's3']] },
    { ids: ['s1', 's2', 's3'] },
    { customdata: [{ sampleId: 's1' }, { sampleId: 's2' }, { sampleId: 's3' }] },
    { type: 'bar', x: ['s1', 's2', 's3'] },
  ])('masks coordinates in place and preserves Plotly point metadata for %j', sampleData => {
    const original = { data: [{ ...trace, ...sampleData, hovertemplate: '%{y}' }], layout: {} };
    const copy = structuredClone(original);
    const filtered = viewFigure(original, index, { day: 'D7' });
    expect(filtered).toMatchObject({ showsAllDays: false, caption: 'Day D7 only', figure: { data: [{ ...sampleData, y: [null, 3, null], hovertemplate: '%{y}' }] } });
    expect(original).toEqual(copy);
    expect(viewFigure(original, index, {}).figure).toBe(original);
  });

  it('keeps aggregate figures and partially identifiable point series intact', () => {
    for (const t of [{ ...trace, type: 'histogram', ids: ['s1', 's2', 's3'] }, { ...trace, text: ['s1', 's2', 'unknown'] }]) {
      const original = { data: [t], layout: {} };
      expect(viewFigure(original, index, { day: 'D7' })).toEqual({ figure: original, showsAllDays: true });
    }
  });

  it('keeps reference traces and hides every point when the selected visit has no samples in a trace', () => {
    const line = { ...trace, mode: 'lines' };
    const original = { data: [{ ...trace, ids: ['s1', 's1', 's3'] }, line], layout: {} };
    const filtered = viewFigure(original, index, { day: 'D7' });
    expect(filtered.figure.data[0].y).toEqual([null, null, null]);
    expect(filtered.figure.data[1]).toBe(line);
  });
});

it('hides a box that belongs wholly to one sample and keeps all its measurements', () => {
  const base = { type: 'box', x: ['s1', 's1'], y: [1, 9] };
  const other = { type: 'box', x: ['s2', 's2'], y: [2, 8] };
  const original = { data: [base, other], layout: {} };
  expect(viewFigure(original, index, { day: 'D7' }).figure.data).toEqual([{ ...base, visible: false }, other]);
});

it('keeps all classes of each shown sample together in a normalized stack and filters its sample labels', () => {
  const original = { data: [
    { type: 'bar', x: ['s1', 's2'], y: [11, 22] }, { type: 'bar', x: ['s1', 's2'], y: [33, 44] },
  ], layout: { barnorm: 'percent', xaxis: { tickvals: ['s1', 's2'], ticktext: ['First', 'Second'], categoryarray: ['s2', 's1'] } } };
  expect(viewFigure(original, index, { day: 'D7' }).figure).toMatchObject({
    data: [{ y: [null, 22] }, { y: [null, 44] }],
    layout: { xaxis: { tickvals: ['s2'], ticktext: ['Second'], categoryarray: ['s2'] } },
  });
});
