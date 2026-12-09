// Phase P5b items 3 and 4: the behaviour catalogue in the Library, the cards (local nodes drawn by the P5a builders from
// the routes, sized to minCardHeight, kept in Nexo's checkpoint member), and their Inspector (Data fields, the API's median
// and range on Stats). Synthetic fixture only (src/mock/behaviourFixture.json).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../mock/behaviourFixture.json';
import { behaviourEntries, behaviourGroups, behaviourInfo, behaviourKind, behaviourKinds, behaviourSource } from './catalog';
import { behaviourCard, resolveOptions } from './cards';
import { changedInputs, dataFields, formatStat, hasBehaviourStats, statsLines } from './inspector';
import { withoutHeaderRows } from './quality';
import { groupCatalog } from '../catalog';
import { isLocalChart } from '../localCharts';
import { packCharts, unpackCharts } from '../followUpCharts/checkpoint';
import { validateState } from '../state/validate';
import { tabsFor } from '../ui/Inspector/inspectorTabs';
import { minCardHeight } from '../behaviourCharts/style';
import { initial } from '../state/tabs';
import type { BehaviourSummary } from '../behaviourCharts/types';
import type { CanvasState } from '../state/document';
import type { CatalogEntry } from '../api/types';

const summary = fixture.summary as unknown as BehaviourSummary;
const session = { sessionId: 'behaviour-test-session' };
beforeEach(() => vi.stubEnv('VITE_API_MOCK', '1'));
afterEach(() => vi.unstubAllEnvs());

describe('the behaviour catalogue', () => {
  it('has the six groups in order, every card in one of them, and no lipid group', () => {
    const groups = groupCatalog(behaviourEntries);
    expect(groups.map(g => g.label)).toEqual(['Quality check', 'Composition', 'Groups', 'Over visits', 'Transitions', 'Cell measures']);
    expect(groups.reduce((a, g) => a + g.count, 0)).toBe(behaviourKinds.length);
    expect(behaviourEntries.every(e => behaviourGroups.includes(e.group as typeof behaviourGroups[number]))).toBe(true);
    // One card of each level is on offer.
    expect(new Set(behaviourKinds.map(k => behaviourInfo[k].level))).toEqual(new Set(['dataset', 'sample', 'group', 'visit']));
  });
  it('leaves the lipid catalogue exactly as before', () => {
    const lipid = [{ id: 'results_dashboard-plot_pca', family: 'results_dashboard', group: 'Dashboard', output: 'plot_pca' },
      { id: 'volcano_tab-volcano_plot', family: 'volcano_tab', group: 'Differential analysis', output: 'volcano_plot' }] as CatalogEntry[];
    const groups = groupCatalog(lipid);
    expect(groups[0]).toMatchObject({ label: 'Dashboard', count: 1 });
    expect(groups.find(g => g.label === 'Differential')?.count).toBe(1);
    expect(groups.some(g => (behaviourGroups as readonly string[]).includes(g.label) && g.label !== 'Quality check' && g.label !== 'Composition')).toBe(false);
  });
  it('asks Team for no catalogue in a behaviour session', async () => {
    const api = await import('../api');
    const spy = vi.spyOn(api, 'getCatalog');
    const { sessionCatalog } = await import('../api/followUp');
    const catalog = await sessionCatalog({ sessionId: 's', datasetKind: 'behaviour' } as never);
    expect(catalog.outputs).toBe(behaviourEntries);
    expect(spy).not.toHaveBeenCalled();
  });
  it('makes its cards local nodes the state validator accepts, and nothing else', () => {
    for (const kind of behaviourKinds) expect(isLocalChart(behaviourSource(kind))).toBe(true);
    expect(isLocalChart('nexo_followup-volcano')).toBe(true);
    expect(isLocalChart('results_dashboard-plot_pca')).toBe(false);
    expect(isLocalChart('nexo_behaviour-volcano')).toBe(false);
    expect(behaviourKind('nexo_behaviour-B6')).toBeUndefined();
  });
});

