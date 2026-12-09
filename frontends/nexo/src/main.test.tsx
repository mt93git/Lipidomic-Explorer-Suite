import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';

const edge = vi.hoisted(() => ({
  openSession: vi.fn(), openDatasetSession: vi.fn(), replace: vi.fn(), fetch: vi.fn(), adminHeaders: vi.fn(), view: 'staff',
  listDatasets: vi.fn(), membersPrepare: false, role: null as string | null, follow: null as null | ((settings: unknown) => void), roleListener: null as null | (() => void),
  SignInRequired: class extends Error {}, confirmDesign: vi.fn(), readOnly: false, openShared: vi.fn(),
}));
// React's hooks as plain state kept across renders; each effect runs once (the boot effect has no dependencies).
const hooks = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as unknown[], ran: new Set<number>(), cursor: 0, refCursor: 0, effectCursor: 0, root: null as null | (() => unknown) }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = typeof v === 'function' ? (v as (p: unknown) => unknown)(hooks.values[i]) : v; }]; },
  useRef: (value: unknown) => { const i = hooks.refCursor++; if (!(i in hooks.refs)) hooks.refs[i] = { current: value }; return hooks.refs[i]; },
  useEffect: (effect: () => void) => { const i = hooks.effectCursor++; if (!hooks.ran.has(i)) { hooks.ran.add(i); effect(); } },
}));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (element: { type: () => unknown }) => { hooks.root = element.type; view(); } }) }));
vi.mock('./state/readonly', () => ({ initReadOnly: vi.fn(), isReadOnly: () => edge.readOnly }));
vi.mock('./state/serialize', () => ({ fromCanvasV1: (canvas: unknown) => canvas }));
const screens = vi.hoisted(() => ({ App: vi.fn(() => null), SignInScreen: vi.fn(() => null), StartScreen: vi.fn(() => null), PrepareScreen: vi.fn(() => null), CheckScreen: vi.fn(() => null), BoardNotice: vi.fn(() => null), JoinCard: vi.fn(() => null), WaitingForLab: vi.fn(() => null) }));
vi.mock('./ui/App', () => ({ App: screens.App }));
vi.mock('./ui/entry/SignInScreen', () => ({ SignInScreen: screens.SignInScreen }));
vi.mock('./ui/entry/StartScreen', () => ({ StartScreen: screens.StartScreen }));
vi.mock('./ui/entry/PrepareScreen', () => ({ PrepareScreen: screens.PrepareScreen }));
vi.mock('./ui/entry/CheckScreen', async importOriginal => ({ ...await importOriginal<object>(), CheckScreen: screens.CheckScreen }));
vi.mock('./ui/entry/JoinCard', () => ({ JoinCard: screens.JoinCard }));
vi.mock('./ui/entry/WaitingForLab', () => ({ WaitingForLab: screens.WaitingForLab }));
vi.mock('./ui/entry/BoardNotice', async importOriginal => ({ ...await importOriginal<object>(), BoardNotice: screens.BoardNotice }));
vi.mock('./api', () => ({
  openSession: edge.openSession, openDatasetSession: edge.openDatasetSession, confirmDesign: edge.confirmDesign, getCheckpoints: vi.fn(async () => []), uploadCheckpoint: vi.fn(), knownAdminView: () => edge.view,
  AdminSignInRequired: edge.SignInRequired, adminSignInUrl: () => '',
}));
vi.mock('./api/adminToken', () => ({ adminHeaders: edge.adminHeaders, adminUserId: () => 'synthetic-user', adminDisplayName: () => 'Synthetic Person' }));
vi.mock('./api/datasetsList', () => ({ listDatasets: edge.listDatasets, knownMembersPrepare: () => edge.membersPrepare }));
vi.mock('./collab/session', () => ({ openSharedBoard: edge.openShared, followSettings: (listener: (settings: unknown) => void) => { edge.follow = listener; return () => {}; } }));
vi.mock('./collab/roles', () => ({ currentRole: () => edge.role && { role: edge.role, canShare: false }, subscribeRole: (listener: () => void) => { edge.roleListener = listener; return () => {}; } }));
beforeEach(() => { edge.readOnly = false; edge.view = 'staff'; edge.membersPrepare = false; edge.role = null; edge.follow = null; edge.roleListener = null; hooks.values = []; hooks.refs = []; hooks.ran = new Set(); hooks.root = null; edge.adminHeaders.mockImplementation(async () => ({ 'X-Nexo-Admin-Token': 'synthetic-user' })); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); vi.resetModules(); });
function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children), ...elements(node.props?.notice)]; }
/** The tree main.tsx renders now (one render with the current state). */
function view() { hooks.cursor = hooks.refCursor = hooks.effectCursor = 0; return elements(hooks.root!()); }
const shown = (screen: unknown) => view().find(e => e.type === screen);

for (const kind of ['dataset', 'checkpoint'] as const) {
  for (const flag of ['on', 'unset', 'opt-out'] as const) {
    test(`${kind} open with flag ${flag} ${flag === 'on' ? 'replaces URL with project' : 'does not call projects'}`, async () => {
      vi.stubEnv('VITE_COLLAB_URL', flag === 'unset' ? '' : 'wss://synthetic.invalid/collab');
      const url = new URL(`https://synthetic.invalid/nexo/?${kind}=synthetic-origin${flag === 'opt-out' ? '&collab=0' : ''}`);
      vi.stubGlobal('location', url);
      vi.stubGlobal('history', { replaceState: edge.replace });
      vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
      vi.stubGlobal('window', { setTimeout, clearTimeout });
      vi.stubGlobal('fetch', edge.fetch);
      const session = { sessionId: 'synthetic-session', workspace: 'nexo-client-synthetic', canvas: { version: '2', nodes: [] } };
      edge.openSession.mockResolvedValue(session);
      edge.openDatasetSession.mockResolvedValue({ status: 'opened', session });
      // A dataset nobody opened yet has no project for GET ?dataset= (404): this open creates it.
      edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'POST'
        ? new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000001' }), { status: 201 })
        : new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
      // The React entry shares its basename with the older main.ts entry.
      // @ts-expect-error Vitest resolves the explicit TSX entry.
      await import('./main.tsx');
      await vi.waitFor(() => expect(kind === 'dataset' ? edge.openDatasetSession : edge.openSession).toHaveBeenCalled());
      if (flag === 'on') {
        await vi.waitFor(() => expect(edge.replace).toHaveBeenCalledWith(null, '', expect.any(URL)));
        expect(edge.fetch).toHaveBeenCalledWith('https://synthetic.invalid/collab/projects', expect.objectContaining({
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': 'synthetic-user' },
          body: JSON.stringify({ origin: { kind, id: 'synthetic-origin' }, workspace: session.workspace }),
        }));
        const replaced = edge.replace.mock.calls.at(-1)![2] as URL;
        expect(replaced.searchParams.get('project')).toBe('0a000000-0000-4000-8000-000000000001');
        expect(replaced.searchParams.get(kind)).toBe('synthetic-origin');
      } else {
        expect(edge.fetch).not.toHaveBeenCalled();
        if (kind === 'dataset') expect(edge.replace).not.toHaveBeenCalled();
        else expect((edge.replace.mock.calls[0][2] as URL).searchParams.get('checkpoint')).toBe('synthetic-origin');
      }
    });
  }
}

