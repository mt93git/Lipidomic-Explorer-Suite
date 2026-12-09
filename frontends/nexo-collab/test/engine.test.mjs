import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import * as Y from 'yjs';
import { fakeR } from './fake-r.mjs';
import { createEngine } from '../src/engine.mjs';
import { serviceToken } from '../src/service.mjs';

async function setup(t, origin = { checkpointId: 'synthetic' }) {
  const r = await fakeR(); t.after(() => r.close());
  const doc = new Y.Doc();
  for (const [key, value] of Object.entries({ project: 'project', workspace: 'lab', origin })) doc.getMap('meta').set(key, value);
  const engine = createEngine({ apiUrl: r.url, secret: 'synthetic-secret' });
  t.after(() => engine.close());
  return { r, doc, engine };
}
// The person connecting may have the project's dataset (server.mjs asks auth.mjs dataset() with that person's token).
const allowed = async () => true;
test('service token has scoped claims, a 45 second expiry and a valid HS256 signature', () => {
  const token = serviceToken({ workspace: 'lab', project: 'project', actor: 'person', secret: 'synthetic-secret', now: 100 });
  const [header, payload, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), { iss: 'nexo-collab', aud: 'nexo-api', sub: 'service', workspace: 'lab', project: 'project', actor: 'person', exp: 145 });
  assert.equal(signature, createHmac('sha256', 'synthetic-secret').update(`${header}.${payload}`).digest('base64url'));
});
test('first connect opens once and publishes the session with server origin', async t => {
  const { r, doc, engine } = await setup(t); const origins = [];
  doc.on('afterTransaction', tx => origins.push(tx.origin));
  await engine.connect(doc, 'person');
  assert.deepEqual(r.calls[0].body, { checkpointId: 'synthetic', collab: { project: 'project', workspace: 'lab' } });
  assert.deepEqual(doc.getMap('meta').get('session'), { id: 'generation.1', generation: 'generation' });
  assert.equal(doc.getMap('meta').get('engineRevision'), 1);
  assert.ok(origins.includes('server'));
  assert.ok(r.calls.every(c => c.token));
});
test('a revision header that is not a number is never stored', async t => {
  const { r, doc, engine } = await setup(t);
  r.replies.push({ headers: { 'X-Nexo-Engine-Revision': ['1', '1'] } }); // fetch reads "1, 1"
  await engine.connect(doc, 'person');
  assert.equal(doc.getMap('meta').get('engineRevision'), 1);
  r.replies.push({ headers: { 'X-Nexo-Engine-Revision': ['2', '2'] } });
  await engine.renew('project');
  assert.equal(engine.revision('project'), 1);
});
test('two simultaneous connects open once', async t => {
  const { r, doc, engine } = await setup(t);
  await Promise.all([engine.connect(doc, 'a'), engine.connect(doc, 'b')]);
  assert.equal(r.calls.filter(c => c.path === '/api/v1/sessions').length, 1);
  await engine.renew('project');
  assert.equal(r.calls.at(-1).body.connections, 2);
});
test('lease renews every 60 seconds and stops after the last disconnect', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { r, doc, engine } = await setup(t);
  await engine.connect(doc, 'a');
  t.mock.timers.tick(60_000); await engine.idle('project');
  assert.equal(r.calls.at(-1).path, '/api/v1/sessions/generation.1/lease');
  assert.equal(r.calls.at(-1).body.connections, 1);
  engine.disconnect('project'); const count = r.calls.length;
  t.mock.timers.tick(120_000); await engine.idle('project');
  assert.equal(r.calls.length, count);
});
test('session_lost reopens and recreates cards from document inputs after confirming design', async t => {
  const { r, doc, engine } = await setup(t);
  doc.getMap('meta').set('design', { unit: 'sample', type: 'independent', confirmed: true });
  doc.getMap('nodes').set('node', new Y.Map([['instance', new Y.Map([['id', 'card'], ['source', 'pca'], ['inputs', new Y.Map([['top_n', 7]])]])]]));
  await engine.connect(doc, 'a');
  r.replies.push({ status: 409, body: { error: 'session_lost' } });
  await engine.renew('project');
  assert.equal(doc.getMap('meta').get('session').id, 'generation.2');
  const recovery = r.calls.slice(r.calls.findIndex(c => c.path === '/api/v1/sessions/generation.1/lease') + 1);
  assert.ok(recovery.findIndex(c => c.path.endsWith('/design')) < recovery.findIndex(c => c.path.endsWith('/cards')));
  assert.deepEqual(recovery.find(c => c.path.endsWith('/cards')).body, { instanceId: 'card', source: 'pca', inputs: { top_n: 7 } });
});
test('dataset origin reuses persisted preparation settings', async t => {
  const origin = { adminDatasetId: 'synthetic-dataset', settings: { samples: ['sample'], normalization: 'none' } };
  const { r, doc, engine } = await setup(t, origin);
  await engine.connect(doc, 'a', allowed);
  assert.equal(r.calls[0].path, '/api/v1/datasets/sessions');
  assert.deepEqual(r.calls[0].body, { ...origin, collab: { project: 'project', workspace: 'lab' } });
});
test('an Admin dataset is fetched only once a person connected is allowed it in the workspace', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'synthetic-dataset', settings: { samples: ['sample'] } });
  const asked = [];
  await assert.rejects(engine.connect(doc, 'a', async (...about) => { asked.push(about); return false; }), { code: 'dataset_not_found' });
  await assert.rejects(engine.connect(doc, 'b'), { code: 'dataset_not_found' });
  assert.deepEqual(r.calls, []);
  await engine.connect(doc, 'c', allowed);
  assert.equal(r.calls[0].path, '/api/v1/datasets/sessions');
  assert.deepEqual(asked, [['synthetic-dataset', 'lab']]);
});
test('a dataset project confirms the study design its settings carry before any card', async t => {
  const origin = { adminDatasetId: 'synthetic-dataset', settings: { samples: ['sample'], design: { unit: 'Animal', type: 'paired', confirmed: true } } };
  const { r, doc, engine } = await setup(t, origin);
  doc.getMap('nodes').set('node', new Y.Map([['instance', new Y.Map([['id', 'card'], ['source', 'pca']])]]));
  await engine.connect(doc, 'a', allowed);
  const design = r.calls.findIndex(c => c.path === '/api/v1/sessions/generation.1/design');
  assert.deepEqual(r.calls[design]?.body, { unit: 'Animal', type: 'paired', confirm: true });
  assert.ok(design < r.calls.findIndex(c => c.path.endsWith('/cards')));
});
test('a collaborator opens the same confirmed follow-up and visit map after engine recovery', async t => {
  const timepoints = [{ label: 'D0', day: 0 }, { label: 'D1', day: 1 }, { label: 'D3', day: 4 }, { label: 'D7', day: 8 }];
  const samples = Object.fromEntries(Array.from({ length: 8 }, (_, i) => `P0${i + 1}`).flatMap(patient =>
    timepoints.map(({ label }) => [`${patient}_${label}`, [patient, label]])));
  const followUp = { patientField: 'PatientNumber', timepoints, samples };
  const ownerDesign = { unit: 'Human', type: 'paired', confirmed: true, followUp };
  const origin = { adminDatasetId: 'synthetic-follow-up', settings: { samples: Object.keys(samples), design: ownerDesign } };
  const { r, doc, engine } = await setup(t, origin);

  await engine.connect(doc, 'owner', allowed);
  engine.disconnect('project');
  const shared = new Y.Doc();
  Y.applyUpdate(shared, Y.encodeStateAsUpdate(doc));
  r.replies.push({ status: 409, body: { error: 'session_lost' } });
  await engine.connect(shared, 'collaborator', allowed);

  const confirmations = r.calls.filter(call => call.path.endsWith('/design'));
  assert.equal(confirmations.length, 2);
  for (const { body } of confirmations) assert.deepEqual(body, {
    unit: ownerDesign.unit, type: ownerDesign.type, confirm: true,
    timepointOrder: timepoints.map(point => point.label), followUp,
  });
  assert.deepEqual(shared.getMap('nexo').get('design'), ownerDesign);
});
test('a design confirmed later on the board wins over the one in the settings', async t => {
  const origin = { adminDatasetId: 'synthetic-dataset', settings: { samples: ['sample'], design: { unit: 'Animal', type: 'paired', confirmed: true } } };
  const { r, doc, engine } = await setup(t, origin);
  doc.getMap('meta').set('design', { unit: 'Donor', type: 'independent', confirmed: true });
  await engine.connect(doc, 'a', allowed);
  assert.deepEqual(r.calls.find(c => c.path.endsWith('/design')).body, { unit: 'Donor', type: 'independent', confirm: true });
});
test('capacity publishes waiting and retries after Retry-After', async t => {
  const { r, doc, engine } = await setup(t);
  r.replies.push({ status: 503, headers: { 'Retry-After': '0' }, body: { error: 'capacity' } });
  const states = []; doc.getMap('meta').observe(() => states.push(doc.getMap('meta').get('engineStatus')));
  await engine.connect(doc, 'a');
  assert.ok(states.includes('waiting'));
  assert.equal(r.calls.filter(c => c.path === '/api/v1/sessions').length, 2);
  assert.equal(doc.getMap('meta').get('engineStatus'), 'ready');
});

