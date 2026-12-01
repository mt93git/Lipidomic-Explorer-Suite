// A card's PNG export has no blank band at the bottom (Export tab "Download figure", Export selected plot…). The image is
// the plot's own size, not the card with its title bar, and a follow-up figure without a caption keeps no room for one.
// The SVG export stays as it was (the card's size, the caption room). Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Node } from '../api';
import { CARD_CHROME } from '../cards';
import { ExportTab } from '../ui/Inspector/ExportTab';
import { cardExportMm, plotImage } from '../ui/Dialogs/ExportDialog';
import { imageSize } from './presets';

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

describe('SVG export is unchanged', () => {
  it('keeps the card size, title bar included', () => {
    expect(cardExportMm(card(440, 560), { format: 'svg' })).toEqual({ widthMm: 116, heightMm: 148 });
  });
});

describe('follow-up export caption', () => {
  const figure = { data: [], layout: { margin: { l: 52, r: 20, t: 52, b: 68 }, annotations: [{ text: 'Paired t-test · 8 pairs' }] } };
  // plotImage on a follow-up card's presented figure, with Plotly and fetch stubbed: the figure and size Plotly is asked for.
  async function exported(format: 'png' | 'svg', caption: string) {
    const toImage = vi.fn(async () => 'data:image/png;base64,AA==');
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    vi.stubGlobal('window', { Plotly: { toImage } });
    vi.stubGlobal('fetch', async () => ({ blob: async () => new Blob() }));
    await plotImage(card(440, 400), format, 116, 96, 300, { presented: { figure, caption } });
    return toImage.mock.calls[0] as unknown as [typeof figure, { height: number }];
  }
  it('a PNG with an empty caption keeps no room for it', async () => {
    for (const caption of ['', '  ']) {
      const [sent] = await exported('png', caption);
      expect(sent.layout.margin).toEqual(figure.layout.margin);
      expect(sent.layout.annotations).toEqual(figure.layout.annotations);
    }
  });
  it('a PNG with a caption still gets its line under the plot', async () => {
    expect((await exported('png', 'Patient P01 highlighted'))[0].layout.margin.b).toBe(68 + 24);
  });
  it('an SVG keeps the caption room as before', async () => {
    expect((await exported('svg', ''))[0].layout.margin.b).toBe(68 + 24);
  });
});
