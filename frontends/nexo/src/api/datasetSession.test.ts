import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { interpretDatasetResponse, datasetPreview } from './datasetSession';
import { openDatasetSession } from '../api';
import { AdminSignInRequired, forgetAdminToken } from './adminToken';
import { datasetStrings as d } from '../ui/strings';
import type { DatasetKind, DatasetSession, ListedDatasetKind, Session } from './types';
import type { ReleasedDataset } from './datasetsList';
afterEach(() => vi.unstubAllGlobals());

const id = '11111111-1111-4111-8111-111111111111';
const choices = { error: 'unprocessable', reason: 'preparation_choices_required', message: 'Team asks for these preparation choices: samples',
  missing: [{ name: 'samples', label: 'Samples', kind: 'samples', choices: ['A', 'B'], teamControlDefault: ['A', 'B'] }], availableSamples: ['A', 'B'] };
const design = { allowed: false, unit: null, type: null, confirmed: false };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('interpretDatasetResponse', () => {
  it('turns the 422 preparation_choices_required body into the choices to ask', () => {
    expect(interpretDatasetResponse(422, choices)).toEqual({ status: 'choices', choices });
  });
  it('returns the opened session on 200', () => {
    const session = { sessionId: 's', design, dataset: { orderCode: 'ORD041', version: 1 } };
    expect(interpretDatasetResponse(200, session)).toEqual({ status: 'ready', session });
  });
  it.each([
    [404, { error: 'dataset_not_found', message: 'No released dataset has this id.' }, d.notFound],
    [502, { error: 'dataset_integrity_failed', message: 'The workbook digest differs.' }, d.integrityFailed],
    [503, { error: 'admin_datasets_unavailable', message: 'Admin datasets are not configured.' }, d.unavailable]
  ])('says clearly what a %i means', (status, body, message) => {
    expect(() => interpretDatasetResponse(status, body)).toThrow(message);
  });
  // Review U12, item 6: Start tells a retired source (an existing board may still open it on its shared session) by code.
  it('names the refusal\'s code on the error it throws', () => {
    expect(() => interpretDatasetResponse(404, { error: 'dataset_not_found', message: 'x' })).toThrow(expect.objectContaining({ code: 'dataset_not_found', message: d.notFound }));
  });
  it('passes Team\'s refusal through on another 422', () => {
    expect(() => interpretDatasetResponse(422, { error: 'unprocessable', message: 'Fewer than two lipids pass detection.' })).toThrow('Fewer than two lipids pass detection.');
  });
  // Decision G1 (docs/integration/nexo-behaviour/P0-ANSWERS.md): a dataset that is not lipidomics is refused
  // by the API before anything is read; Nexo says so plainly and opens nothing.
  const kindRefusal = { error: 'unprocessable', reason: 'kind_not_supported', message: 'This dataset is not a lipidomics dataset. Nexo cannot open this kind of dataset yet.' };
  it('says plainly, from its own strings, that a dataset of another kind is not opened (422 kind_not_supported)', () => {
    expect(() => interpretDatasetResponse(422, kindRefusal)).toThrow(expect.objectContaining({ code: 'kind_not_supported', message: d.kindNotSupported }));
    expect(d.kindNotSupported).toMatch(/can’t be opened in Nexo yet/);
    expect(d.kindNotSupported).toMatch(/nothing was opened/);
    // The same sentence for every kind the API refuses (behaviour, proteomics, an explicit null): it names no kind at all,
    // not even the one Nexo opens.
    expect(d.kindNotSupported).not.toMatch(/lipid|behaviou?r|proteom|kind/i);
  });
  it('turns a 401 into the sign-in request', () => {
    expect(() => interpretDatasetResponse(401, { error: 'admin_auth_required', message: 'x' })).toThrow(AdminSignInRequired);
  });
  it('falls back to the status when the body has no message', () => {
    expect(() => interpretDatasetResponse(500, {})).toThrow('Request failed (500)');
  });
});

