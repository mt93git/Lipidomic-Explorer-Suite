// P5b review fixes (decision G7.3, P0-ANSWERS.md): a behaviour board shows no lipid or Team workflow. No Style control
// that recolours B1..B5 or adds ellipses; no publication export, Figure page, page exports or Report; copying cards never
// asks Team's catalogue; tips and branding say nothing about lipids or statistical tests. A lipid board keeps all of it.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CanvasHandleContext, type CanvasHandle } from '../canvas/handle';
import { strings as s } from './strings';

// Menus render their items closed, so the test can read every entry.
vi.mock('./Menu', () => ({ Menu: ({ children }: { children: ReactNode }) => createElement('div', { className: 'menu' }, children) }));

const node = { kind: 'plot', id: 'tcinstance_0123456789ab-group-dots', label: 'Share by group', x: 0, y: 0, width: 440, height: 440, visual: {}, finished: null,
  instance: { instanceId: 'tcinstance_0123456789ab', source: 'nexo_behaviour-group-dots', inputs: {} } };
const handleFor = (datasetKind?: 'behaviour') => ({
  getSession: () => ({ sessionId: 's', ...(datasetKind && { datasetKind }), canvas: { nodes: [node] }, design: {} }),
  onChange: () => () => {}, selection: () => [node.id], figureMode: false, canUndo: false, canRedo: false,
  figureOf: () => ({ data: [{ type: 'scatter', x: [1], y: [1], name: 'B1' }], layout: {} }),
  nexoStyle: () => undefined, isTeamView: () => false, tabNodeIds: () => [node.id], presentedPlot: () => undefined, followUpView: () => undefined,
}) as unknown as CanvasHandle;
const within = (handle: CanvasHandle, element: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(CanvasHandleContext.Provider, { value: handle }, element));

describe('the toolbar of a behaviour board (P5BNEON-6, P5BSOL-4)', () => {
  const props = { onSave: () => {}, onDownload: () => {}, onShortcuts: () => {}, report: { projectName: 'Synthetic board' } };
  it('offers no publication export, Figure page, page export or report', async () => {
    const { Toolbar } = await import('./Toolbar');
    const html = within(handleFor('behaviour'), createElement(Toolbar, props));
    for (const lipid of [s.publicationExport, s.figure, 'Export report', s.pageSvg, s.pagePdf, s.pagePrint]) expect(html, lipid).not.toContain('>' + lipid);
    expect(html).toContain(s.exportSelected);
    expect(html).toContain(s.saveCheckpoint);
  });
  it('keeps every lipid entry on a lipid board', async () => {
    const { Toolbar } = await import('./Toolbar');
    const html = within(handleFor(), createElement(Toolbar, { ...props, onAnalysis: () => {} }));
    for (const lipid of [s.publicationExport, s.figure, 'Export report', s.pageSvg, s.pagePdf, s.pagePrint]) expect(html, lipid).toContain(lipid);
  });
});

describe('the export dialog of a behaviour board (P5BSOL-4)', () => {
  it('has the selected plot only, never the publication figure scope', async () => {
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    const { ExportDialog } = await import('./Dialogs/ExportDialog');
    const html = renderToStaticMarkup(createElement(ExportDialog, { handle: handleFor('behaviour'), scope: 'publication', onClose: () => {} }));
    expect(html).not.toContain(s.exportPublicationScope);
    expect(html).toContain(s.exportPng);
    const lipid = renderToStaticMarkup(createElement(ExportDialog, { handle: handleFor(), scope: 'publication', onClose: () => {} }));
    expect(lipid).toContain(s.exportPublicationScope);
    vi.unstubAllGlobals();
  });
});

describe('the rail of a behaviour board', () => {
  it('has no way into the Figure page', async () => {
    const { Rail } = await import('./Rail');
    const label = `aria-label="${s.text.replace('&', '&amp;')}"`;
    expect(within(handleFor('behaviour'), createElement(Rail))).not.toContain(label);
    expect(within(handleFor(), createElement(Rail))).toContain(label);
  });
});

describe('the Style tab of a behaviour card (P5BNEON-5)', () => {
  it('shows no preset, palette, grey-healthy or group-outline control that would recolour B1..B5', async () => {
    const { AppearanceTab } = await import('./Inspector/AppearanceTab');
    const html = renderToStaticMarkup(createElement(AppearanceTab, { node: node as never, handle: handleFor('behaviour') }));
    expect(html).not.toMatch(/Show as Team draws it|Healthy in grey|Group outlines|Okabe/);
    expect(html).not.toMatch(/>Team<|>Nexo</);
    expect(html).toMatch(/B1 to B5 keep the Atlas colours/);
  });
});

describe('copying cards on a behaviour board (P5BSOL-3, P5BNEON-17)', () => {
  it('never asks Team for its catalogue', async () => {
    const { copyCatalog } = await import('./copyCatalog');
    const load = vi.fn(async () => ({ outputs: [] }));
    expect(await copyCatalog({ datasetKind: 'behaviour', dataset: null } as never, load)).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    await copyCatalog({ dataset: null } as never, load);
    expect(load).toHaveBeenCalledOnce();
  });
});

describe('tips and branding (P5BNEON-12)', () => {
  it('say nothing about lipids or statistical tests on a behaviour board', async () => {
    const { tipsFor, tips } = await import('../companion/tips');
    for (const tip of Object.values(tipsFor(true))) expect(tip.title + ' ' + tip.text).not.toMatch(/lipid|PCA|\btests?\b|p-value|detection slider/i);
    expect(tipsFor(false)).toBe(tips);
  });
  it('name the app without lipids on behaviour screens', async () => {
    const [{ EntryBar }, { appName }] = await Promise.all([import('./entry/EntryBar'), import('./strings')]);
    expect(appName(true)).not.toMatch(/lipid/i);
    expect(appName(false)).toBe(s.app);
    expect(renderToStaticMarkup(createElement(EntryBar, { step: 'review', behaviour: true }))).not.toMatch(/Lipidomic/);
    expect(renderToStaticMarkup(createElement(EntryBar, { step: 'review' }))).toContain(s.app);
  });
});

describe('the status band of a behaviour board (G7.3)', () => {
  it('never points to the Figure page, and a lipid board keeps its Draft hint', async () => {
    const { StatusBand } = await import('./StatusBand');
    const behaviour = within(handleFor('behaviour'), createElement(StatusBand, { summary: '6,708 cells · 84 samples · 20 subjects', behaviour: true } as never));
    expect(behaviour).not.toMatch(/figure page|Finish a plot/i);
    expect(behaviour).toContain(s.behaviourHint);
    expect(within(handleFor(), createElement(StatusBand, { summary: '76 lipids · 5 samples' }))).toContain(s.hint);
  });
});