// FIX-PROD-B 3: the journal's "Unexpected end of JSON input" was R's answer without a body read as JSON.
test('an empty answer from R is not a JSON error', async t => {
  const { r, doc, engine } = await setup(t);
  await engine.connect(doc, 'person');
  r.replies.push({ raw: '' });
  await engine.renew('project');
  assert.equal(r.calls.at(-1).path, '/api/v1/sessions/generation.1/lease');
});
test('an empty refusal from R fails with its status, not a JSON parse error', async t => {
  const { r, doc, engine } = await setup(t);
  await engine.connect(doc, 'person');
  r.replies.push({ status: 502, raw: '' });
  await assert.rejects(engine.renew('project'), { status: 502, message: 'R answered 502' });
});
test('a changed engine generation reopens by origin', async t => {
  const { r, doc, engine } = await setup(t);
  await engine.connect(doc, 'a');
  r.replies.push({ body: { generation: 'restarted' } });
  await engine.renew('project');
  assert.equal(doc.getMap('meta').get('session').id, 'generation.2');
});

test('a reconnect after the document was reloaded writes to the new document', async t => {
  const { r, doc, engine } = await setup(t);
  await engine.connect(doc, 'a');
  engine.disconnect('project');
  const reloaded = new Y.Doc(); Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(doc));
  r.replies.push({ body: { generation: 'restarted' } });
  await engine.connect(reloaded, 'a');
  assert.equal(reloaded.getMap('meta').get('session').id, 'generation.2');
});

