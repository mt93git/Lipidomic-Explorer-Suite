// A card's PNG export has no blank band at the bottom (Export tab "Download figure", Export selected plot…). The image is
// the plot's own size, not the card with its title bar, and a follow-up figure without a caption keeps no room for one.
// Synthetic data only. SVG and CSV keep their own paths; only the size and the caption room are checked here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Node } from '../api';
import { CARD_CHROME } from '../cards';
import { ExportTab } from '../ui/Inspector/ExportTab';
import { cardExportMm } from '../ui/Dialogs/ExportDialog';
import { imageSize } from './presets';
import { withFollowUpCaption } from '../followUpView/model';

const card = (width: number, height: number): Node => ({ kind: 'plot', id: 'comp', label: 'Synthetic composition', x: 0, y: 0, width, height, visual: {},
  instance: { id: 'tcinstance_comp', source: 'results_dashboard-plot_comp', inputs: {} } } as Node);
afterEach(() => vi.unstubAllGlobals());

describe('PNG export size', () => {
  it('is the plot area of the card (its height without the title bar), at the same aspect ratio', () => {
    const { widthMm, heightMm } = cardExportMm(card(440, 560));
    expect([widthMm, heightMm]).toEqual([116, 138]);
    const { px } = imageSize(widthMm, heightMm, 300);
    // The plot is drawn at 440 × (560 − chrome) px on the card; the export keeps that shape (within one mm of rounding).
    expect(px.height / px.width).toBeCloseTo((560 - CARD_CHROME) / 440, 1);
  });
  it('the Export tab says and downloads that size', () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const html = renderToStaticMarkup(createElement(ExportTab, { node: card(440, 560), onStatus: () => {} }));
    expect(html).toContain('116 × 138 mm · 300 DPI');
  });
  it('keeps the quick-export limits of 40 to 250 mm', () => {
    expect(cardExportMm(card(100, 60))).toEqual({ widthMm: 40, heightMm: 40 });
    expect(cardExportMm(card(2000, 2000))).toEqual({ widthMm: 250, heightMm: 250 });
  });
});

describe('follow-up export caption', () => {
  const figure = { data: [], layout: { margin: { l: 52, r: 20, t: 52, b: 68 }, annotations: [{ text: 'Paired t-test · 8 pairs' }] } };
  it('an empty caption adds no bottom margin and no annotation', () => {
    for (const caption of ['', '  ']) {
      const exported = withFollowUpCaption(figure, caption);
      expect(exported.layout.margin).toEqual(figure.layout.margin);
      expect(exported.layout.annotations).toEqual(figure.layout.annotations);
    }
  });
  it('a caption still gets its line under the plot', () => {
    expect(withFollowUpCaption(figure, 'Patient P01 highlighted').layout.margin.b).toBe(68 + 24);
  });
});
