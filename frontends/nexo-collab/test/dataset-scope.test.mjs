// A project's dataset is authorized against the caller and the workspace (admin.nexo_dataset_for_caller, migration
// 0048): a client's workspace holds only that client's released datasets, and R (which fetches a project's dataset with
// the lab's reader) is never asked for another one. Fake Admin and fake R at the HTTP edge; synthetic ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { fakePostgrest } from './fake-postgrest.mjs';
import { fakeR } from './fake-r.mjs';
import { openDatabase } from '../src/db.mjs';
import { start } from '../src/server.mjs';

const clientA = 'aaaaaaaa-0000-4000-8000-00000000000a', clientB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const workspaceA = `nexo-client-${clientA}`, lab = 'nexo-lab-synthetic';
const ofA = 'da000000-0000-4000-8000-0000000000a1', ofB = 'db000000-0000-4000-8000-0000000000b1';
const unknown = 'dc000000-0000-4000-8000-0000000000c1';
// Admin 0058: a version of client A built before pseudonyms (nexo_dataset_for_caller answers a client nothing for it,
// lab staff still get it).
const legacyOfA = 'dd000000-0000-4000-8000-0000000000d1';
// A version of client A superseded since (no RPC answers anyone for it; lab staff keep their boards of it).
const supersededOfA = 'df000000-0000-4000-8000-0000000000f1';
const released = (dataset_id, client_id) => ({ dataset_id, order_code: 'SYN001', version: 1, client_id,
  storage_path: `released/${dataset_id}.xlsx`, sha256: '0'.repeat(64), members_prepare: true });
const callers = { staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }],
  'a-prepares': [{ caller: 'a-id', caller_view: 'client', client_id: clientA, members_prepare: true }],
  'a-viewer': [{ caller: 'a-viewer-id', caller_view: 'client', client_id: clientA, members_prepare: false }] };
const settings = { samples: ['sample'], normalizationMethod: 'none' };
const opened = r => r.calls.filter(c => c.path === '/api/v1/datasets/sessions').map(c => c.body.adminDatasetId);
const asked = admin => admin.calls.filter(c => c.url === '/rpc/nexo_dataset_for_caller').map(c => JSON.parse(c.body).p_dataset_id);

