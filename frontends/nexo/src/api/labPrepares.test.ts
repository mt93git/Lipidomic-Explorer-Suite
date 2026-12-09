// F1 (sample sync risks): a client member whose client does not prepare. The API refuses their preparation with
// 403 lab_prepares (datasets.R), the sidecar refuses their project the same way (projects.mjs); Nexo says it in a
// sentence and never shows the raw code. W4e review ASTR1: the API is never told the page joins a board (its word is
// not a verified board); such a page joins the board's shared session instead (main.tsx, collab/mode.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatasetSession } from '../api';
import { datasetPreview } from './datasetSession';
import { putDecision } from './decisions';
import { forgetAdminToken } from './adminToken';
import { initCollab } from '../collab/mode';
import { isLabPrepares, labPreparesCode, projectRefusal, readableRefusal } from './labPrepares';
import { labPreparesStrings as w } from '../ui/strings';
afterEach(() => { vi.unstubAllGlobals(); forgetAdminToken(); initCollab({ url: undefined, search: '' }); });

const id = '11111111-1111-4111-8111-111111111111', project = '22222222-2222-4222-8222-222222222222';
const tokenUrl = '/admin/api/session-token';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const signedIn = () => json(200, { accessToken: 'synthetic-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, userId: '00000000-0000-4000-8000-0000000000bb', view: 'client' });
function routes(...answers: Response[]) {
  return vi.fn((url: string, _init?: RequestInit) => Promise.resolve(url === tokenUrl ? signedIn() : answers.shift() ?? json(500, {})));
}
const bodies = (fetch: ReturnType<typeof routes>) => fetch.mock.calls.filter(c => c[0] !== tokenUrl).map(c => JSON.parse(c[1]!.body as string));
const refusal = { error: 'lab_prepares', reason: 'lab_prepares', message: 'The lab prepares this dataset first. It opens in Nexo once the lab has prepared it.' };

describe('the API refusal (403 lab_prepares)', () => {
  it('reaches the page as Nexo’s sentence, with its code for the waiting state', async () => {
    vi.stubGlobal('fetch', routes(json(403, refusal)));
    const error = await openDatasetSession(id).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(w.sentence);
    expect(error.message).not.toContain('lab_prepares');
    expect(isLabPrepares(error)).toBe(true);
  });
  it('leaves any other refusal as it was', async () => {
    vi.stubGlobal('fetch', routes(json(404, { error: 'dataset_not_found', message: 'dataset_not_found' })));
    const error = await openDatasetSession(id).catch(e => e);
    expect(error.code).toBe('dataset_not_found');
    expect(isLabPrepares(error)).toBe(false);
  });
});

describe('joinProject (W4e review ASTR1)', () => {
  it('never goes with an open, not even from a page on an existing board: the body is a preparation\'s', async () => {
    initCollab({ url: 'wss://collab.invalid', search: `?dataset=${id}&project=${project}` });
    const fetch = routes(json(422, { reason: 'preparation_choices_required', missing: [], availableSamples: [] }), json(200, { sessionId: 's', design: null }));
    vi.stubGlobal('fetch', fetch);
    await openDatasetSession(id); await openDatasetSession(id, { samples: ['A'] });
    expect(bodies(fetch)).toStrictEqual([{ adminDatasetId: id }, { adminDatasetId: id, settings: { samples: ['A'] } }]);
  });
});

describe('W4e review ASTR3, ASTR5: a refusal while preparing or deciding is Nexo\'s sentence', () => {
  const detection = { adminDatasetId: id, samples: ['A'], minDetectionPct: 0, detectionScope: 'global', dropNonDetected: true } as Parameters<typeof datasetPreview>[0];
  it('the preview refused with lab_prepares says the sentence; any other failure still has no counts', async () => {
    vi.stubGlobal('fetch', routes(json(403, refusal)));
    const error = await datasetPreview(detection).catch(e => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(w.sentence);
    expect(isLabPrepares(error)).toBe(true);
    vi.stubGlobal('fetch', routes(json(503, { error: 'admin_datasets_unavailable', message: 'admin_datasets_unavailable' })));
    await expect(datasetPreview(detection)).resolves.toBeNull();
  });
  it('a decision refused with lab_prepares says the sentence, never the raw code', async () => {
    vi.stubEnv('VITE_COLLAB_URL', 'wss://collab.invalid');
    vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/'));
    vi.stubGlobal('fetch', routes(json(403, { error: 'lab_prepares' })));
    const error = await putDecision(project, { sample: 'A', choice: 'keep' }).catch(e => e);
    expect(error.message).toBe(w.sentence);
    expect(isLabPrepares(error)).toBe(true);
    vi.unstubAllEnvs();
  });
});

describe('a lab_prepares that still reaches the page', () => {
  it('the sidecar’s 403 on POST /projects becomes the sentence', () => {
    const error = projectRefusal({ error: 'lab_prepares' });
    expect(error.message).toBe(w.sentence);
    expect(isLabPrepares(error)).toBe(true);
    expect(projectRefusal({ error: 'forbidden_scope' }).message).toBe('forbidden_scope');
    expect(projectRefusal(undefined).message).toBe('Could not open project.');
  });
  it('a raw code is read as the sentence; anything else is untouched', () => {
    expect((readableRefusal(new Error(labPreparesCode)) as Error).message).toBe(w.sentence);
    const other = new Error('Request failed (500)');
    expect(readableRefusal(other)).toBe(other);
    expect(isLabPrepares('lab_prepares')).toBe(true);
    expect(isLabPrepares(null)).toBe(false);
  });
});