test('checkpoint open with a project in the URL joins it and does not create another', async () => {
  vi.stubEnv('VITE_COLLAB_URL', 'wss://synthetic.invalid/collab');
  vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/?checkpoint=synthetic-origin&project=0a000000-0000-4000-8000-000000000002'));
  vi.stubGlobal('history', { replaceState: edge.replace });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  edge.openSession.mockResolvedValue({ sessionId: 'synthetic-session', workspace: 'nexo-client-synthetic', canvas: { version: '2', nodes: [] } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(edge.replace).toHaveBeenCalled());
  expect(edge.fetch).not.toHaveBeenCalled();
  expect((edge.replace.mock.calls.at(-1)![2] as URL).searchParams.get('project')).toBe('0a000000-0000-4000-8000-000000000002');
});

// FIX-G12: the bare Admin link (?dataset=<id>, no project) asks the sidecar for the dataset's project first.
function bareDatasetLink(answer: () => Promise<Response>) {
  vi.stubEnv('VITE_COLLAB_URL', 'wss://synthetic.invalid/collab');
  const url = new URL('https://synthetic.invalid/nexo/?dataset=synthetic-dataset');
  vi.stubGlobal('location', url);
  vi.stubGlobal('history', { replaceState: edge.replace.mockImplementation((_: unknown, __: string, next: URL) => { url.href = String(next); }) });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000009' }), { status: 201 }) : answer());
  edge.openDatasetSession.mockResolvedValue({ status: 'choices', choices: {} });
}
const settings = { sampleSheet: 'Samples', groupColumn: 'Group' };

test('bare dataset link with a dataset project joins it with its settings', async () => {
  bareDatasetLink(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000003', workspace: 'nexo-client-synthetic', settings }), { status: 200 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'opened', session: { sessionId: 'synthetic-session', workspace: 'nexo-client-synthetic', canvas: { version: '2', nodes: [] } } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', settings, expect.any(AbortSignal)));
  expect(edge.fetch).toHaveBeenCalledWith('https://synthetic.invalid/collab/projects?dataset=synthetic-dataset', { headers: { 'X-Nexo-Admin-Token': 'synthetic-user' } });
  expect(new URL(location.href).searchParams.get('project')).toBe('0a000000-0000-4000-8000-000000000003');
  expect(new URL(location.href).searchParams.get('dataset')).toBe('synthetic-dataset');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(edge.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
});

test('bare dataset link without a dataset project asks to prepare it', async () => {
  bareDatasetLink(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', undefined, expect.any(AbortSignal)));
  expect(edge.fetch).toHaveBeenCalledWith('https://synthetic.invalid/collab/projects?dataset=synthetic-dataset', expect.anything());
  expect(edge.replace).not.toHaveBeenCalled();
});

test('bare dataset link opens as before when the sidecar cannot answer', async () => {
  bareDatasetLink(async () => { throw new TypeError('Failed to fetch'); });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', undefined, expect.any(AbortSignal)));
  expect(edge.fetch).toHaveBeenCalledWith('https://synthetic.invalid/collab/projects?dataset=synthetic-dataset', expect.anything());
  expect(edge.replace).not.toHaveBeenCalled();
});

// The screen switch (nexo-entry-build.md "Flow"): signin → start → prepare → check → board.
function page(search: string, collab = true) {
  vi.stubEnv('VITE_COLLAB_URL', collab ? 'wss://synthetic.invalid/collab' : '');
  const url = new URL(`https://synthetic.invalid/nexo/${search}`);
  vi.stubGlobal('location', url);
  vi.stubGlobal('history', { replaceState: edge.replace.mockImplementation((_: unknown, __: string, next: URL) => { url.href = String(next); }) });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
}
const choices = { error: 'unprocessable', reason: 'preparation_choices_required', message: 'Team asks for these preparation choices: samples', missing: [], availableSamples: ['A', 'B'] };
const prepared = { samples: ['A', 'B'], minDetectionPct: 0 };
const preparedSession = { sessionId: 'synthetic-prepared', workspace: 'nexo-client-synthetic', canvas: { version: '2', nodes: [] }, dataset: { adminDatasetId: 'synthetic-dataset', orderCode: 'ORD041', version: 1 } };
const created = (body: unknown) => edge.fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => [url, JSON.parse(init.body)]).find(([, b]) => JSON.stringify(b) === JSON.stringify(body));
const posts = () => edge.fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
async function newDataset() {
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000010' }), { status: 201 })
    : new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.openDatasetSession.mockImplementation(async (_id: string, settings?: unknown) => settings ? { status: 'ready', session: { ...preparedSession, sessionId: 'synthetic-again' } } : { status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
}

test('signed in to Admin, no link: Start', async () => {
  page('', false);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.StartScreen)?.props).toMatchObject({ view: 'staff' }));
  expect(shown(screens.SignInScreen)).toBeUndefined();
});

test('signed out of Admin, no link: Sign in', async () => {
  page('', false);
  edge.adminHeaders.mockRejectedValue(new edge.SignInRequired('signed out'));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.SignInScreen)).toBeDefined());
  expect(shown(screens.StartScreen)).toBeUndefined();
});

test('signed out on a dataset link: Sign in', async () => {
  page('?dataset=synthetic-dataset', false);
  edge.openDatasetSession.mockRejectedValue(new edge.SignInRequired('signed out'));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.SignInScreen)).toBeDefined());
});

test('dataset link whose project exists: straight to the board, never Prepare', async () => {
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000011', settings: prepared }), { status: 200 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: preparedSession });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', prepared, expect.any(AbortSignal));
  expect(screens.PrepareScreen).not.toHaveBeenCalled();
  expect(shown(screens.BoardNotice)?.props).toMatchObject({ settings: prepared });
  expect(posts()).toEqual([]);
});

test('a project link alone opens its origin with the project\'s settings and joins it', async () => {
  page('?project=0a000000-0000-4000-8000-000000000012');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000012', workspace: 'nexo-client-synthetic',
    origin: { kind: 'dataset', id: 'synthetic-dataset' }, settings: prepared }), { status: 200 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: preparedSession });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.fetch).toHaveBeenCalledWith('https://synthetic.invalid/collab/projects/0a000000-0000-4000-8000-000000000012', { headers: { 'X-Nexo-Admin-Token': 'synthetic-user' } });
  expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', prepared, expect.any(AbortSignal));
  expect(new URL(location.href).searchParams.get('dataset')).toBe('synthetic-dataset');
  expect(posts()).toEqual([]);
});

test('new dataset: Prepare with the 422\'s choices, nothing created yet', async () => {
  await newDataset();
  expect(shown(screens.PrepareScreen)!.props).toMatchObject({ dataset: { adminDatasetId: 'synthetic-dataset' }, choices });
  expect(posts()).toEqual([]);
});

test('new dataset: Prepare and check goes to Check with the session and the settings, nothing created yet', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  expect(shown(screens.CheckScreen)!.props).toMatchObject({ sessionId: 'synthetic-prepared', settings: prepared });
  expect(posts()).toEqual([]);
});

test('new dataset: Open the Canvas creates the project with the settings and shows the prepared session', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-prepared'));
  expect(created({ origin: { kind: 'dataset', id: 'synthetic-dataset' }, workspace: 'nexo-client-synthetic', settings: { ...prepared, outlierDecisions: [] } })?.[0]).toBe('https://synthetic.invalid/collab/projects');
  expect(new URL(location.href).searchParams.get('project')).toBe('0a000000-0000-4000-8000-000000000010');
  expect(edge.openDatasetSession).toHaveBeenCalledTimes(1);
});