// `before(db)`: rows written as an earlier version of the sidecar would have left them.
async function setup(t, before) {
  const admin = await fakePostgrest(callers, { datasets: [released(ofA, clientA), released(ofB, clientB), { ...released(legacyOfA, clientA), pseudonymised: false },
    { ...released(supersededOfA, clientA), status: 'superseded' }] });
  const r = await fakeR();
  const dir = mkdtempSync(join(tmpdir(), 'nexo-collab-scope-')), dbPath = join(dir, 'collab.db');
  if (before) { const { db } = openDatabase(dbPath); before(db); db.close(); }
  const server = await start({ port: 0, dbPath, restUrl: admin.url, anonKey: 'test', apiUrl: r.url, serviceSecret: randomBytes(32).toString('hex') });
  t.after(async () => { await server.close(); await r.close(); await admin.close(); rmSync(dir, { recursive: true, force: true }); });
  const create = (token, workspace, id) => fetch(`${server.httpUrl}/collab/projects`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': token },
    body: JSON.stringify({ workspace, origin: { kind: 'dataset', id }, settings }) });
  const connect = (project, token) => new Promise((resolve, reject) => {
    const provider = new HocuspocusProvider({ url: `${server.wsUrl}/collab`, name: project, token,
      onSynced: () => resolve(provider), onAuthenticationFailed: ({ reason }) => reject(new Error(reason)) });
    t.after(() => provider.destroy());
  });
  const get = (token, path) => fetch(`${server.httpUrl}/collab/projects${path}`, { headers: { 'X-Nexo-Admin-Token': token } });
  const createFrom = (token, workspace, checkpoint) => fetch(`${server.httpUrl}/collab/projects`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': token },
    body: JSON.stringify({ workspace, origin: { kind: 'checkpoint', id: checkpoint } }) });
  return { admin, r, create, connect, get, createFrom, server };
}
// A project as POST /collab/projects wrote it before the dataset was authorized: the row and the document's meta.
const legacy = (project, workspace, id) => db => {
  db.prepare("INSERT INTO projects (id, workspace, origin_kind, origin_id, created_by) VALUES (?, ?, 'dataset', ?, 'a-id')").run(project, workspace, id);
  const doc = new Y.Doc(), meta = doc.getMap('meta');
  meta.set('project', project); meta.set('workspace', workspace); meta.set('origin', { adminDatasetId: id, settings });
  db.prepare("INSERT INTO documents (name, data, updated_at) VALUES (?, ?, '2026-01-01T00:00:00.000Z')").run(project, Y.encodeStateAsUpdate(doc));
};
// Until R was asked for a dataset or Admin was asked about one, then a moment for whatever follows.
async function settled({ admin, r }) {
  for (let i = 0; i < 100 && !opened(r).length && !asked(admin).length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  await new Promise(resolve => setTimeout(resolve, 200));
}

test('a member who prepares cannot start a project in its workspace from another client\'s dataset', { timeout: 15_000 }, async t => {
  const s = await setup(t);
  const response = await s.create('a-prepares', workspaceA, ofB);
  const body = await response.json();
  // Where a project was created, the person opens its board: R is then asked for the dataset.
  if (body.projectId) { await s.connect(body.projectId, 'a-prepares'); await settled(s); }
  assert.deepEqual({ status: response.status, body, opened: opened(s.r) }, { status: 404, body: { error: 'dataset_not_found' }, opened: [] });
});

test('a dataset of another client and one Admin does not know answer the same', async t => {
  const s = await setup(t);
  const other = await s.create('a-prepares', workspaceA, ofB), none = await s.create('a-prepares', workspaceA, unknown);
  assert.deepEqual([other.status, await other.json()], [404, { error: 'dataset_not_found' }]);
  assert.deepEqual([none.status, await none.json()], [404, { error: 'dataset_not_found' }]);
  assert.equal((await s.create('a-prepares', workspaceA, 'not-a-dataset-id')).status, 404);
});

test('a member who prepares starts a project from its own client\'s dataset and R opens it', { timeout: 15_000 }, async t => {
  const s = await setup(t);
  const response = await s.create('a-prepares', workspaceA, ofA);
  assert.equal(response.status, 201);
  await s.connect((await response.json()).projectId, 'a-prepares'); await settled(s);
  assert.deepEqual(opened(s.r), [ofA]);
});

test('lab staff cannot put one client\'s dataset in another client\'s workspace', async t => {
  const s = await setup(t);
  const response = await s.create('staff', workspaceA, ofB);
  assert.deepEqual([response.status, await response.json()], [404, { error: 'dataset_not_found' }]);
  assert.equal((await s.create('staff', workspaceA, ofA)).status, 201);
  assert.equal((await s.create('staff', lab, ofB)).status, 201);
});

// W4e second review (ASTR12): R is asked whether it holds the workbook in that workspace; an invented id is not found.
test('an uploaded workbook is left to R, which resolves it only inside its workspace', async t => {
  const s = await setup(t);
  assert.equal((await s.create('a-prepares', workspaceA, 'upload-00000000-0000-4000-8000-000000000001')).status, 404);
  s.r.uploads.set('upload-00000000-0000-4000-8000-000000000001', workspaceA);
  assert.equal((await s.create('a-prepares', workspaceA, 'upload-00000000-0000-4000-8000-000000000001')).status, 201);
  assert.deepEqual(asked(s.admin), []);
});

test('an earlier project of another client\'s dataset is not handed out for that dataset', async t => {
  const s = await setup(t, legacy('00000000-0000-4000-8000-00000000000f', workspaceA, ofB));
  for (const token of ['a-prepares', 'a-viewer']) {
    const response = await s.create(token, workspaceA, ofB);
    assert.deepEqual([response.status, await response.json()], [404, { error: 'dataset_not_found' }]);
  }
});

test('an earlier project of another client\'s dataset never has R fetch it: its admission is refused', { timeout: 15_000 }, async t => {
  const project = '00000000-0000-4000-8000-00000000000f';
  const s = await setup(t, legacy(project, workspaceA, ofB));
  await assert.rejects(s.connect(project, 'a-prepares'), /dataset_not_found|permission-denied|Unauthorized/); await settled(s);
  assert.deepEqual(opened(s.r), []);
});

// Admin 0058: Admin is asked once per person (each admission and each engine connect of that person share one answer
// for 60 s), no longer once per project; R still opens the dataset once.
test('an earlier project of the workspace\'s own dataset opens, asking Admin once per person', { timeout: 15_000 }, async t => {
  const project = '00000000-0000-4000-8000-00000000000e';
  const s = await setup(t, legacy(project, workspaceA, ofA));
  await s.connect(project, 'a-viewer'); await settled(s);
  await s.connect(project, 'a-prepares'); await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(opened(s.r), [ofA]);
  assert.deepEqual(asked(s.admin), [ofA, ofA]);
});

// Admin 0058 and the second review of 2026-12-05, finding 3: the source version's privacy is checked on every open, not
// only the first. A project of a version without pseudonyms, and every project made from its checkpoints, is lab
// staff's only: on each lookup, at each WebSocket admission (also after a staff member opened its R session), and R is
// never asked for it on a client's behalf.
const legacyProject = '00000000-0000-4000-8000-0000000000d0';
const withVersion = (project, checkpoint) => db => db.prepare("INSERT INTO versions (id, project, kind, name, checkpoint_id, actor) VALUES ('v-legacy', ?, 'named', 'Synthetic', ?, 'staff-id')").run(project, checkpoint);
const both = (...fns) => db => { for (const fn of fns) fn(db); };

test('a project of a version without pseudonyms is not found for a client on any lookup; lab staff find it', async t => {
  const s = await setup(t, legacy(legacyProject, workspaceA, legacyOfA));
  for (const token of ['a-prepares', 'a-viewer']) {
    for (const path of [`?dataset=${legacyOfA}`, `/${legacyProject}`, `/${legacyProject}/members`, `/${legacyProject}/versions`]) {
      const response = await s.get(token, path);
      assert.equal(response.status, 404, `${token} ${path}`);
    }
    const list = await (await s.get(token, '')).json();
    assert.deepEqual(list.projects.map(p => p.projectId), [], token);
    const again = await s.create(token, workspaceA, legacyOfA);
    assert.deepEqual([again.status, await again.json()], [404, { error: 'dataset_not_found' }]);
  }
  assert.deepEqual(await (await s.get('staff', `?dataset=${legacyOfA}`)).json().then(b => b.projectId), legacyProject);
  assert.equal((await s.get('staff', `/${legacyProject}`)).status, 200);
  assert.deepEqual((await (await s.get('staff', '')).json()).projects.map(p => p.projectId), [legacyProject]);
});

test('WebSocket admission refuses a client on such a project, also once lab staff opened its R session; R opens it for staff only', { timeout: 20_000 }, async t => {
  const s = await setup(t, legacy(legacyProject, workspaceA, legacyOfA));
  await s.connect(legacyProject, 'staff'); await settled(s);
  assert.deepEqual(opened(s.r), [legacyOfA]);
  for (const token of ['a-prepares', 'a-viewer']) await assert.rejects(s.connect(legacyProject, token), /dataset_not_found|permission-denied|Unauthorized/);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(opened(s.r), [legacyOfA]);
});

test('a project made from a checkpoint of such a project is lab staff\'s too: a client cannot create or open it', { timeout: 20_000 }, async t => {
  const s = await setup(t, both(legacy(legacyProject, workspaceA, legacyOfA), withVersion(legacyProject, 'chk-legacy')));
  const refused = await s.createFrom('a-prepares', workspaceA, 'chk-legacy');
  assert.deepEqual([refused.status, await refused.json()], [404, { error: 'dataset_not_found' }]);
  const made = await s.createFrom('staff', workspaceA, 'chk-legacy');
  assert.equal(made.status, 201);
  const { projectId } = await made.json();
  assert.equal((await s.get('a-prepares', `/${projectId}`)).status, 404);
  await assert.rejects(s.connect(projectId, 'a-prepares'), /dataset_not_found|permission-denied|Unauthorized/);
  assert.equal((await s.get('staff', `/${projectId}`)).status, 200);
});

// Third review of 2026-12-05, finding 8: a board whose source version was superseded stays listed and openable for lab
// staff (its saved versions too); a client member no longer sees it.
test('lab staff keep listing and opening a board whose source version was superseded', { timeout: 15_000 }, async t => {
  const board = 'ee000000-0000-4000-8000-0000000000e1';
  const s = await setup(t, legacy(board, workspaceA, supersededOfA));
  const listed = async token => (await (await s.get(token, '')).json()).projects?.map(p => p.projectId ?? p.id) ?? [];
  assert.ok((await listed('staff')).includes(board));
  assert.equal((await s.get('staff', `/${board}`)).status, 200);
  assert.equal((await s.get('staff', `/${board}/versions`)).status, 200);
  await s.connect(board, 'staff');
  assert.ok(!(await listed('a-prepares')).includes(board));
  assert.equal((await s.get('a-prepares', `/${board}`)).status, 404);
});

// Review 2 (docs/admin/nexo-client-enable-checklist.md): a checkpoint whose source the sidecar does not know (saved
// outside Collab, or its autosave row pruned) makes a project for lab staff only; a client member cannot create or open it.
test('a project made from a checkpoint without a known source is lab staff\'s only', { timeout: 20_000 }, async t => {
  const s = await setup(t);
  const refused = await s.createFrom('a-prepares', workspaceA, 'chk-unknown');
  assert.deepEqual([refused.status, await refused.json()], [404, { error: 'dataset_not_found' }]);
  const made = await s.createFrom('staff', workspaceA, 'chk-unknown');
  assert.equal(made.status, 201);
  const { projectId } = await made.json();
  assert.equal((await s.get('a-prepares', `/${projectId}`)).status, 404);
  assert.deepEqual((await (await s.get('a-prepares', '')).json()).projects.map(p => p.projectId), []);
  await assert.rejects(s.connect(projectId, 'a-prepares'), /dataset_not_found|permission-denied|Unauthorized/);
  assert.equal((await s.get('staff', `/${projectId}`)).status, 200);
});

// Review U12, item 2: a checkpoint whose Collab version row is gone, but whose source R recorded, makes a project with
// R's source: a client member for whom that source passes may create it (the source is recorded on the new board); one
// for whom it does not may not; lab staff may.
test('a project made from a checkpoint whose version row is gone authorises with the source R recorded', { timeout: 20_000 }, async t => {
  const s = await setup(t);
  s.r.sources.set('chk-pruned-a', ofA); s.r.sources.set('chk-pruned-legacy', legacyOfA);
  const made = await s.createFrom('a-prepares', workspaceA, 'chk-pruned-a');
  assert.equal(made.status, 201);
  const { projectId } = await made.json();
  assert.equal((await s.get('a-prepares', `/${projectId}`)).status, 200);
  const asks = s.r.calls.filter(c => c.method === 'GET' && c.path === '/api/v1/checkpoints/chk-pruned-a/source');
  assert.equal(asks.length, 1);
  assert.ok(asks[0].token, 'asked with the service identity');
  const refused = await s.createFrom('a-prepares', workspaceA, 'chk-pruned-legacy');
  assert.deepEqual([refused.status, await refused.json()], [404, { error: 'dataset_not_found' }]);
  assert.equal((await s.createFrom('staff', workspaceA, 'chk-pruned-legacy')).status, 201);
});
