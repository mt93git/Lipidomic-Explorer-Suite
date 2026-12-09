// Phase P5b items 1, 2, 5 and 6: where a dataset session goes, the behaviour lenses, the read-only Prepare model, the
// shared board R refuses, and the mock's behaviour dataset on Start (synthetic fixture only).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../mock/behaviourFixture.json';
import { behaviourFollowUp, behaviourIndex, behaviourSettings, datasetRoute, prepareModel, sessionMembersPrepare, sessionSummary } from './shell';
import { behaviourBandSummary, isBehaviourSession } from './session';
import type { BehaviourSummary } from '../behaviourCharts/types';

const summary = fixture.summary as unknown as BehaviourSummary;
const behaviourSession = { sessionId: 's1', datasetKind: 'behaviour', summary, dataset: { adminDatasetId: 'b-1', orderCode: 'STD900', version: 1, datasetKind: 'behaviour' as const } };
const lipidSession = { sessionId: 's2', dataset: { adminDatasetId: 'l-1', orderCode: 'ORD041', version: 1, datasetKind: 'lipidomics' as const } };

describe('routing a dataset session', () => {
  it('sends a lipid session down today’s path, whatever the step', () => {
    expect(datasetRoute(lipidSession, false)).toBe('lipid');
    expect(datasetRoute(lipidSession, true)).toBe('lipid');
    expect(datasetRoute({ dataset: { adminDatasetId: 'x', orderCode: 'ORD1', version: 1 } }, false)).toBe('lipid'); // an API before phase 1
  });
  it('sends a behaviour session to its Prepare first, then the canvas once Prepare and the check are passed', () => {
    expect(datasetRoute(behaviourSession, false)).toBe('behaviour-prepare');
    expect(datasetRoute(behaviourSession, true)).toBe('canvas');
    // The kind from the session field or from its dataset; never the session field `kind` (legacy or collab).
    expect(datasetRoute({ datasetKind: 'behaviour' }, false)).toBe('behaviour-prepare');
    expect(datasetRoute({ dataset: { ...lipidSession.dataset, datasetKind: 'behaviour' } } as never, false)).toBe('behaviour-prepare');
    expect(isBehaviourSession({ kind: 'collab' } as never)).toBe(false);
  });
  // CANDASTRA-5 (decision G8.4): the lab's preparation hands the board over; a client whose members do not prepare waits.
  it('opens a lab-prepared behaviour project straight on the canvas, and makes a member who does not prepare wait', () => {
    expect(datasetRoute(behaviourSession, false, { labPrepared: true })).toBe('canvas');
    expect(datasetRoute(behaviourSession, false, { labPrepared: true, membersPrepare: false })).toBe('canvas');
    expect(datasetRoute(behaviourSession, false, { membersPrepare: false })).toBe('behaviour-waiting');
    expect(datasetRoute(behaviourSession, false, { membersPrepare: true })).toBe('behaviour-prepare');
    // An older API without the field keeps today's Prepare.
    expect(datasetRoute(behaviourSession, false, { membersPrepare: undefined })).toBe('behaviour-prepare');
    // A lipid session's path never depends on either.
    expect(datasetRoute(lipidSession, false, { labPrepared: true, membersPrepare: false })).toBe('lipid');
  });
  it('reads the open answer’s membersPrepare and the settings a behaviour project keeps', () => {
    expect(sessionMembersPrepare({ membersPrepare: false })).toBe(false);
    expect(sessionMembersPrepare({ membersPrepare: true })).toBe(true);
    expect(sessionMembersPrepare({})).toBeUndefined();
    expect(sessionMembersPrepare({ membersPrepare: 'no' })).toBeUndefined();
    expect(behaviourSettings({ settings: { a: 1 } })).toEqual({ a: 1 });
    expect(behaviourSettings({ settings: null })).toEqual({});
    expect(behaviourSettings({})).toEqual({});
    expect(behaviourSettings({ settings: [] })).toEqual({});
  });
});