// Staging 2026-11-19: a project that lost its settings to a restore opened on Prepare every time; Prepare on the joined
// link now writes them into the project (PUT <collab>/projects/<id>/settings), so the next open joins the board.
test('a joined project without settings: Open the Canvas writes the settings Prepare chose into it, creates nothing', async () => {
  page('?project=0a000000-0000-4000-8000-000000000017&dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ settings: prepared, filled: true }), { status: 200 })
    : new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000017', workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'synthetic-dataset' } }), { status: 200 }));
  edge.openDatasetSession.mockImplementation(async (_id: string, settings?: unknown) => settings ? { status: 'ready', session: preparedSession } : { status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  const puts = edge.fetch.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(puts.map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([
    ['https://synthetic.invalid/collab/projects/0a000000-0000-4000-8000-000000000017/settings', { settings: { ...prepared, outlierDecisions: [] } }]]);
  expect(posts()).toEqual([]);
});

test('Check gets the dataset it prepares again for an exclusion', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  expect(shown(screens.CheckScreen)!.props.adminDatasetId).toBe('synthetic-dataset');
});

test('Open the Canvas after an exclusion opens the board on the session Check prepared again, with its settings and the decisions', async () => {
  await newDataset();
  const decisions = [{ sample: 'B', choice: 'exclude', reason: 'Synthetic reason', by: 'synthetic-user' }];
  const again = { ...preparedSession, sessionId: 'synthetic-again', dataset: { ...preparedSession.dataset, settings: prepared } };
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas(decisions, again);
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-again'));
  expect(edge.openDatasetSession).toHaveBeenCalledTimes(1); // the 422 only: main.tsx never prepares again itself
  // ENTRY-INT-2: the exclusion travels as Team's outlierTreatments (CheckScreen excluding), the samples as chosen.
  expect(created({ origin: { kind: 'dataset', id: 'synthetic-dataset' }, workspace: 'nexo-client-synthetic', settings: { ...prepared, outlierTreatments: { B: 'remove' }, outlierDecisions: decisions } })).toBeDefined();
});

test('Check\'s Back returns to Prepare; Prepare\'s Cancel goes to Start', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onBack();
  shown(screens.PrepareScreen)!.props.onCancel();
  expect(shown(screens.StartScreen)).toBeDefined();
  expect(posts()).toEqual([]);
});

test('Start\'s Prepare asks the dataset\'s choices', async () => {
  page('', false);
  edge.openDatasetSession.mockResolvedValue({ status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
  shown(screens.StartScreen)!.props.onPrepareDataset('synthetic-dataset');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)?.props).toMatchObject({ dataset: { adminDatasetId: 'synthetic-dataset' }, choices }));
});

// ENTRY-INT step 3: the design confirmed on Prepare is in the settings; a session opened without it confirms it.
test('alone, a board session prepared again confirms the design the settings carry', async () => {
  const design = { unit: 'Animal', type: 'paired', confirmed: true };
  edge.confirmDesign.mockResolvedValue({ allowed: true, ...design });
  await newDataset();
  const again = { ...preparedSession, sessionId: 'synthetic-again', design: { allowed: false, unit: null, type: null, confirmed: false }, dataset: { ...preparedSession.dataset, settings: { ...prepared, samples: ['A'] } } };
  vi.stubEnv('VITE_COLLAB_URL', '');
  shown(screens.PrepareScreen)!.props.onPrepared({ ...prepared, design }, 'synthetic-prepared', { ...preparedSession, design: { allowed: true, ...design } });
  shown(screens.CheckScreen)!.props.onOpenCanvas([{ sample: 'B', choice: 'exclude' }], again);
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.design.confirmed).toBe(true));
  expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-again', 'Animal', 'paired');
});
// Patient follow-up: the time point order confirmed on Prepare travels in settings.design.followUp and is confirmed with it.
const followUp = { patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'D28', day: 28 }] };
test('alone, a board session prepared again confirms the follow-up\'s time point order with the design', async () => {
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Human', type: 'paired', confirmed: true, timepointOrder: ['BL', 'D7', 'D28'] });
  await newDataset();
  const again = { ...preparedSession, sessionId: 'synthetic-again', design: { allowed: false, unit: null, type: null, confirmed: false }, dataset: { ...preparedSession.dataset, settings: { ...prepared, samples: ['A'] } } };
  vi.stubEnv('VITE_COLLAB_URL', '');
  shown(screens.PrepareScreen)!.props.onPrepared({ ...prepared, design }, 'synthetic-prepared', { ...preparedSession, design: { allowed: true, unit: 'Human', type: 'paired', confirmed: true } });
  shown(screens.CheckScreen)!.props.onOpenCanvas([{ sample: 'B', choice: 'exclude' }], again);
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.design.timepointOrder).toEqual(['BL', 'D7', 'D28']));
  expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-again', 'Human', 'paired', ['BL', 'D7', 'D28'], followUp);
});
test('a board session already holding the follow-up is not asked again', async () => {
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared({ ...prepared, design }, 'synthetic-prepared', { ...preparedSession, design: { allowed: true, ...design, timepointOrder: ['BL', 'D7', 'D28'] } });
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.confirmDesign).not.toHaveBeenCalled();
});
test('back from the check, Prepare gets the settings it confirmed (the follow-up comes back)', async () => {
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared({ ...prepared, design }, 'synthetic-prepared', { ...preparedSession, design: { allowed: true, unit: 'Human', type: 'paired', confirmed: true } });
  shown(screens.CheckScreen)!.props.onBack();
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)?.props.saved).toEqual({ ...prepared, design }));
});
test('a follow-up board reopened from its checkpoint alone keeps the canvas Day and Patient lens', async () => {
  // Start's "Your checkpoints" opens ?checkpoint= only; the API names the dataset in the checkpoint's Nexo member.
  vi.stubEnv('VITE_COLLAB_URL', '');
  vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/?checkpoint=saved'));
  vi.stubGlobal('history', { replaceState: edge.replace });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  const receipt = { adminDatasetId: 'upload-synthetic', orderCode: 'Uploaded workbook', version: 1, settings: { samples: ['P1_BL', 'P1_D7'], design } };
  edge.openSession.mockResolvedValue({ sessionId: 'reopened', nexo: { version: 1, nodes: {}, dataset: receipt, design }, canvas: { nodes: [] } });
  edge.openDatasetSession.mockResolvedValue({ status: 'choices', choices: { availableSamples: ['P1_BL', 'P1_D7'],
    sampleFields: { PatientNumber: { P1_BL: 'P1', P1_D7: 'P1' }, TimePoint: { P1_BL: 'BL', P1_D7: 'D7' } } } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('reopened'));
  expect(edge.openDatasetSession).toHaveBeenCalledWith('upload-synthetic', undefined, expect.any(AbortSignal));
  expect(shown(screens.App)!.props.followUp?.index).toMatchObject({ days: ['BL', 'D7', 'D28'], patients: ['P1'] });
});
test('a board session Prepare confirmed the design on is not asked again', async () => {
  const design = { unit: 'Animal', type: 'paired', confirmed: true };
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared({ ...prepared, design }, 'synthetic-prepared', { ...preparedSession, design: { allowed: true, ...design } });
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.confirmDesign).not.toHaveBeenCalled();
});

// ENTRY-INT step 4: "Prepared by" names a person: the project's creator for a joiner, the person for a first open.
test('a joiner sees the join card with who prepared the board while it opens, and the board names them', async () => {
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000014', settings: prepared,
    createdBy: { userId: 'u-ana', displayName: 'Ana Synthetic' } }), { status: 200 }));
  let ready = (_: unknown) => {};
  edge.openDatasetSession.mockReturnValue(new Promise(resolve => { ready = resolve; }));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.JoinCard)?.props).toMatchObject({ settings: prepared, preparedBy: 'Ana Synthetic' }));
  ready({ status: 'ready', session: preparedSession });
  await vi.waitFor(() => expect(shown(screens.BoardNotice)?.props.preparedBy).toBe('Ana Synthetic'));
});
test('a first open names the person who prepared it on the board', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.BoardNotice)?.props.preparedBy).toBe('Synthetic Person'));
});

