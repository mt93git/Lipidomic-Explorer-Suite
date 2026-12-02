import { afterEach, expect, it, vi } from 'vitest';
import { mockDatasets } from './dataset';
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });
const defaults = { minDetectionPct: 0, detectionScope: 'global', dropNonDetected: true, normalizationMethod: 'median', useImputation: true, imputeZerosPerFile: true, imputeRemainingNAtoZero: false };
async function mockApi() {
  vi.stubEnv('VITE_API_MOCK', '1'); vi.stubGlobal('window', {});
  const memory = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) });
  vi.resetModules();
  return { api: await import('../api'), entry: await import('./entry') };
}
const { adminDatasetId, samples } = mockDatasets[0];

it('the mock session reports the kept lipids, as the check does', async () => {
  const { api, entry } = await mockApi();
  const opened = await api.openDatasetSession(adminDatasetId, { samples, ...defaults });
  if (opened.status !== 'ready') throw new Error('not prepared');
  expect(opened.session.lipids).toBe(entry.mockQuality().missing[0].of);
  expect(opened.session.lipids).toBeLessThan(mockDatasets[0].lipids);
});

it('the mock session leaves an excluded sample out of its count', async () => {
  const { api } = await mockApi();
  const opened = await api.openDatasetSession(adminDatasetId, { samples, ...defaults, outlierTreatments: { Treated_3: 'remove' } });
  if (opened.status !== 'ready') throw new Error('not prepared');
  expect(opened.session.samples).toBe(samples.length - 1);
});

it('serves identifiable score points in 2D and 3D with the inspector group names and colours', async () => {
  const { api } = await mockApi();
  const study = mockDatasets[1], samples = ['P02_BL', 'P02_D7', 'P06_BL'];
  const result = await api.openDatasetSession(study.adminDatasetId, { ...defaults, samples });
  if (result.status !== 'ready') throw Error('not prepared');
  const { groups } = (await api.getPalette(result.session.sessionId)).contexts[0];
  expect([...new Set(Object.values(study.groups!))]).toEqual(groups.map(g => g.name));
  for (const source of ['results_dashboard-plot_pca', 'qc_pca_tab-pca3dPlot']) {
    const card = await api.createCard(result.session.sessionId, source, {});
    const drawing = await api.renderCard(result.session.sessionId, card.instanceId, 440, 330, 'json');
    if (!('figure' in drawing)) throw Error('missing figure');
    const traces = (drawing.figure as import('../editor/applyEditor').Figure).data;
    expect(traces.flatMap(t => t.customdata ?? t.text).sort()).toEqual(samples);
    expect(traces.map(t => t.name)).toEqual(groups.map(g => g.name));
    expect(traces.map(t => t.marker.color)).toEqual(groups.map(g => g.color));
    expect(traces[0].x).toHaveLength(2);
    if (source.includes('3d')) expect(traces[0].z).toHaveLength(2);
  }
  const state = {version:'1', nodes:[], libraryHidden:false, document:null};
  const ack = await api.validateCanvas(result.session.sessionId, 'score-test', state);
  const saved = await api.saveCheckpoint(result.session.sessionId, 'Synthetic follow-up', {token:'score-test',state:ack.state});
  expect(await api.openSession(saved.id)).toMatchObject({samples:result.session.samples,lipids:result.session.lipids});
});