// Admin's token route and the API's POST, answered by URL: the token answer is fixed, the POST answers are taken in order.
const tokenUrl = '/admin/api/session-token';
const signedIn = () => json(200, { accessToken: 'synthetic-token', expiresAt: Math.floor(Date.now() / 1000) + 3600, userId: '00000000-0000-4000-8000-0000000000aa', view: 'staff' });
function routes(token: () => Response | Promise<Response>, ...posts: (Response | (() => Response))[]) {
  return vi.fn((url: string, _init?: RequestInit) => url === tokenUrl ? Promise.resolve().then(token) : (() => { const next = posts.shift(); if (!next) throw new Error(`unexpected ${url}`); return Promise.resolve(typeof next === 'function' ? next() : next); })());
}
const posts = (fetch: ReturnType<typeof routes>) => fetch.mock.calls.filter(c => c[0] !== tokenUrl) as unknown as [string, RequestInit][];
const tokens = (fetch: ReturnType<typeof routes>) => fetch.mock.calls.filter(c => c[0] === tokenUrl).length;

describe('dataset kind (decision G1)', () => {
  it('is datasetKind, lipidomics or behaviour, optional on the dataset session and a session; a released row may also say other (absent: lipidomics)', () => {
    expectTypeOf<DatasetKind>().toEqualTypeOf<'lipidomics' | 'behaviour'>();
    expectTypeOf<ListedDatasetKind>().toEqualTypeOf<'lipidomics' | 'behaviour' | 'other'>();
    // Checked by tsc (npx tsc --noEmit); plain vitest does not check types, so the cases below check the values at run time.
    expectTypeOf<DatasetSession['dataset']['datasetKind']>().toEqualTypeOf<ListedDatasetKind | undefined>();
    expectTypeOf<NonNullable<Session['dataset']>['datasetKind']>().toEqualTypeOf<ListedDatasetKind | undefined>();
    expectTypeOf<ReleasedDataset['datasetKind']>().toEqualTypeOf<ListedDatasetKind | undefined>();
  });
  // A 2xx session goes through the list's decoder (listedKind, datasetsList.ts): a kind Nexo knows as it is, any other
  // value (another kind, null, a number) 'other'; a session without datasetKind (lipidomics, as before phase 1) stays without it.
  const opened = (datasetKind: unknown) => interpretDatasetResponse(200, { sessionId: 's', design, dataset: { orderCode: 'ORD041', version: 1, datasetKind } });
  const kindOf = (open: ReturnType<typeof interpretDatasetResponse>) => open.status === 'ready' ? open.session.dataset.datasetKind : 'not ready';
  it.each([
    ['lipidomics', 'lipidomics'], ['behaviour', 'behaviour'], ['proteomics', 'other'], [null, 'other'], [3, 'other'], ['', 'other'], [{}, 'other']
  ] as [unknown, ListedDatasetKind][])('reads a session\'s datasetKind %j as %s', (wire, read) => {
    expect(kindOf(opened(wire))).toBe(read);
  });
  it('keeps the rest of the session as it came, and a session without datasetKind without it', () => {
    const body = { sessionId: 's', design, dataset: { orderCode: 'ORD041', version: 1, datasetKind: 'proteomics', sha256: 'x' } };
    expect(interpretDatasetResponse(200, body)).toStrictEqual({ status: 'ready', session: { ...body, dataset: { ...body.dataset, datasetKind: 'other' } } });
    expect(body.dataset.datasetKind).toBe('proteomics');
    const plain = { sessionId: 's', design, dataset: { orderCode: 'ORD041', version: 1 } };
    const read = interpretDatasetResponse(200, plain);
    expect(read).toStrictEqual({ status: 'ready', session: plain });
    expect(kindOf(read) === undefined && !('datasetKind' in (read.status === 'ready' ? read.session.dataset : {}))).toBe(true);
  });
  it('is read the same way after openDatasetSession', async () => {
    const fetch = routes(signedIn, json(200, { sessionId: 'next', design, dataset: { orderCode: 'ORD041', version: 1, datasetKind: 3 } }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id, { samples: ['A'] })).resolves.toMatchObject({ status: 'ready', session: { dataset: { datasetKind: 'other' } } });
    forgetAdminToken();
  });
});