// ENTRY-INT-2: the board's notice (ENTRY-8's BoardNotice): the live project settings, the project, who may decide
// (lab staff, or a client member whose client prepares with an editor or owner role, as the sidecar's PUT decisions
// checks) and who prepared it. Alone (no sidecar) the board saves a decision itself, with the same settings.
const flagged = { ...prepared, outlierDecisions: [{ sample: 'B', choice: 'undecided' }] };
async function sharedBoard(dataset = 'synthetic-dataset') {
  page(`?dataset=${dataset}`);
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000013', settings: flagged,
    createdBy: { userId: 'u-ana', displayName: 'Ana Synthetic' } }), { status: 200 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: preparedSession });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  return () => shown(screens.BoardNotice)!.props;
}
test('on a shared board the notice gets the project and who prepared it, and lab staff decide through the sidecar', async () => {
  const props = await sharedBoard();
  expect(props()).toMatchObject({ settings: flagged, projectId: '0a000000-0000-4000-8000-000000000013', preparedBy: 'Ana Synthetic', canDecide: true });
  expect(props().save).toBeUndefined();
});
test('on a shared board the notice follows the project settings the sidecar writes', async () => {
  const props = await sharedBoard();
  await vi.waitFor(() => expect(edge.follow).toBeTypeOf('function'));
  const kept = { ...prepared, outlierDecisions: [{ sample: 'B', choice: 'keep', by: 'u-lee', displayName: 'Lee Synthetic', at: 1 }] };
  edge.follow!(kept);
  expect(props().settings).toEqual(kept);
});
for (const [membersPrepare, role, decides] of [[true, 'editor', true], [true, 'owner', true], [true, 'commenter', false], [true, 'viewer', false], [false, 'editor', false]] as const) {
  test(`a client member (${role}) whose client ${membersPrepare ? 'prepares' : 'does not prepare'} ${decides ? 'decides' : 'does not decide'} on the board`, async () => {
    edge.view = 'client'; edge.role = role;
    edge.listDatasets.mockResolvedValue([{ adminDatasetId: 'synthetic-dataset', membersPrepare }]);
    const props = await sharedBoard();
    await vi.waitFor(() => expect(edge.listDatasets).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(props().canDecide).toBe(decides);
  });
}
test('a client member\'s role arriving after the board opened is followed', async () => {
  edge.view = 'client';
  edge.listDatasets.mockResolvedValue([{ adminDatasetId: 'synthetic-dataset', membersPrepare: true }]);
  const props = await sharedBoard();
  await vi.waitFor(() => expect(edge.listDatasets).toHaveBeenCalled());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(props().canDecide).toBe(false);
  edge.role = 'editor'; edge.roleListener?.();
  expect(props().canDecide).toBe(true);
});
test('a client member who prepares decides on the board of a workbook they uploaded (not in the released list)', async () => {
  edge.view = 'client'; edge.membersPrepare = true; edge.role = 'editor';
  edge.listDatasets.mockResolvedValue([]);
  const props = await sharedBoard('upload-0a000000-0000-4000-8000-000000000015');
  await vi.waitFor(() => expect(edge.listDatasets).toHaveBeenCalled());
  await vi.waitFor(() => expect(props().canDecide).toBe(true));
});
async function aloneBoard() {
  page('?dataset=synthetic-dataset', false);
  edge.openDatasetSession.mockImplementation(async (_id: string, settings: unknown) => settings ? { status: 'ready', session: { ...preparedSession, sessionId: JSON.stringify(settings) } } : { status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas(flagged.outlierDecisions);
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  return () => shown(screens.BoardNotice)!.props;
}
// Deciding re-prepares the board for everyone: a view-only board (phone layout, ?mode=view, D13) never offers it.
test('a view-only board does not offer the decision, even to lab staff', async () => {
  edge.readOnly = true;
  const props = await aloneBoard();
  expect(props().canDecide).toBe(false);
});
test('alone, the notice has no project and lab staff decide by saving the settings themselves', async () => {
  const props = await aloneBoard();
  expect(props()).toMatchObject({ projectId: undefined, canDecide: true, preparedBy: 'Synthetic Person' });
  expect(props().save).toBeTypeOf('function');
});
test('alone, Keep writes the decision into the board\'s settings without preparing again', async () => {
  const props = await aloneBoard(), opens = edge.openDatasetSession.mock.calls.length;
  await props().save({ sample: 'B', choice: 'keep' });
  expect(props().settings.outlierDecisions).toEqual([{ sample: 'B', choice: 'keep', by: 'synthetic-user', displayName: 'Synthetic Person', at: expect.any(Number) }]);
  expect(edge.openDatasetSession).toHaveBeenCalledTimes(opens);
});
test('alone, Exclude prepares the board again with Team\'s outlierTreatments, the samples as chosen', async () => {
  const props = await aloneBoard();
  await props().save({ sample: 'B', choice: 'exclude', reason: 'Synthetic reason' });
  const [, settings] = edge.openDatasetSession.mock.calls.at(-1)!;
  expect(settings).toMatchObject({ samples: ['A', 'B'], outlierTreatments: { B: 'remove' },
    outlierDecisions: [{ sample: 'B', choice: 'exclude', reason: 'Synthetic reason', by: 'synthetic-user', displayName: 'Synthetic Person' }] });
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe(JSON.stringify(settings)));
  expect(props().settings).toEqual(settings);
});

// ENTRY-INT step 6: the sign-in page (ENTRY-5) for a bare page and for a refused call.
test('signed out, the sign-in page stands alone under its own bar', async () => {
  const { EntryBar } = await import('./ui/entry/EntryBar');
  page('', false);
  edge.adminHeaders.mockRejectedValue(new edge.SignInRequired('signed out'));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.SignInScreen)).toBeDefined());
  expect(view().some(e => e.type === EntryBar)).toBe(false);
});
test('a refused open signs in, says it goes back to the board, and opens it again once signed in', async () => {
  page('?dataset=synthetic-dataset', false);
  edge.openDatasetSession.mockRejectedValueOnce(new edge.SignInRequired('signed out')).mockResolvedValue({ status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.SignInScreen)?.props.signedOutFrom).toBe('your board'));
  shown(screens.SignInScreen)!.props.onSignedIn();
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
  expect(edge.openDatasetSession).toHaveBeenCalledTimes(2);
});
test('signed out on a bare page, the sign-in page names nothing to go back to', async () => {
  page('', false);
  edge.adminHeaders.mockRejectedValue(new edge.SignInRequired('signed out'));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.SignInScreen)).toBeDefined());
  expect(shown(screens.SignInScreen)!.props.signedOutFrom).toBeUndefined();
});
test('the board\'s notice goes into the board\'s status band (App\'s notice), not after the board', async () => {
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000016', settings: prepared }), { status: 200 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: preparedSession });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(shown(screens.App)!.props.notice.type).toBe(screens.BoardNotice);
});

