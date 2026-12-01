import { describe, expect, it, vi } from 'vitest';
import { followUpIndex, viewFigure, withFollowUpCaption } from './model';
import { readFollowUp, writeFollowUp } from './preference';

const index = followUpIndex({
  patientField: 'PatientNumber',
  timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }],
}, {
  PatientNumber: { 'p1-bl': 'P01', 'p1-d7': 'P01', 'p2-d7': 'P02' },
  TimePoint: { 'p1-bl': 'BL', 'p1-d7': 'D7', 'p2-d7': 'D7' },
}, ['p1-bl', 'p1-d7', 'p2-d7']);
const style = { mutedOpacity: .45, outline: 'rgb(20, 27, 36)' };
const scatter = {
  type: 'scatter', mode: 'markers', x: [1, 2, 3], y: [4, 5, 6],
  customdata: [['p1-bl'], ['p1-d7'], ['p2-d7']], hovertemplate: '%{customdata[0]} · %{y}',
  marker: { color: ['red', 'orange', 'blue'], line: { color: 'gray', width: 1 } },
};

describe('patient lens', () => {
  it('combines the day mask and marker highlights without changing the tooltip, indices, or source', () => {
    const original = { data: [scatter], layout: {} }, copy = structuredClone(original);
    const { figure, caption } = viewFigure(original, index, { day: 'D7', patient: 'P01' }, style);
    expect(figure.data).toEqual([{
      ...scatter, x: [null, 2, 3], y: [null, 5, 6], connectgaps: false, opacity: 1,
      marker: { ...scatter.marker, opacity: [.45, 1, .45], line: { color: ['gray', style.outline, 'gray'], width: [1, 2, 1] } },
    }]);
    expect(caption).toBe('Day D7 only · Patient P01 highlighted');
    expect(viewFigure(original, index, { patient: 'P01' }, style).figure.data[0].y).toEqual(scatter.y);
    expect(viewFigure(original, index, {}, style).figure).toBe(original);
    expect(original).toEqual(copy);
  });

  it('keeps a connected 3D trace dimmed underneath highlighted markers with their original hover data', () => {
    const original = { data: [{ ...scatter, type: 'scatter3d', mode: 'lines+markers', z: [9, 8, 7] }], layout: {} };
    const { figure } = viewFigure(original, index, { patient: 'P01' }, style);
    expect(figure.data).toMatchObject([
      { opacity: .45, z: [9, 8, 7], legendgroup: expect.any(String) },
      { opacity: 1, z: [9, 8, null], mode: 'markers', showlegend: false, legendgroup: expect.any(String),
        marker: { opacity: 1, line: { color: style.outline, width: 2 } }, hovertemplate: scatter.hovertemplate, customdata: scatter.customdata },
    ]);
    expect(figure.data[1].legendgroup).toBe(figure.data[0].legendgroup);
  });

  it('uses an accurate caption when the patient has no points in the filtered day', () => {
    const original = { data: [scatter], layout: {} };
    expect(viewFigure(original, index, { day: 'BL', patient: 'P02' }, style).caption).toBe('Day BL only · Patient P02 has no samples shown');
  });

  it('adds the caption to an export copy, preserving existing annotations and escaping labels', () => {
    const original = { data: [scatter], layout: { margin: { b: 40 }, annotations: [{ text: 'Existing' }] } };
    const exported = withFollowUpCaption(original, 'Day <D7> only');
    expect(exported.layout.annotations).toMatchObject([{ text: 'Existing' }, { text: 'Day &lt;D7&gt; only', showarrow: false }]);
    expect(exported.layout.margin.b).toBeGreaterThan(40);
    expect(original.layout.annotations).toEqual([{ text: 'Existing' }]);
  });

  it('restores the two selections only in the same canvas scope and drops unavailable options', () => {
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k), setItem: (k: string, v: string) => saved.set(k, v) });
    try {
      const canvas = { index, key: 'synthetic-board' };
      writeFollowUp(canvas, { day: 'D7', patient: 'P01' });
      expect(readFollowUp(canvas)).toEqual({ day: 'D7', patient: 'P01' });
      expect(readFollowUp({ ...canvas, key: 'other-board' })).toEqual({});
      expect(readFollowUp({ ...canvas, index: { ...index, days: ['BL'], patients: ['P01'] } })).toEqual({ patient: 'P01' });
    } finally { vi.unstubAllGlobals(); }
  });
});