// Astra #3: the sidecar, not the first opener, seeds a project board, from R's open answer.
test('first connect fills an empty board from R open answer in one server transaction', async t => {
  const { r, doc, engine } = await setup(t);
  const finished = { url: 'data:image/png;base64,AA==' };
  r.replies.push({ body: { sessionId: 'generation.1', generation: 'generation', engineRevision: 1,
    canvas: { version: '1', libraryHidden: false, document: null, tabs: null, nodes: [{ kind: 'plot', id: 'n1', x: 0, y: 0,
      width: 100, height: 100, label: 'Lipid', visual: {}, finished, instance: { id: 'card', source: 'lipid', inputs: { lipid: 'PC 34:1' } } }] },
    nexo: { version: 1, nodes: { n1: { inputs: {}, actions: [] } } } } });
  const seeds = [];
  doc.on('afterTransaction', tx => { if (tx.changed.has(doc.getMap('nodes'))) seeds.push({ origin: tx.origin, meta: tx.changed.has(doc.getMap('meta')) }); });
  await engine.connect(doc, 'person');
  assert.deepEqual(doc.getMap('nodes').get('n1').get('finished'), finished);
  assert.equal(doc.getMap('nodes').get('n1').get('instance').get('inputs').get('lipid'), 'PC 34:1');
  assert.equal(doc.getMap('canvas').get('version'), '1');
  assert.deepEqual(seeds, [{ origin: 'server', meta: true }]);
});
test('session_lost recovery replays the Nexo inputs and actions of a fixed dashboard card without creating it', async t => {
  const { r, doc, engine } = await setup(t);
  doc.getMap('nodes').set('results_dashboard-plot_violin', new Y.Map([['id', 'results_dashboard-plot_violin'], ['kind', 'plot']]));
  doc.getMap('nexo').set('nodes', new Y.Map([['results_dashboard-plot_violin',
    new Y.Map([['inputs', { violin_lipid: 'PE 36:2' }], ['actions', ['run']]])]]));
  await engine.connect(doc, 'a');
  r.replies.push({ status: 409, body: { error: 'session_lost' } });
  await engine.renew('project');
  const recovery = r.calls.slice(r.calls.findIndex(c => c.path === '/api/v1/sessions/generation.1/lease') + 1);
  assert.deepEqual(recovery.filter(c => c.path.includes('/cards')).map(c => [c.method, c.path, c.body]), [
    ['PATCH', '/api/v1/sessions/generation.2/cards/tcinstance_v0_violin', { inputs: { violin_lipid: 'PE 36:2' } }],
    ['POST', '/api/v1/sessions/generation.2/cards/tcinstance_v0_violin/replay', { actions: ['run'] }],
  ]);
});
test('the project queue length is published as meta.engineQueue while jobs wait, 0 when idle', async t => {
  const { doc, engine } = await setup(t);
  await engine.connect(doc, 'a');
  const seen = [], origins = [];
  doc.getMap('meta').observe((event, tx) => { if (event.keysChanged.has('engineQueue')) { seen.push(doc.getMap('meta').get('engineQueue')); origins.push(tx.origin); } });
  let release; const held = new Promise(resolve => { release = resolve; });
  const first = engine.run('project', () => held), second = engine.run('project', async () => {});
  assert.deepEqual(seen, [1, 2]);
  release(); await Promise.all([first, second]);
  assert.deepEqual(seen, [1, 2, 1, 0]);
  assert.ok(origins.every(origin => origin === 'server'));
});