// UX3-C: Prepare and Check name the dataset as the board's title does ("ORD041 · v1"); the entry bar names the person.
const releasedRow = { adminDatasetId: 'synthetic-dataset', orderCode: 'ORD041', version: 1, clientId: 'synthetic-client', clientName: 'Synthetic Client', releasedAt: '2026-11-01T00:00:00Z', membersPrepare: false };
test('Prepare names the dataset from its released row', async () => {
  edge.listDatasets.mockResolvedValue([releasedRow]);
  await newDataset();
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)!.props.dataset).toEqual({ adminDatasetId: 'synthetic-dataset', orderCode: 'ORD041', version: 1 }));
});
// FIX-PROD-B: on the real path the list can miss the dataset (Admin's list filters differently from the open, R busy, Admin
// down); R's 422 names it from the row it just read, so Prepare's title never depends on the list.
test('Prepare names the dataset from the 422 when the released list cannot', async () => {
  edge.listDatasets.mockRejectedValue(new Error('Request failed (503)'));
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'choices', choices: { ...choices, orderCode: 'ORD900', version: 1 } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)!.props.dataset).toEqual({ adminDatasetId: 'synthetic-dataset', orderCode: 'ORD900', version: 1 }));
});
test('Check names the dataset its session prepared', async () => {
  await newDataset();
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  expect(shown(screens.CheckScreen)!.props.name).toBe('ORD041 · v1');
});
test('the entry bar names the signed-in person', async () => {
  page('', false);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
  expect(view().find(e => (e.type as { name?: string }).name === 'EntryBar')!.props.account).toBe('Synthetic Person');
});

// A new project's first Canvas after Data and Review gets its starter cards (ui/starterCanvas.ts): App learns how the
// board was opened. Only the page that created a shared project seeds it; a joiner and a checkpoint never do.
for (const [name, search, collabUrl, expected] of [
  ['a dataset alone', '?dataset=synthetic-origin', '', 'alone'],
  ['a dataset that creates its shared project', '?dataset=synthetic-origin', 'wss://synthetic.invalid/collab', 'created'],
  ['a dataset joining a shared project', '?dataset=synthetic-origin&project=0a000000-0000-4000-8000-000000000003', 'wss://synthetic.invalid/collab', 'joined'],
  ['a checkpoint', '?checkpoint=synthetic-origin', '', 'none'],
] as const) {
  test(`starter cards: ${name} opens the board as ${expected}`, async () => {
    vi.stubEnv('VITE_COLLAB_URL', collabUrl);
    vi.stubGlobal('location', new URL(`https://synthetic.invalid/nexo/${search}`));
    vi.stubGlobal('history', { replaceState: edge.replace });
    vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    vi.stubGlobal('fetch', edge.fetch);
    const session = { sessionId: 'synthetic-session', workspace: 'nexo-client-synthetic', canvas: { version: '2', nodes: [] } };
    edge.openSession.mockResolvedValue(session);
    edge.openDatasetSession.mockResolvedValue({ status: 'opened', session });
    edge.fetch.mockImplementation(async (url: string, init?: RequestInit) => init?.method === 'POST'
      ? new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000001' }), { status: 201 })
      : String(url).includes('/projects/') ? new Response(JSON.stringify({ settings: { design: null } }), { status: 200 })
      : new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
    expect(shown(screens.App)!.props.starter).toBe(expected);
  });
}

test('a saved checkpoint opened against a newer release keeps its original session until redraw', async () => {
  vi.stubEnv('VITE_COLLAB_URL', 'wss://synthetic.invalid/collab');
  vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/?checkpoint=saved&dataset=v2'));
  vi.stubGlobal('history', { replaceState: edge.replace });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  const v1 = { adminDatasetId: 'v1', orderCode: 'Study A', version: 1, clientId: 'client' };
  const receipt = { ...v1, settings: { samples: ['BL'] }, availableSamples: ['BL'] };
  edge.openSession.mockResolvedValue({ sessionId: 'original', nexo: { version: 1, nodes: {}, dataset: receipt }, canvas: { nodes: [] } });
  edge.listDatasets.mockResolvedValue([v1, { ...v1, adminDatasetId: 'v2', version: 2 }]);
  edge.openDatasetSession.mockResolvedValue({ status: 'choices', choices: { availableSamples: ['BL', 'D7'] } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)?.props).toMatchObject({
    session: { sessionId: 'original', dataset: { version: 1 } },
    datasetUpdate: { message: 'Version 2 adds 1 sample. Plots still show version 1.' },
  }));
  expect(edge.openDatasetSession).toHaveBeenCalledTimes(1);
  expect(edge.openDatasetSession).toHaveBeenCalledWith('v2', undefined, expect.any(AbortSignal));
  expect(edge.fetch).not.toHaveBeenCalled();
});

// A reopened checkpoint (an autosave too) titles the board with its dataset ("ORD058 · v1"), as a dataset open does.
test('a reopened checkpoint names the board with its dataset', async () => {
  vi.stubEnv('VITE_COLLAB_URL', '');
  vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/?checkpoint=synthetic-autosave'));
  vi.stubGlobal('history', { replaceState: edge.replace });
  const title = { value: '' };
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } }, set title(v: string) { title.value = v; }, get title() { return title.value; } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  const receipt = { adminDatasetId: 'synthetic-dataset', orderCode: 'ORD058', version: 1, settings: { samples: ['P01_BL'] } };
  edge.openSession.mockResolvedValue({ sessionId: 'reopened', nexo: { version: 1, nodes: {}, dataset: receipt }, canvas: { nodes: [] } });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(shown(screens.App)!.props.title).toBe('ORD058 · v1');
  expect(title.value).toBe('ORD058 · v1');
});

// Review U12, item 6: an EXISTING board does not depend on the released-only standalone open. For lab staff, a board
// whose source was retired (the standalone open answers dataset_not_found) opens on the project's shared Collab session,
// which the sidecar authorises and rebuilds with the staff reopen read. A client member keeps the refusal; a fresh load
// keeps the released-only check.
const retired = () => Object.assign(new Error('No released dataset has this id.'), { code: 'dataset_not_found' });
const sharedSession = { sessionId: 'synthetic-shared', workspace: 'nexo-client-synthetic', inputs: {}, samples: 6, lipids: 40, preparation: { revision: 1 },
  dataset: { adminDatasetId: 'synthetic-dataset', orderCode: 'ORD041', version: 1 } };
function existingBoard() {
  page('?project=0a000000-0000-4000-8000-000000000021');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000021', workspace: 'nexo-client-synthetic',
    origin: { kind: 'dataset', id: 'synthetic-dataset' }, settings: prepared }), { status: 200 }));
  edge.openDatasetSession.mockRejectedValue(retired());
  edge.openShared.mockResolvedValue(structuredClone(sharedSession));
}

test('lab staff: an existing board whose source was retired opens on the project\'s shared session', async () => {
  existingBoard();
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.openShared).toHaveBeenCalledWith({ url: 'wss://synthetic.invalid/collab', project: '0a000000-0000-4000-8000-000000000021' }, expect.any(AbortSignal));
  expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-shared');
  expect(shown(screens.BoardNotice)?.props).toMatchObject({ settings: prepared, projectId: '0a000000-0000-4000-8000-000000000021' });
  expect(posts()).toEqual([]);
});

test('a client member on an existing board whose source was retired keeps the refusal', async () => {
  edge.view = 'client';
  existingBoard();
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(view().some(e => e.props?.role === 'alert')).toBe(true));
  expect(edge.openShared).not.toHaveBeenCalled();
  expect(shown(screens.App)).toBeUndefined();
});

test('a fresh load of a retired dataset keeps the released-only refusal, even for lab staff', async () => {
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.openDatasetSession.mockRejectedValue(retired());
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(view().some(e => e.props?.role === 'alert')).toBe(true));
  expect(edge.openShared).not.toHaveBeenCalled();
  expect(shown(screens.App)).toBeUndefined();
  expect(posts()).toEqual([]);
});