describe('openDatasetSession', () => {
  afterEach(() => forgetAdminToken());
  it('rejects a dataset of another kind with the plain message, asking once and opening nothing', async () => {
    const fetch = routes(signedIn, json(422, { error: 'unprocessable', reason: 'kind_not_supported', message: 'x' }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).rejects.toThrow(expect.objectContaining({ code: 'kind_not_supported', message: d.kindNotSupported }));
    expect(posts(fetch)).toHaveLength(1);
  });
  it('asks with the dataset id alone, then resubmits the same body plus settings', async () => {
    const fetch = routes(signedIn, json(422, choices), json(200, { sessionId: 'next', design, dataset: { orderCode: 'ORD041', version: 1 } }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).resolves.toEqual({ status: 'choices', choices });
    expect(posts(fetch)[0][0]).toBe('/api/v1/datasets/sessions');
    expect(posts(fetch)[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(posts(fetch)[0][1].body as string)).toStrictEqual({ adminDatasetId: id });
    const settings = { samples: ['A'], minDetectionPct: 0 };
    await expect(openDatasetSession(id, settings)).resolves.toMatchObject({ status: 'ready', session: { sessionId: 'next', dataset: { orderCode: 'ORD041' } } });
    expect(JSON.parse(posts(fetch)[1][1].body as string)).toStrictEqual({ adminDatasetId: id, settings });
  });
  it('sends the Admin token in its dedicated header and asks Admin once while it is fresh', async () => {
    const fetch = routes(signedIn, json(422, choices), json(200, { sessionId: 'next', design }));
    vi.stubGlobal('fetch', fetch);
    await openDatasetSession(id); await openDatasetSession(id, { samples: ['A'] });
    expect(fetch.mock.calls[0][0]).toBe(tokenUrl);
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
    for (const [, init] of posts(fetch)) expect(init.headers).toStrictEqual({ 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': 'synthetic-token' });
    expect(tokens(fetch)).toBe(1);
  });
  it('asks the person to sign in to Admin when Admin says signed out, without asking the API', async () => {
    const fetch = routes(() => json(401, { error: 'signed_out' }));
    vi.stubGlobal('fetch', fetch);
    const error = await openDatasetSession(id).catch(e => e);
    expect(error).toBeInstanceOf(AdminSignInRequired);
    expect(error.message).toBe(d.signedOut);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('asks the person to sign in on the API\'s 401, forgets the token and does not retry', async () => {
    const fetch = routes(signedIn, json(401, { error: 'admin_auth_required', message: 'Sign in to Admin.' }), json(422, choices));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).rejects.toBeInstanceOf(AdminSignInRequired);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(openDatasetSession(id)).resolves.toMatchObject({ status: 'choices' });
    expect(tokens(fetch)).toBe(2);
  });
  it.each([
    ['403', () => json(403, { error: 'forbidden' })],
    ['network error', () => Promise.reject(new TypeError('Failed to fetch'))]
  ])('opens without a token after a token %s (the API decides)', async (_, token) => {
    const fetch = routes(token, json(422, choices));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).resolves.toMatchObject({ status: 'choices' });
    expect(posts(fetch)[0][1].headers).toStrictEqual({ 'Content-Type': 'application/json' });
  });
  it('explains an HTML 502 as a temporary availability failure', async () => {
    const fetch = routes(signedIn, new Response('<html>502 Bad Gateway</html>', { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).rejects.toThrow(d.unavailable);
    expect(posts(fetch)).toHaveLength(1);
  });
  it('does not retry a 503 admin_datasets_unavailable as a busy engine', async () => {
    const fetch = routes(signedIn, json(503, { error: 'admin_datasets_unavailable', message: 'x' }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id)).rejects.toThrow(d.unavailable);
    expect(posts(fetch)).toHaveLength(1);
  });
  it('retries a busy 503 like every other engine route, with the same token', async () => {
    const fetch = routes(signedIn, json(503, { error: 'busy', message: 'The engine is busy.' }), json(200, { sessionId: 'later', design }));
    vi.stubGlobal('fetch', fetch);
    await expect(openDatasetSession(id, { samples: ['A'] })).resolves.toMatchObject({ status: 'ready', session: { sessionId: 'later' } });
    expect(posts(fetch)).toHaveLength(2);
    expect(tokens(fetch)).toBe(1);
  });
  it('does not send a request cancelled while queued', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const controller = new AbortController(); controller.abort();
    await expect(openDatasetSession(id, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

// POST /api/v1/datasets/preview (nexo-entry-build.md C3): Team's detection counts for the Prepare page, same auth as an open.
describe('datasetPreview', () => {
  afterEach(() => forgetAdminToken());
  const body = { adminDatasetId: id, samples: ['A', 'B'], minDetectionPct: 50, detectionScope: 'group', dropNonDetected: true };
  const answer = { kept: 74, total: 76, leftOut: ['PC 38:0', 'PS 36:1'], histogram: [{ detectedIn: 0, kept: 0, leftOut: 2 }], samples: 2, missing: { values: 78, cells: 444 } };
  it('posts the samples and detection settings with the Admin token and returns Team\'s counts', async () => {
    const fetch = routes(signedIn, json(200, answer));
    vi.stubGlobal('fetch', fetch);
    await expect(datasetPreview(body)).resolves.toStrictEqual(answer);
    expect(posts(fetch)[0][0]).toBe('/api/v1/datasets/preview');
    expect(posts(fetch)[0][1]).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': 'synthetic-token' } });
    expect(JSON.parse(posts(fetch)[0][1].body as string)).toStrictEqual(body);
  });
  it('answers null when the route is not there (404)', async () => {
    vi.stubGlobal('fetch', routes(signedIn, json(404, { error: 'not_found' })));
    await expect(datasetPreview(body)).resolves.toBeNull();
  });
  it('answers null when the request fails', async () => {
    vi.stubGlobal('fetch', routes(signedIn, () => { throw new TypeError('Failed to fetch'); }));
    await expect(datasetPreview(body)).resolves.toBeNull();
  });
  it('answers null signed out, without asking the API', async () => {
    const fetch = routes(() => json(401, { error: 'signed_out' }));
    vi.stubGlobal('fetch', fetch);
    await expect(datasetPreview(body)).resolves.toBeNull();
    expect(posts(fetch)).toEqual([]);
  });
});

// The lab/main merge: a behaviour dataset's 403 lab_prepares names its kind, so the waiting screen's top bar never says
// "Lipidomic" (G7.3); a lipid refusal's error is lab/main's, without it.
describe('a lab_prepares refusal', () => {
  const refusal = { error: 'lab_prepares', reason: 'lab_prepares', message: 'The lab prepares this dataset first. It opens in Nexo once the lab has prepared it.' };
  it('keeps the behaviour kind on the error', () => {
    const error = (() => { try { interpretDatasetResponse(403, { ...refusal, datasetKind: 'behaviour' }); } catch (e) { return e; } })() as { code?: string; datasetKind?: string };
    expect(error).toMatchObject({ code: 'lab_prepares', datasetKind: 'behaviour' });
  });
  it('adds nothing to a lipid refusal', () => {
    const error = (() => { try { interpretDatasetResponse(403, refusal); } catch (e) { return e; } })() as object;
    expect(error).toMatchObject({ code: 'lab_prepares' });
    expect('datasetKind' in error).toBe(false);
  });
});