describe('a behaviour card', () => {
  it('draws each level from its route with a P5a builder, its title and at least minCardHeight', async () => {
    for (const kind of ['cells', 'mix-sample', 'group-dots', 'trajectories', 'switches-group', 'cell-map'] as const) {
      const card = await behaviourCard(session, kind, {});
      expect(card.figure.data.length, kind).toBeGreaterThan(0);
      expect(card.title, kind).toBe((card.figure.layout.title as { text: string }).text);
      expect(card.minHeight, kind).toBe(minCardHeight(card.figure));
    }
  });
  it('passes the API’s median and range to Stats untouched: never a test', async () => {
    const card = await behaviourCard(session, 'group-dots', { behaviour: 'B2', condition: 'Control' });
    // The API's rows untouched; the Stats tab only adds whether a row includes a low sample.
    expect(card.stats!.rows.map(({ low: _low, ...row }) => row)).toEqual((fixture.points as Record<string, { summaries: unknown }>)['B2|Control|group'].summaries);
    expect(JSON.stringify(card.figure)).not.toMatch(/p-value|p =|t-test|Wilcoxon/i);
    const change = await behaviourCard(session, 'change', { behaviour: 'B1', day: 'D2' });
    expect(change.stats!.overall).toMatchObject({ key: 'All patients (Diagnosis pending left out)' });
  });
  it('follows the Day and Patient lenses, and says when a lens is not applied', () => {
    const dated = summary.drawList!.find(d => d.day === 2 && d.status === 'exported')!;
    const o = resolveOptions('mix-sample', {}, summary, { patient: dated.patient, day: 'D2' });
    expect(o.patient).toBe(dated.patient); expect(o.draw?.drawId).toBe(dated.drawId); expect(o.lensNotes).toEqual([]);
    const group = resolveOptions('group-dots', {}, summary, { day: 'D2' });
    expect(group.lensNotes.join()).toMatch(/Day lens not applied/);
  });
  it('keeps its node and settings in Nexo’s checkpoint member, never in the canvas sent to the API', () => {
    const node = { kind: 'plot' as const, id: 'tcinstance_0123456789ab-group-dots', label: 'Share by group', x: 10, y: 20, width: 440, height: 440, visual: {},
      instance: { instanceId: 'tcinstance_0123456789ab', source: 'nexo_behaviour-group-dots', inputs: { behaviour: 'B3', condition: 'TL0259' } } };
    const state = { version: '1', libraryHidden: false, nodes: [node], tabs: initial([node.id]) } as unknown as CanvasState;
    const packed = packCharts(state, { version: 1, nodes: {} });
    expect(packed.state.nodes).toEqual([]);
    expect(packed.nexo!.nodes[node.id].followUpCard!.node.instance).toEqual({ id: 'tcinstance_0123456789ab', source: 'nexo_behaviour-group-dots', inputs: { behaviour: 'B3', condition: 'TL0259' } });
    const back = unpackCharts(packed.state, packed.nexo);
    expect(back.nodes[0]).toMatchObject({ id: node.id, instance: { source: 'nexo_behaviour-group-dots', inputs: { behaviour: 'B3' } } });
    expect(validateState({ ...back, nodes: back.nodes }).ok).toBe(true);
  });
});

describe('the Inspector of a behaviour card', () => {
  it('has Stats only where the API gives a median and range table', () => {
    const tabs = (kind: string) => tabsFor({ id: 'x', kind: 'plot', finished: null, instance: { source: 'nexo_behaviour-' + kind } } as never);
    expect(tabs('group-dots')).toEqual(['Data', 'Style', 'Stats', 'Export']);
    expect(tabs('cells')).toEqual(['Data', 'Style', 'Export']);
    expect(hasBehaviourStats('measures')).toBe(true);
    expect(hasBehaviourStats('mix-group')).toBe(false);
    expect(tabsFor({ id: 'results_dashboard-plot_pca', kind: 'plot', finished: null, instance: { source: 'results_dashboard-plot_pca' } } as never)).toEqual(['Data', 'Style', 'Stats', 'Export']);
  });
  it('offers behaviour B1..B5, the condition and the patient where the card has them', () => {
    const group = dataFields('group-dots', {}, summary);
    expect(group.map(f => f.id)).toEqual(['behaviour', 'condition']);
    expect(group[0].options.map(o => o.value)).toEqual(['B1', 'B2', 'B3', 'B4', 'B5']);
    expect(group[1].options.map(o => o.value)).toEqual(summary.conditions);
    const response = dataFields('response', {}, summary);
    expect(response[1].options.map(o => o.value)).not.toContain('Control');
    const sample = dataFields('mix-sample', {}, summary, { patient: summary.drawList![0].patient });
    expect(sample.map(f => f.id)).toEqual(['patient', 'draw']);
    expect(sample[0]).toMatchObject({ value: '', options: expect.arrayContaining([{ value: '', label: 'Follow canvas · ' + summary.drawList![0].patient }]) });
    expect(dataFields('cells', {}, summary)[0].options[0]).toEqual({ value: '', label: 'All conditions' });
  });
  it('lets go of a pinned draw when the patient changes', () => {
    expect(changedInputs({ patient: 'PX-01', drawId: 'DR001', behaviour: 'B2' }, 'patient', 'PX-02')).toEqual({ patient: 'PX-02', behaviour: 'B2' });
    expect(changedInputs({ drawId: 'DR001' }, 'draw', '')).toEqual({});
  });
  it('prints shares in %, changes in percentage points and measures as they are; missing values as a dash', () => {
    expect(formatStat(0.1234, 'share')).toBe('12.3 %');
    expect(formatStat(0.05, 'change')).toBe('+5.0 pp');
    expect(formatStat(-0.05, 'change')).toBe('-5.0 pp');
    expect(formatStat(12.34567, 'measure')).toBe('12.35');
    expect(formatStat(null, 'share')).toBe('—');
    expect(statsLines({ unit: 'share', title: 't', keyLabel: 'Group', notes: [], rows: [{ key: 'A', n: 2, median: null, min: null, max: null, note: 'A group has fewer than 3 people: shown, but too small to test.' }] }))
      .toEqual([{ key: 'A', n: 2, median: '—', range: '—', note: 'A group has fewer than 3 people: shown, but too small to test.', low: false }]);
  });
});

describe('the behaviour quality check', () => {
  it('leaves out the figure’s note rows on the check screen, whose card says them in words', async () => {
    const card = await behaviourCard(session, 'cells', {});
    const plain = withoutHeaderRows(card.figure);
    expect(plain.layout.margin!.t).toBe(16);
    expect(plain.data).toBe(card.figure.data);
    expect((plain.layout.annotations ?? []).some((a: { yref?: string; y?: number; yanchor?: string }) => a.yref === 'paper' && a.y === 1 && a.yanchor === 'bottom')).toBe(false);
  });
});