// W4e review (Codex astra) of F1 "lab_prepares": a client member whose client does not prepare. The API refuses them any
// preparation (403 lab_prepares, whatever the page claims); on a board the lab prepared they join the board's shared
// session, which the sidecar verifies (ASTR1). A sidecar that cannot answer is not "nothing prepared" (ASTR4); refusals
// while saving are said (ASTR5); a restored board keeps its sample map (ASTR6); Back to Start forgets the link (ASTR7).
const labPrepares = () => Object.assign(new Error('The lab prepares this dataset first. It opens here once the lab has prepared it.'), { code: 'lab_prepares' });
const labBoard = '0a000000-0000-4000-8000-000000000031';
function clientOnLabBoard(settings: unknown = prepared) {
  edge.view = 'client';
  page(`?dataset=synthetic-dataset&project=${labBoard}`);
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: labBoard, workspace: 'nexo-client-synthetic',
    origin: { kind: 'dataset', id: 'synthetic-dataset' }, ...(settings ? { settings } : {}), createdBy: { displayName: 'Lab Person' } }), { status: 200 }));
  edge.openDatasetSession.mockRejectedValue(labPrepares());
  edge.openShared.mockResolvedValue(structuredClone(sharedSession));
  edge.listDatasets.mockResolvedValue([]);
}

test('ASTR1: a client who does not prepare joins a board the lab prepared on its shared session, never their own preparation', async () => {
  clientOnLabBoard();
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.openShared).toHaveBeenCalledWith({ url: 'wss://synthetic.invalid/collab', project: labBoard }, expect.any(AbortSignal));
  expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-shared');
  expect(shown(screens.BoardNotice)?.props).toMatchObject({ settings: prepared, projectId: labBoard, canDecide: false });
  expect(posts()).toEqual([]);
});

test('ASTR1: a board the lab has not prepared yet (no settings) waits for the lab', async () => {
  clientOnLabBoard(null);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
  expect(edge.openShared).not.toHaveBeenCalled();
});

function clientBareLink(lookup: () => Promise<Response>) {
  edge.view = 'client';
  page('?dataset=synthetic-dataset');
  edge.fetch.mockImplementation(lookup);
  edge.openDatasetSession.mockRejectedValue(labPrepares());
  edge.listDatasets.mockResolvedValue([]);
}
test('ASTR4: the sidecar says there is no project (404): waiting for the lab', async () => {
  clientBareLink(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
});
for (const [name, lookup] of [['503', async () => new Response(JSON.stringify({ error: 'admin_unavailable' }), { status: 503 })],
  ['a network failure', async () => { throw new TypeError('Failed to fetch'); }]] as const) {
  test(`ASTR4: the sidecar cannot answer (${name}): a transient error with Try again, never "Waiting for the lab"`, async () => {
    clientBareLink(lookup);
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    await vi.waitFor(() => expect(view().some(e => e.props?.role === 'alert')).toBe(true));
    expect(shown(screens.WaitingForLab)).toBeUndefined();
    const alert = view().find(e => e.props?.role === 'alert')!;
    expect(String(alert.props.children)).toMatch(/could not check whether the lab has prepared/);
    expect(view().some(e => e.type === 'button' && e.props.children === 'Try again')).toBe(true);
  });
}

test('ASTR5: the settings write refused with lab_prepares waits for the lab instead of opening the Canvas', async () => {
  edge.view = 'client';
  page('?project=0a000000-0000-4000-8000-000000000032&dataset=synthetic-dataset');
  edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ error: 'lab_prepares' }), { status: 403 })
    : new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000032', workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'synthetic-dataset' } }), { status: 200 }));
  edge.openDatasetSession.mockImplementation(async (_id: string, settings?: unknown) => settings ? { status: 'ready', session: preparedSession } : { status: 'choices', choices });
  edge.listDatasets.mockResolvedValue([]);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
  shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
  shown(screens.CheckScreen)!.props.onOpenCanvas([]);
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
  expect(shown(screens.App)).toBeUndefined();
});

test('ASTR6: a follow-up board restored from its checkpoint by a client who does not prepare keeps the Day and Patient lens from the session', async () => {
  edge.view = 'client';
  vi.stubEnv('VITE_COLLAB_URL', '');
  vi.stubGlobal('location', new URL('https://synthetic.invalid/nexo/?checkpoint=saved'));
  vi.stubGlobal('history', { replaceState: edge.replace });
  vi.stubGlobal('document', { getElementById: () => ({}), documentElement: { classList: { toggle: vi.fn() } } });
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('fetch', edge.fetch);
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  const receipt = { adminDatasetId: 'synthetic-dataset', orderCode: 'ORD058', version: 1, settings: { samples: ['P1_BL', 'P1_D7'], design } };
  edge.openSession.mockResolvedValue({ sessionId: 'reopened', nexo: { version: 1, nodes: {}, dataset: receipt, design }, canvas: { nodes: [] },
    sampleFields: { PatientNumber: { P1_BL: 'P1', P1_D7: 'P1' }, TimePoint: { P1_BL: 'BL', P1_D7: 'D7' } } });
  edge.openDatasetSession.mockRejectedValue(labPrepares());
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('reopened'));
  expect(edge.openDatasetSession).not.toHaveBeenCalled();
  expect(shown(screens.App)!.props.followUp?.index).toMatchObject({ days: ['BL', 'D7', 'D28'], patients: ['P1'] });
});

test('ASTR7: Back to Start forgets the dataset link, so a reload opens Start, not the wait', async () => {
  clientBareLink(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
  shown(screens.WaitingForLab)!.props.onStart();
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
  expect(new URL(location.href).searchParams.has('dataset')).toBe(false);
  expect(new URL(location.href).searchParams.has('project')).toBe(false);
  // The reload: the same page boots again from its link.
  const reloaded = location.href;
  vi.resetModules(); hooks.values = []; hooks.refs = []; hooks.ran = new Set(); edge.openDatasetSession.mockClear();
  page(new URL(reloaded).search);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
  expect(edge.openDatasetSession).not.toHaveBeenCalled();
});

// W4e second review (Codex astra). ASTR4-E: whether a project waits for its settings is the project just read, never
// the previous one. ASTR5-E: the Canvas opens only once the settings write succeeded. ASTR6-E: a checkpoint saved
// without a dataset receipt keeps the session's sample map, with only the samples its preparation applied (ASTR15).
// ASTR14: a restored shared board whose session names no dataset still opens. ASTR16: a link whose project is of
// another dataset never lends that project's settings or session.
test('ASTR4-E: after waiting on an unprepared board, Start opens the next, prepared board on its shared session', async () => {
  edge.view = 'client';
  const next = '0a000000-0000-4000-8000-000000000041';
  page(`?dataset=synthetic-dataset&project=${labBoard}`);
  edge.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(String(url).includes(next)
    ? { projectId: next, workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'next-dataset' }, settings: prepared, createdBy: { displayName: 'Lab Person' } }
    : { projectId: labBoard, workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'synthetic-dataset' } }), { status: 200 }));
  edge.openDatasetSession.mockRejectedValue(labPrepares());
  edge.openShared.mockResolvedValue(structuredClone(sharedSession));
  edge.listDatasets.mockResolvedValue([]);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
  shown(screens.WaitingForLab)!.props.onStart();
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
  shown(screens.StartScreen)!.props.onOpenProject(next);
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(edge.openShared).toHaveBeenCalledWith({ url: 'wss://synthetic.invalid/collab', project: next }, expect.any(AbortSignal));
});