describe('the behaviour shell', () => {
  it('reads cells, samples and subjects in the status band', () => {
    expect(behaviourBandSummary(summary)).toBe(`${summary.cells.toLocaleString('en-US')} cells · ${summary.samples} samples · ${summary.subjects} subjects`);
    expect(behaviourBandSummary({ cells: 1, samples: 1, subjects: 1 })).toBe('1 cell · 1 sample · 1 subject');
  });
  it('offers the numbered days and the patients as Day and Patient lenses, kept per dataset version', () => {
    const lens = behaviourFollowUp(behaviourSession)!;
    expect(lens.index.days).toEqual(summary.days.map(d => d.label));
    expect(lens.index.days).not.toContain(null);
    expect(lens.index.patients).toEqual([...new Set(summary.drawList!.map(d => d.patient))]);
    expect(lens.key).toBe('nexo.behaviour-lens:b-1:1');
    // A sample of an undated draw has a patient and a group but no day.
    const undated = summary.drawList!.find(d => d.day === null && summary.sampleList!.some(s => s.drawId === d.drawId))!;
    const sample = summary.sampleList!.find(s => s.drawId === undated.drawId)!;
    expect(behaviourIndex(summary).samples.get(sample.sampleId)).toEqual({ patient: undated.patient, group: undated.group });
  });
  it('has no lens without the API’s summary', () => {
    expect(behaviourFollowUp({ dataset: lipidSession.dataset })).toBeUndefined();
    expect(sessionSummary({ summary: { datasetKind: 'lipidomics' } })).toBeUndefined();
  });
});

describe('the read-only behaviour Prepare', () => {
  it('lists the groups with their patients, Diagnosis pending apart, days, undated draws, conditions and the fixed rules', () => {
    const m = prepareModel(summary);
    expect(m.groups.map(g => g.name)).toEqual(summary.groups.filter(g => g !== 'Diagnosis pending'));
    expect(m.groups.every(g => g.subjects > 0)).toBe(true);
    // Each patient once (G7.2): the group of their first draw with Control. PX-19 (D0 Septic shock, D2 pending) is in
    // Septic shock; only PX-100 is pending.
    expect(m.condition).toBe('Control');
    expect(m.pending).toBe(1);
    expect(m.groups.find(g => g.name === 'Septic shock')!.subjects).toBe(4);
    expect(m.days.map(d => d.label)).toEqual(['D0', 'D2', 'D5']);
    expect(m.undated).toBe(summary.drawList!.filter(d => d.status === 'exported' && d.day === null).length);
    expect(m.conditions).toEqual(summary.conditions);
    expect(m.minCells).toBe(30);
    expect(m.rules.join(' ')).toMatch(/counts once/);
    expect(m.rules.join(' ')).toMatch(/Median and range only\. No statistical test and no p-value\./);
    expect(m.rules.join(' ')).toMatch(/fewer than 30 cells are marked low and kept/);
  });
});

describe('a shared board R refused', () => {
  it('follows meta engineStatus, so the page shows its plain message for "unsupported"', async () => {
    const { Doc } = await import('yjs');
    const { followSession, followEngineStatus } = await import('../collab/session');
    const doc = new Doc(), seen: (string | undefined)[] = [];
    followSession(doc);
    const off = followEngineStatus(status => seen.push(status));
    doc.getMap('meta').set('engineStatus', 'waiting');
    doc.getMap('meta').set('engineStatus', 'unsupported');
    off();
    doc.getMap('meta').set('engineStatus', 'ready');
    expect(seen).toEqual([undefined, 'waiting', 'unsupported']);
  });
});

describe('the dev mock’s behaviour dataset', () => {
  const store = new Map<string, string>();
  beforeEach(() => vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), clear: () => store.clear() }));
  afterEach(() => { store.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('is on Start only with the mock flag, so the lipid list stays as it was', async () => {
    const { mockReleased } = await import('../mock/entry');
    const lipid = mockReleased();
    expect(lipid.some(d => d.datasetKind === 'behaviour')).toBe(false);
    sessionStorage.setItem('nexo-mock-behaviour', '1');
    const both = mockReleased();
    expect(both[0]).toMatchObject({ orderCode: 'STD900', datasetKind: 'behaviour' });
    expect(both.slice(1)).toEqual(lipid);
  });
  it('opens a behaviour session from the fixture, and answers a route with the API’s 422 shape when it has no answer', async () => {
    vi.stubEnv('VITE_API_MOCK', '1');
    const { mockBehaviourSession, mockBehaviourRoute, MockBehaviourError } = await import('../mock/behaviour');
    const opened = await mockBehaviourSession();
    expect(isBehaviourSession(opened)).toBe(true);
    expect(datasetRoute(opened, false)).toBe('behaviour-prepare');
    expect(await mockBehaviourRoute('quality', undefined)).toEqual(fixture.quality);
    await expect(mockBehaviourRoute('mix', { level: 'group', condition: 'Nope' })).rejects.toBeInstanceOf(MockBehaviourError);
  });
});
