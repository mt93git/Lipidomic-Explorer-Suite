// Sample sync risks W4e, second review (Codex astra): who may change a board's preparation. A client member whose client
// does not prepare (members_prepare off) keeps opening and reading the lab's board, but may neither confirm another
// design nor restore a version prepared differently (ASTR9); the permission is read again from Admin before each such
// operation, not from the 60 s identity cache (ASTR2-E). A project outside the caller's scope is not found (ASTR11); an
// uploaded workbook must exist in the project's workspace (ASTR12); Admin's Home asks for the client's workspace
// (ASTR1-D). Fake Admin and fake R at the HTTP edge; synthetic ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as Y from 'yjs';
import { fakeR } from './fake-r.mjs';
import { fakePostgrest } from './fake-postgrest.mjs';
import { openDatabase } from '../src/db.mjs';
import { createAuth } from '../src/auth.mjs';
import { createEngine } from '../src/engine.mjs';
import { createCommits } from '../src/commits.mjs';
import { createVersions } from '../src/versions.mjs';
import { replaceBoard } from '../src/board.mjs';
import { start } from '../src/server.mjs';

const clientA = 'aaaaaaaa-0000-4000-8000-00000000000a', clientB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const workspaceA = `nexo-client-${clientA}`, workspaceB = `nexo-client-${clientB}`;
const ofA = 'da000000-0000-4000-8000-0000000000a1', ofA2 = 'da000000-0000-4000-8000-0000000000a2', ofB = 'db000000-0000-4000-8000-0000000000b1';
const released = (dataset_id, client_id) => ({ dataset_id, order_code: 'SYN001', version: 1, client_id, storage_path: `released/${dataset_id}.xlsx`, sha256: '0'.repeat(64), members_prepare: true });
const settings = { samples: ['S1', 'S2', 'S3'], outlierTreatments: { S3: 'remove' } };

// --- ASTR9 and ASTR2-E on the board: intents run with the person's current Admin rows. ---
async function board(t) {
  const callers = {
    staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }],
    owner: [{ caller: 'owner-id', caller_view: 'client', client_id: clientA, members_prepare: false }],
  };
  const admin = await fakePostgrest(callers, { datasets: [released(ofA, clientA)] }); t.after(() => admin.close());
  const r = await fakeR(); t.after(() => r.close());
  const { db } = openDatabase(':memory:'); t.after(() => db.close());
  db.prepare("INSERT INTO projects (id, workspace, origin_kind, origin_id, created_by) VALUES ('project', ?, 'dataset', ?, 'owner-id')").run(workspaceA, ofA);
  const doc = new Y.Doc();
  for (const [key, value] of Object.entries({ project: 'project', workspace: workspaceA, origin: { adminDatasetId: ofA, settings } })) doc.getMap('meta').set(key, value);
  replaceBoard(doc, { version: '1', libraryHidden: false, nodes: [], document: null, tabs: null }, { version: 1, nodes: {} });
  const engine = createEngine({ apiUrl: r.url, secret: randomBytes(32).toString('hex') }); t.after(() => engine.close());
  await engine.connect(doc, 'staff-id', async () => true);
  const versions = createVersions({ db, engine, connected: () => new Set() }); t.after(() => versions.close());
  const auth = createAuth({ restUrl: admin.url, anonKey: 'test', db, log: () => {} });
  const onStateless = createCommits({ engine, auth, roles: { effectiveRole: (_project, who) => who.staff ? 'editor' : 'owner' } });
  let n = 0;
  const send = (kind, payload, token) => new Promise(resolve => {
    const identity = { userId: `${token}-id`, displayName: token, kind: token === 'staff' ? 'staff' : 'client', role: 'owner' };
    const connection = { context: { identity, token }, sendStateless: answer => resolve(JSON.parse(answer)) };
    void onStateless({ connection, document: doc, payload: JSON.stringify({ type: 'intent', intentId: `i-${++n}`, kind, target: {}, payload, baseRevision: 1 }) });
  });
  const rows = () => db.prepare('SELECT * FROM versions WHERE project = ? ORDER BY rowid').all('project');
  return { r, doc, send, rows, callers, admin };
}
const refusedFor = (answer, reason) => assert.deepEqual([answer.type, answer.reason], ['refused', reason]);

test('ASTR9: a client member whose client does not prepare cannot confirm another design; one that prepares can', async t => {
  const { r, doc, send, callers } = await board(t);
  const designs = () => r.calls.filter(c => c.path.endsWith('/design')).length;
  refusedFor(await send('design', { unit: 'sample', type: 'independent' }, 'owner'), 'lab_prepares');
  assert.equal(designs(), 0);
  assert.equal(doc.getMap('meta').get('design'), undefined);
  callers.owner[0].members_prepare = true;
  r.replies.push({ body: { unit: 'sample', type: 'independent', confirmed: true } });
  assert.equal((await send('design', { unit: 'sample', type: 'independent' }, 'owner')).type, 'intent-result');
  assert.equal(designs(), 1);
});

test('ASTR2-E: revoking members_prepare takes effect at the next design, not after the identity cache expires', async t => {
  const { r, send, callers } = await board(t);
  callers.owner[0].members_prepare = true;
  r.replies.push({ body: { unit: 'sample', type: 'independent', confirmed: true } });
  assert.equal((await send('design', { unit: 'sample', type: 'independent' }, 'owner')).type, 'intent-result');
  callers.owner[0].members_prepare = false;
  refusedFor(await send('design', { unit: 'sample', type: 'paired' }, 'owner'), 'lab_prepares');
});