test('a queue length left in the document by a crash is reset when the engine opens', async t => {
  const { doc, engine } = await setup(t);
  doc.getMap('meta').set('engineQueue', 3);
  await engine.connect(doc, 'a');
  assert.equal(doc.getMap('meta').get('engineQueue'), 0);
});

// Admin 0058 and the second review of 2026-12-05, finding 3: whether the person connecting may have the project's
// source version is asked at every connect, also when the session a staff member opened is reused and when the board
// is a restored checkpoint of that dataset.
test('each connect asks for the person connecting: a refused one never reuses the session a staff member opened', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'ds-legacy', settings: { samples: ['s1'] } });
  const asked = [];
  const as = answer => async (id, workspace) => { asked.push([id, workspace, answer]); return answer; };
  await engine.connect(doc, 'staff', as(true));
  const count = r.calls.length;
  await assert.rejects(engine.connect(doc, 'client', as(false)), /dataset_not_found/);
  assert.equal(r.calls.length, count);
  // The staff connect and its open each asked (true); the client's connect asked once (false) and stopped there.
  assert.deepEqual(asked, [['ds-legacy', 'lab', true], ['ds-legacy', 'lab', true], ['ds-legacy', 'lab', false]]);
});
test('a restored checkpoint of a dataset project asks too before R opens it', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'ds-legacy', checkpointId: 'chk-1' });
  await assert.rejects(engine.connect(doc, 'client', async () => false), /dataset_not_found/);
  assert.equal(r.calls.length, 0);
  const made = await setup(t, { checkpointId: 'chk-2', sourceDatasetId: 'ds-legacy' });
  await assert.rejects(made.engine.connect(made.doc, 'client', async () => false), /dataset_not_found/);
  assert.equal(made.r.calls.length, 0);
});

