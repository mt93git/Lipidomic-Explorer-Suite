// Review 2026-11-30: in the PCA score card's Style tab each group was listed twice, its box and the round dot of the group
// table (a legend proxy with real x, y, meta.teamLegendProxy), and the "N of N shown" count counted both.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PlotEditor from './PlotEditor';
import { mockPcaScoreFigure } from '../../mock/pcaScore';
const noop = () => {};
const seriesOf = (html: string) => html.slice(html.indexOf('data-section="points"'), html.indexOf('data-section="annotations"'));
it('lists each PCA score group once in Points and series, and counts only the boxes', () => {
  const figure = mockPcaScoreFigure({ pcs_pc: 'PC1' }) as any;
  const boxes = figure.data.filter((t: any) => t.type === 'box'), proxies = figure.data.filter((t: any) => t.meta?.teamLegendProxy);
  expect(proxies.length).toBe(boxes.length);
  const html = renderToStaticMarkup(createElement(PlotEditor, { figure, traces: figure.data, editor: {}, legendGroups: [], onChange: noop, onUndo: noop, onRedo: noop, onReset: noop, onPreset: noop } as any));
  const series = seriesOf(html);
  for (const b of boxes) expect(series.split(`>${b.name}<`).length - 1).toBe(1);
  expect(html).toContain(`${boxes.length} of ${boxes.length} shown`);
});