for (const [name, answer] of [['500', async () => new Response(JSON.stringify({ error: 'internal_error' }), { status: 500 })],
  ['404', async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 })],
  ['a network failure', async () => { throw new TypeError('Failed to fetch'); }]] as const) {
  test(`ASTR5-E: the settings write failing (${name}) does not open the Canvas, and the next open writes them again`, async () => {
    page('?project=0a000000-0000-4000-8000-000000000042&dataset=synthetic-dataset');
    edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'PUT' ? answer()
      : new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000042', workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'synthetic-dataset' } }), { status: 200 }));
    edge.openDatasetSession.mockImplementation(async (_id: string, settings?: unknown) => settings ? { status: 'ready', session: structuredClone(preparedSession) } : { status: 'choices', choices });
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
    shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
    shown(screens.CheckScreen)!.props.onOpenCanvas([]);
    await vi.waitFor(() => expect(view().some(e => e.props?.role === 'alert')).toBe(true));
    expect(shown(screens.App)).toBeUndefined();
    const puts = () => edge.fetch.mock.calls.filter(([, init]) => init?.method === 'PUT').length;
    expect(puts()).toBe(1);
    view().find(e => e.type === 'button' && e.props.children === 'Try again')!.props.onClick();
    await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
    shown(screens.PrepareScreen)!.props.onPrepared(prepared, 'synthetic-prepared', preparedSession);
    shown(screens.CheckScreen)!.props.onOpenCanvas([]);
    await vi.waitFor(() => expect(puts()).toBe(2));
  });
}

test('ASTR6-E, ASTR15: a checkpoint saved without a dataset receipt keeps the session\'s Day and Patient lens, of the applied samples only', async () => {
  page('?checkpoint=old', false);
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  edge.openSession.mockResolvedValue({ sessionId: 'old-reopened', nexo: { version: 1, nodes: {}, design }, canvas: { nodes: [] },
    sampleFields: { PatientNumber: { P1_BL: 'P1', P1_D7: 'P1', P2_BL: 'P2' }, TimePoint: { P1_BL: 'BL', P1_D7: 'D7', P2_BL: 'BL' } },
    sampleGroups: { P1_BL: 'Case', P1_D7: 'Case' }, preparedSamples: ['P1_BL', 'P1_D7'] });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('old-reopened'));
  expect(edge.openDatasetSession).not.toHaveBeenCalled();
  const index = shown(screens.App)!.props.followUp?.index;
  expect(index).toMatchObject({ patients: ['P1'] });
  expect([...index.samples.keys()].sort()).toEqual(['P1_BL', 'P1_D7']);
  expect(index.samples.get('P1_BL')).toMatchObject({ patient: 'P1', group: 'Case' });
});

test('ASTR14: a restored paired board whose shared session names no dataset opens for a client who does not prepare', async () => {
  const design = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  clientOnLabBoard({ samples: ['P1_BL', 'P1_D7'], design });
  const { dataset: _none, ...restored } = structuredClone(sharedSession);
  edge.openShared.mockResolvedValue({ ...restored, sampleFields: { PatientNumber: { P1_BL: 'P1', P1_D7: 'P1' }, TimePoint: { P1_BL: 'BL', P1_D7: 'D7' } }, preparedSamples: ['P1_BL', 'P1_D7'] });
  edge.listDatasets.mockResolvedValue([{ adminDatasetId: 'synthetic-dataset', orderCode: 'ORD041', version: 3, membersPrepare: false }]);
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  expect(shown(screens.App)!.props.followUp?.key).toBe(`nexo.follow-up:${labBoard}:3`);
  expect(shown(screens.App)!.props.followUp?.index).toMatchObject({ patients: ['P1'] });
});

test('ASTR16: a link whose project belongs to another dataset neither takes its settings nor joins it', async () => {
  page('?dataset=synthetic-dataset&project=0a000000-0000-4000-8000-000000000043');
  edge.fetch.mockImplementation(async (url: string) => String(url).includes('0a000000-0000-4000-8000-000000000043')
    ? new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000043', workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'another-dataset' }, settings: prepared }), { status: 200 })
    : new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.openDatasetSession.mockImplementation(async (_id: string, settings?: unknown) => settings ? { status: 'ready', session: structuredClone(preparedSession) } : { status: 'choices', choices });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.PrepareScreen)).toBeDefined());
  expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-dataset', undefined, expect.any(AbortSignal));
  expect(edge.openDatasetSession.mock.calls.every(([, settings]) => settings === undefined)).toBe(true);
  expect(new URL(location.href).searchParams.has('project')).toBe(false);
  expect(edge.fetch.mock.calls.some(([url]) => String(url).includes('dataset=synthetic-dataset'))).toBe(true);
});

// Decision G1: a dataset of another kind (behaviour) is refused by the API with 422 kind_not_supported. The open screen shows
// the plain sentence with no board, no Prepare and no project, also for lab staff on an existing board. The open answers
// with the API's own 422 body, read by the real datasetSession.ts (not an Error made here), so the screen depends on it.
for (const search of ['?dataset=synthetic-dataset', '?project=0a000000-0000-4000-8000-000000000021']) {
  test(`a dataset of another kind shows the plain message and opens nothing (${search})`, async () => {
    const { datasetStrings } = await import('./ui/strings');
    page(search);
    edge.fetch.mockImplementation(async () => search.startsWith('?dataset')
      ? new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 })
      : new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000021', workspace: 'nexo-client-synthetic',
        origin: { kind: 'dataset', id: 'synthetic-dataset' }, settings: prepared }), { status: 200 }));
    const { interpretDatasetResponse } = await vi.importActual<typeof import('./api/datasetSession')>('./api/datasetSession');
    edge.openDatasetSession.mockImplementation(async () => interpretDatasetResponse(422,
      { error: 'unprocessable', reason: 'kind_not_supported', message: 'Synthetic API sentence, not shown.' }));
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    await vi.waitFor(() => expect(view().some(e => e.props?.role === 'alert')).toBe(true));
    expect(view().find(e => e.props?.role === 'alert')!.props.children).toBe(datasetStrings.kindNotSupported);
    expect(shown(screens.App)).toBeUndefined();
    expect(shown(screens.PrepareScreen)).toBeUndefined();
    expect(edge.openShared).not.toHaveBeenCalled();
    expect(posts()).toEqual([]);
  });
}

// P5b review fix (P5BSOL-6, decision G7.5): a behaviour board always opens alone. A checkpoint or dataset link that
// still names a shared project drops it before the canvas mounts, so the board never joins a project R refuses and
// keeps its own autosave.
for (const search of ['?checkpoint=synthetic-behaviour-cp&project=0a000000-0000-4000-8000-000000000031',
  '?dataset=synthetic-behaviour&project=0a000000-0000-4000-8000-000000000031']) {
  test(`a behaviour board opens alone, without the link's shared project (${search.split('=')[0]})`, async () => {
    page(search);
    edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ projectId: '0a000000-0000-4000-8000-000000000031', workspace: 'nexo-client-synthetic',
      origin: { kind: 'dataset', id: 'synthetic-behaviour' } }), { status: 200 }));
    const behaviour = { sessionId: 'synthetic-behaviour-session', datasetKind: 'behaviour', canvas: { version: '2', nodes: [] },
      dataset: { adminDatasetId: 'synthetic-behaviour', orderCode: 'STD900', version: 1, datasetKind: 'behaviour' } };
    edge.openSession.mockResolvedValue(structuredClone(behaviour));
    edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: structuredClone(behaviour) });
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    const { collab } = await import('./collab/mode');
    if (search.startsWith('?dataset')) {
      // The dataset opens on its own Prepare and check first; going on from the check shows the board.
      await vi.waitFor(() => expect(view().some(e => typeof e.props?.onContinue === 'function')).toBe(true));
      view().find(e => typeof e.props?.onContinue === 'function')!.props.onContinue();
      view().find(e => typeof e.props?.onOpenCanvas === 'function')!.props.onOpenCanvas();
    }
    await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe(behaviour.sessionId));
    expect(new URL(location.href).searchParams.has('project')).toBe(false);
    expect(collab()).toBeNull();
    expect(posts()).toEqual([]);
  });
}