// Admin 0058 and the third review of 2026-12-05, finding 8: recovery is authorised by a person still connected, and a
// re-preparation by the person acting, never by the stored answer of whoever connected last.
test('recovery after the last connecting person left is authorised by a person still connected', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'ds-current', settings: { samples: ['s1'] } });
  let visitorValid = true;
  await engine.connect(doc, 'staff', async () => true, 'socket-staff');
  await engine.connect(doc, 'visitor', async () => visitorValid, 'socket-visitor');
  engine.disconnect('project', 'socket-visitor');
  visitorValid = false; // the visitor's token expired after it left
  r.replies.push({ status: 409, body: { error: 'session_lost' } });
  const opens = r.calls.filter(c => c.path === '/api/v1/datasets/sessions').length;
  await engine.renew('project');
  const reopened = r.calls.filter(c => c.path === '/api/v1/datasets/sessions');
  assert.equal(reopened.length, opens + 1);
  assert.equal(JSON.parse(Buffer.from(reopened.at(-1).token.split('.')[1], 'base64url')).actor, 'staff');
});
test('a re-preparation is authorised by the person acting, not by the last connection', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'ds-current', settings: { samples: ['s1'] } });
  let lastValid = true;
  await engine.connect(doc, 'last', async () => lastValid, 'socket-last');
  lastValid = false;
  const opens = () => r.calls.filter(c => c.path === '/api/v1/datasets/sessions').length, before = opens();
  await engine.run('project', ({ reopen }) => reopen({ samples: ['s1'] }, { actor: 'acting', allowed: async () => true }));
  assert.equal(opens(), before + 1);
  await assert.rejects(engine.run('project', ({ reopen }) => reopen({ samples: ['s1'] }, { actor: 'refused', allowed: async () => false })), /dataset_not_found/);
  assert.equal(opens(), before + 1);
});

// Review 2 (docs/admin/nexo-client-enable-checklist.md): R records each new checkpoint's source and opens it for the
// sidecar only with that source named. A board that did not know it (its Collab version row pruned, a checkpoint saved
// outside Collab) learns it from R's 409, has the person the session is for authorised for it, and keeps it.
const recorded = { status: 409, body: { error: 'checkpoint_source', source: 'ds-recorded' } };
test('R names the source it recorded for a checkpoint the board did not know: authorised, then kept on the board', async t => {
  const { r, doc, engine } = await setup(t, { checkpointId: 'chk-pruned' });
  r.replies.push(recorded);
  const asked = [];
  await engine.connect(doc, 'staff', async id => { asked.push(id); return true; });
  const opens = r.calls.filter(c => c.path === '/api/v1/sessions');
  assert.deepEqual(opens.map(c => c.body.collab.source), [undefined, 'ds-recorded']);
  assert.deepEqual(asked, ['ds-recorded']);
  assert.deepEqual(doc.getMap('meta').get('origin'), { checkpointId: 'chk-pruned', sourceDatasetId: 'ds-recorded' });
  assert.equal(doc.getMap('meta').get('engineStatus'), 'ready');
});
test('a person not allowed the source R recorded opens nothing and the board is unchanged', async t => {
  const { r, doc, engine } = await setup(t, { checkpointId: 'chk-pruned' });
  r.replies.push(recorded);
  await assert.rejects(engine.connect(doc, 'client', async () => false), { code: 'dataset_not_found' });
  assert.equal(r.calls.filter(c => c.path === '/api/v1/sessions').length, 1);
  assert.deepEqual(doc.getMap('meta').get('origin'), { checkpointId: 'chk-pruned' });
});
test('a board whose known source R contradicts opens nothing', async t => {
  const { r, doc, engine } = await setup(t, { checkpointId: 'chk-1', sourceDatasetId: 'ds-board' });
  r.replies.push(recorded);
  await assert.rejects(engine.connect(doc, 'staff', allowed), { code: 'dataset_not_found' });
  assert.equal(r.calls.filter(c => c.path === '/api/v1/sessions').length, 1);
  assert.deepEqual(doc.getMap('meta').get('origin'), { checkpointId: 'chk-1', sourceDatasetId: 'ds-board' });
});