test('ASTR9: a client owner who does not prepare restores only a version prepared as the board is now', async t => {
  const { r, doc, send, rows } = await board(t);
  assert.equal((await send('save', { name: 'Synthetic' }, 'staff')).type, 'intent-result');
  const versionId = rows()[0].id, origin = () => doc.getMap('meta').get('origin');
  // The version reopens with S3 back in (prepared before the lab excluded it): another preparation.
  r.open.preparedSamples = ['S1', 'S2', 'S3'];
  refusedFor(await send('restore', { versionId }, 'owner'), 'lab_prepares');
  assert.deepEqual(origin(), { adminDatasetId: ofA, settings });
  // The same preparation (S3 still out), and the same design: a plain restore of the board.
  r.open.preparedSamples = ['S2', 'S1'];
  assert.equal((await send('restore', { versionId }, 'owner')).type, 'intent-result');
  assert.equal(typeof origin().checkpointId, 'string');
  // A version whose design differs is another preparation too.
  r.open.design = { unit: 'sample', type: 'paired', confirmed: true };
  refusedFor(await send('restore', { versionId }, 'owner'), 'lab_prepares');
  // Lab staff restore any version.
  r.open.preparedSamples = ['S1', 'S2', 'S3'];
  assert.equal((await send('restore', { versionId }, 'staff')).type, 'intent-result');
});

// --- The project routes. ---
async function routes(t) {
  const callers = {
    staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }],
    'a-prepares': [{ caller: 'a-id', caller_view: 'client', client_id: clientA, members_prepare: true }],
    'b-prepares': [{ caller: 'b-id', caller_view: 'client', client_id: clientB, members_prepare: true }],
  };
  const admin = await fakePostgrest(callers, { datasets: [released(ofA, clientA), released(ofA2, clientA), released(ofB, clientB)] });
  const r = await fakeR();
  const server = await start({ port: 0, dbPath: ':memory:', restUrl: admin.url, anonKey: 'test', apiUrl: r.url, serviceSecret: randomBytes(32).toString('hex') });
  t.after(async () => { await server.close(); await r.close(); await admin.close(); });
  const request = (method, suffix, body, token) => fetch(`${server.httpUrl}/collab/projects${suffix}`, { method,
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': token }, body: body && JSON.stringify(body) });
  const create = async (token, workspace, id, extra = {}) => {
    const response = await request('POST', '', { workspace, origin: { kind: 'dataset', id }, settings: { samples: ['S1'] }, ...extra }, token);
    return { status: response.status, value: await response.json() };
  };
  return { r, callers, request, create };
}

test('ASTR11: another client\'s project, read by its id or named as the workspace, is not found', async t => {
  const { request, create } = await routes(t);
  const { value: { projectId } } = await create('staff', workspaceB, ofB);
  for (const suffix of [`/${projectId}`, `/${projectId}/versions`, `/${projectId}/members`]) {
    const response = await request('GET', suffix, undefined, 'a-prepares');
    assert.deepEqual([response.status, await response.json()], [404, { error: 'unknown_project' }]);
  }
  const unknown = await request('GET', '/00000000-0000-4000-8000-000000000999', undefined, 'a-prepares');
  assert.deepEqual([unknown.status, await unknown.json()], [404, { error: 'unknown_project' }]);
  assert.deepEqual(await create('a-prepares', workspaceB, ofB), { status: 404, value: { error: 'dataset_not_found' } });
});

test('ASTR12: an uploaded workbook makes a project only when R has it in that workspace', async t => {
  const { r, create } = await routes(t);
  const mine = 'upload-00000000-0000-4000-8000-000000000001', theirs = 'upload-00000000-0000-4000-8000-000000000002';
  r.uploads.set(mine, workspaceA); r.uploads.set(theirs, workspaceB);
  assert.deepEqual(await create('a-prepares', workspaceA, 'upload-00000000-0000-4000-8000-0000000000ff'), { status: 404, value: { error: 'dataset_not_found' } });
  assert.deepEqual(await create('a-prepares', workspaceA, theirs), { status: 404, value: { error: 'dataset_not_found' } });
  assert.equal((await create('a-prepares', workspaceA, mine)).status, 201);
});

test('ASTR2-E: a revoked members_prepare refuses the next new project at once', async t => {
  const { callers, create } = await routes(t);
  assert.equal((await create('a-prepares', workspaceA, ofA)).status, 201);
  callers['a-prepares'][0].members_prepare = false;
  assert.deepEqual(await create('a-prepares', workspaceA, ofA2), { status: 403, value: { error: 'lab_prepares' } });
});

test('ASTR1-D: ?dataset=<id>&workspace=<w> answers that workspace\'s project, not a newer one elsewhere', async t => {
  const { request, create } = await routes(t);
  const { value: { projectId } } = await create('staff', workspaceA, ofA);
  assert.equal((await create('staff', 'nexo-lab-synthetic', ofA)).status, 201);
  const answer = await request('GET', `?dataset=${ofA}&workspace=${workspaceA}`, undefined, 'staff');
  assert.deepEqual((({ projectId: id, workspace, settings: s }) => ({ id, workspace, s }))(await answer.json()), { id: projectId, workspace: workspaceA, s: { samples: ['S1'] } });
  const none = await request('GET', `?dataset=${ofA}&workspace=${workspaceB}`, undefined, 'staff');
  assert.equal(none.status, 404);
});