// CANDASTRA-5 (decision G8.4): the lab's preparation hands a behaviour board to a client as on the lipid side, through
// the dataset's project in the client's workspace, but the board always opens alone (G7.5: R refuses a shared one).
const behaviourSession = (extra: object = {}) => ({ sessionId: 'synthetic-behaviour-session', datasetKind: 'behaviour', workspace: 'nexo-lab',
  projectWorkspace: 'nexo-client-synthetic', settings: {}, canvas: { version: '2', nodes: [] },
  dataset: { adminDatasetId: 'synthetic-behaviour', orderCode: 'STD900', version: 1, datasetKind: 'behaviour' }, ...extra });
const behaviourPrepare = () => view().find(e => typeof e.props?.onContinue === 'function');
const behaviourWaiting = () => view().find(e => typeof e.props?.onStart === 'function');
const labProject = { projectId: '0a000000-0000-4000-8000-000000000041', workspace: 'nexo-client-synthetic', origin: { kind: 'dataset', id: 'synthetic-behaviour' },
  settings: {}, createdBy: { displayName: 'Synthetic Lab Person' } };
const said = (node: unknown): string => !node || typeof node !== 'object' ? typeof node === 'string' ? node : ''
  : Array.isArray(node) ? node.map(said).join(' ') : said((node as { props?: { children?: unknown } }).props?.children);

for (const answer of [{ status: 201, body: { projectId: '0a000000-0000-4000-8000-000000000040' } }, { status: 403, body: { error: 'lab_prepares' } }]) {
  test(`a behaviour board reaching the canvas after Prepare and check registers its project without joining it (sidecar ${answer.status})`, async () => {
    page('?dataset=synthetic-behaviour');
    edge.fetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === 'POST'
      ? new Response(JSON.stringify(answer.body), { status: answer.status }) : new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
    edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: behaviourSession() });
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    const { collab } = await import('./collab/mode');
    await vi.waitFor(() => expect(behaviourPrepare()).toBeDefined());
    expect(posts()).toEqual([]);
    behaviourPrepare()!.props.onContinue();
    view().find(e => typeof e.props?.onOpenCanvas === 'function')!.props.onOpenCanvas();
    await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-behaviour-session'));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    expect(created({ origin: { kind: 'dataset', id: 'synthetic-behaviour' }, workspace: 'nexo-client-synthetic', settings: {} })?.[0]).toBe('https://synthetic.invalid/collab/projects');
    // Alone: no project in the link, no shared session, the board shown whatever the sidecar said.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(new URL(location.href).searchParams.has('project')).toBe(false);
    expect(collab()).toBeNull();
    expect(shown(screens.App)).toBeDefined();
  });
}

test('a behaviour board registers no project without the sidecar or with collab=0', async () => {
  page('?dataset=synthetic-behaviour&collab=0');
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: behaviourSession() });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(behaviourPrepare()).toBeDefined());
  behaviourPrepare()!.props.onContinue();
  view().find(e => typeof e.props?.onOpenCanvas === 'function')!.props.onOpenCanvas();
  await vi.waitFor(() => expect(shown(screens.App)).toBeDefined());
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(edge.fetch).not.toHaveBeenCalled();
});

for (const search of ['?project=0a000000-0000-4000-8000-000000000041', '?dataset=synthetic-behaviour']) {
  test(`a lab-prepared behaviour project opens alone, straight to the canvas, naming who prepared it (${search.split('=')[0]})`, async () => {
    page(search);
    edge.view = 'client';
    edge.fetch.mockImplementation(async () => new Response(JSON.stringify(labProject), { status: 200 }));
    // The client's members do not prepare: the lab's board opens all the same (no dead end).
    let answer: (value: unknown) => void = () => {};
    edge.openDatasetSession.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    // @ts-expect-error Vitest resolves the explicit TSX entry.
    await import('./main.tsx');
    const { collab } = await import('./collab/mode');
    // While it opens: no lipid join card (its preparation facts are Team's), only the opening card.
    await vi.waitFor(() => expect(edge.openDatasetSession).toHaveBeenCalled());
    expect(shown(screens.JoinCard)).toBeUndefined();
    answer({ status: 'ready', session: behaviourSession({ membersPrepare: false }) });
    await vi.waitFor(() => expect(shown(screens.App)?.props.session.sessionId).toBe('synthetic-behaviour-session'));
    expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-behaviour', {}, expect.any(AbortSignal));
    expect(behaviourPrepare()).toBeUndefined();
    expect(new URL(location.href).searchParams.get('dataset')).toBe('synthetic-behaviour');
    expect(new URL(location.href).searchParams.has('project')).toBe(false);
    expect(collab()).toBeNull();
    expect(said(shown(screens.App)!.props.notice)).toContain('Prepared by Synthetic Lab Person');
    // No lipid preparation card on the board.
    expect(shown(screens.BoardNotice)).toBeUndefined();
    expect(posts()).toEqual([]);
  });
}

// Rule of the lab/main merge (one mechanism for "a client member whose client does not prepare"): the API refuses their
// preparation of a behaviour dataset with lab/main's 403 lab_prepares (F1), and Nexo shows lab/main's "Waiting for the
// lab" (WaitingForLab), named by its released row; the top bar keeps the behaviour name (G7.3, never "Lipidomic").
test('a client member whose client does not prepare waits for the lab on a behaviour dataset with no project', async () => {
  page('?dataset=synthetic-behaviour');
  edge.view = 'client';
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.listDatasets.mockResolvedValue([{ adminDatasetId: 'synthetic-behaviour', orderCode: 'STD900', version: 1, clientId: 'c', clientName: 'Synthetic client',
    releasedAt: '2026-12-01T00:00:00Z', membersPrepare: false, datasetKind: 'behaviour' }]);
  edge.openDatasetSession.mockRejectedValue(Object.assign(labPrepares(), { datasetKind: 'behaviour' }));
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)).toBeDefined());
  // The top bar says the behaviour name from the refusal itself, before the released row names the dataset.
  expect(view().find(e => (e.type as { name?: string }).name === 'EntryBar')!.props).toMatchObject({ behaviour: true, diagnostics: false });
  await vi.waitFor(() => expect(shown(screens.WaitingForLab)?.props.name).toBe('STD900 · v1'));
  await vi.waitFor(() => expect(view().find(e => (e.type as { name?: string }).name === 'EntryBar')!.props).toMatchObject({ behaviour: true, diagnostics: false }));
  expect(edge.openDatasetSession).toHaveBeenCalledWith('synthetic-behaviour', undefined, expect.any(AbortSignal));
  expect(behaviourPrepare()).toBeUndefined();
  expect(shown(screens.App)).toBeUndefined();
  expect(posts()).toEqual([]);
  shown(screens.WaitingForLab)!.props.onStart();
  await vi.waitFor(() => expect(shown(screens.StartScreen)).toBeDefined());
});

test('a client member who prepares keeps the behaviour Prepare', async () => {
  page('?dataset=synthetic-behaviour');
  edge.view = 'client';
  edge.fetch.mockImplementation(async () => new Response(JSON.stringify({ error: 'unknown_project' }), { status: 404 }));
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session: behaviourSession({ membersPrepare: true }) });
  // @ts-expect-error Vitest resolves the explicit TSX entry.
  await import('./main.tsx');
  await vi.waitFor(() => expect(behaviourPrepare()).toBeDefined());
  expect(behaviourWaiting()).toBeUndefined();
});