// Quick check 2: rebuilding an EXISTING board's R session from its dataset (recovery without a checkpoint, a
// re-preparation) asks R for the staff reopen read (Admin 0060) when the person it is for is lab staff, so a retired
// source still opens for them; anyone else, and every checkpoint open, keeps the released-only reader.
test('recovery and re-preparation for lab staff ask R for the staff reopen read; a first open and a client member do not', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'ds-retired', settings: { samples: ['s1'] } });
  const opens = () => r.calls.filter(c => c.path === '/api/v1/datasets/sessions');
  await engine.connect(doc, 'staff', allowed, 'socket-staff', async () => true);
  assert.deepEqual(opens().at(-1).body.collab, { project: 'project', workspace: 'lab' }); // the project's first open: a fresh load
  r.replies.push({ status: 409, body: { error: 'session_lost' } });
  await engine.renew('project');
  assert.equal(opens().length, 2);
  assert.deepEqual(opens().at(-1).body.collab, { project: 'project', workspace: 'lab', reopen: 'staff' });
  await engine.run('project', ({ reopen }) => reopen({ samples: ['s1'] }, { actor: 'client', allowed, staff: async () => false }));
  assert.deepEqual(opens().at(-1).body.collab, { project: 'project', workspace: 'lab' });
  await engine.run('project', ({ reopen }) => reopen({ samples: ['s1'] }, { actor: 'staff', allowed, staff: async () => true }));
  assert.deepEqual(opens().at(-1).body.collab, { project: 'project', workspace: 'lab', reopen: 'staff' });
  const member = await setup(t, { adminDatasetId: 'ds-current', settings: { samples: ['s1'] } });
  await member.engine.connect(member.doc, 'client', allowed, 'socket-client', async () => false);
  member.r.replies.push({ status: 409, body: { error: 'session_lost' } });
  await member.engine.renew('project');
  const memberOpens = member.r.calls.filter(c => c.path === '/api/v1/datasets/sessions');
  assert.equal(memberOpens.length, 2);
  assert.deepEqual(memberOpens.at(-1).body.collab, { project: 'project', workspace: 'lab' });
});
test('a checkpoint open never asks for the staff reopen read', async t => {
  const { r, doc, engine } = await setup(t, { checkpointId: 'chk-1', sourceDatasetId: 'ds-retired' });
  await engine.connect(doc, 'staff', allowed, 'socket-staff', async () => true);
  assert.deepEqual(r.calls[0].body.collab, { project: 'project', workspace: 'lab', source: 'ds-retired' });
});
// P4 (docs/integration/nexo-behaviour/P0-ANSWERS.md, notes for P4): R refuses a behaviour dataset or checkpoint in a
// shared project with 422 {error: 'unprocessable', reason: 'kind_not_supported'}. The board says so in meta
// (engineStatus 'unsupported', engineReason) instead of a generic failure, and the lease timer does not ask R again every
// minute while the same people stay; a later connect after everyone left asks once more.
for (const origin of [{ adminDatasetId: 'synthetic-dataset' }, { checkpointId: 'synthetic' }]) {
  test(`a kind_not_supported answer marks the board unsupported and is not retried (${Object.keys(origin)[0]})`, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { r, doc, engine } = await setup(t, origin);
    r.replies.push({ status: 422, body: { error: 'unprocessable', reason: 'kind_not_supported', message: 'synthetic' } });
    await assert.rejects(engine.connect(doc, 'a', allowed), e => e.code === 'kind_not_supported' && e.status === 422);
    const meta = doc.getMap('meta');
    assert.equal(meta.get('engineStatus'), 'unsupported');
    assert.equal(meta.get('engineReason'), 'kind_not_supported');
    assert.equal(meta.has('session'), false);
    const count = r.calls.length;
    t.mock.timers.tick(180_000); await engine.idle('project');
    assert.equal(r.calls.length, count);
    engine.disconnect('project');
    r.replies.push({ status: 422, body: { error: 'unprocessable', reason: 'kind_not_supported', message: 'synthetic' } });
    await assert.rejects(engine.connect(doc, 'b', allowed), e => e.code === 'kind_not_supported');
    assert.equal(r.calls.length, count + 1);
  });
}
// P4ASTRA-18 / P4SOL-14: the second open of a checkpoint whose source R named (409 checkpoint_source) is refused the same
// way, and is marked the same way.
test('a checkpoint R refuses as kind_not_supported after naming its source marks the board unsupported', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { r, doc, engine } = await setup(t, { checkpointId: 'chk-pruned' });
  r.replies.push(recorded, { status: 422, body: { error: 'unprocessable', reason: 'kind_not_supported', message: 'synthetic' } });
  await assert.rejects(engine.connect(doc, 'staff', allowed), e => e.code === 'kind_not_supported' && e.status === 422);
  const meta = doc.getMap('meta');
  assert.equal(r.calls.filter(c => c.path === '/api/v1/sessions').length, 2);
  assert.equal(meta.get('engineStatus'), 'unsupported');
  assert.equal(meta.get('engineReason'), 'kind_not_supported');
  const count = r.calls.length;
  t.mock.timers.tick(180_000); await engine.idle('project');
  assert.equal(r.calls.length, count);
});
// P4SOL-14: a kind_not_supported answered to an open the lease timer started (here a lost session) leaves the board
// unsupported: the timer never writes 'error' over it, and later renewals neither ask R nor change it.
test('a kind_not_supported answered during a timer renewal stays the board status', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'synthetic-dataset' });
  await engine.connect(doc, 'a', allowed);
  const meta = doc.getMap('meta');
  assert.equal(meta.get('engineStatus'), 'ready');
  r.replies.push({ status: 409, body: { error: 'session_lost' } },
    { status: 422, body: { error: 'unprocessable', reason: 'kind_not_supported', message: 'synthetic' } });
  t.mock.timers.tick(60_000); await engine.idle('project'); await new Promise(setImmediate);
  assert.equal(meta.get('engineStatus'), 'unsupported');
  assert.equal(meta.get('engineReason'), 'kind_not_supported');
  const count = r.calls.length;
  t.mock.timers.tick(180_000); await engine.idle('project'); await new Promise(setImmediate);
  assert.equal(r.calls.length, count);
  assert.equal(meta.get('engineStatus'), 'unsupported');
  engine.disconnect('project');
  r.replies.push({ status: 409, body: { error: 'session_lost' } }); // the session the board still names is gone in R
  await engine.connect(doc, 'b', allowed); // after everyone left, R is asked again (here it opens)
  assert.equal(meta.get('engineStatus'), 'ready');
  assert.equal(meta.get('session').id, 'generation.3');
  // P4R2ASTRA-23: the recovered board keeps no earlier refusal's reason.
  assert.equal(meta.get('engineReason') ?? null, null);
});
test('another 422 keeps the generic failure and the board is not marked unsupported', async t => {
  const { r, doc, engine } = await setup(t, { adminDatasetId: 'synthetic-dataset' });
  r.replies.push({ status: 422, body: { error: 'unprocessable', reason: 'dataset_invalid', message: 'synthetic' } });
  await assert.rejects(engine.connect(doc, 'a', allowed), e => e.code === 'unprocessable' && e.reason === 'dataset_invalid');
  assert.equal(doc.getMap('meta').has('engineStatus'), false);
  await engine.connect(doc, 'b', allowed);
  assert.equal(doc.getMap('meta').get('session').id, 'generation.2');
});
