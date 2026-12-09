import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../src/server.mjs';
import { createProjects } from '../src/projects.mjs';
import { openDatabase } from '../src/db.mjs';
import { fakePostgrest } from './fake-postgrest.mjs';
const client = 'aaaaaaaa-0000-4000-8000-00000000000a';
const workspace = `nexo-client-${client}`;
const namedStaff = `test.${Buffer.from(JSON.stringify({ displayName: 'Creator Example' })).toString('base64url')}.signature`;
const origin = { kind: 'dataset', id: 'bbbbbbbb-0000-4000-8000-00000000000b' };
async function setup(t) {
  const admin = await fakePostgrest({ staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }],
    [namedStaff]: [{ caller: 'creator-id', caller_view: 'staff', members_prepare: null }],
    enabled: [{ caller: 'enabled-id', caller_view: 'client', client_id: client, members_prepare: true }],
    disabled: [{ caller: 'disabled-id', caller_view: 'client', client_id: client, members_prepare: false }],
    member: [{ caller: 'member-id', caller_view: 'client', client_id: client }],
    stranger: [{ caller: 'stranger-id', caller_view: 'client', client_id: 'cccccccc-0000-4000-8000-00000000000c' }] }, { people: { [client]: [{ user_id: 'staff-id', display_name: 'Staff Example', kind: 'staff' }],
    null: [{ user_id: 'staff-id', display_name: 'Staff Example', kind: 'staff' }] },
    datasets: [{ dataset_id: origin.id, client_id: client }] });
  const server = await start({ port: 0, dbPath: ':memory:', restUrl: admin.url, anonKey: 'test' });
  t.after(async () => { await server.close(); await admin.close(); });
  return (method, suffix = '', body, token = 'staff') => fetch(`${server.httpUrl}/collab/projects${suffix}`, {
    method, headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': token },
    body: body && JSON.stringify(body) });
}
test('create and read a project', async t => {
  const request = await setup(t);
  const response = await request('POST', '', { workspace, origin });
  assert.equal(response.status, 201);
  const { projectId } = await response.json();
  assert.match(projectId, /^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
  const read = await request('GET', `/${projectId}`);
  assert.deepEqual(await read.json(), { projectId, workspace, origin, createdBy: { userId: 'staff-id', displayName: 'Staff Example' } });
});
// FIX-G10: a link that names a dataset project opens the dataset with the preparation its first open chose.
test('reading a dataset project answers its preparation settings', async t => {
  const request = await setup(t);
  const settings = { sampleSheet: 'Samples', groupColumn: 'Group' };
  const { projectId } = await (await request('POST', '', { workspace, origin, settings })).json();
  const read = await request('GET', `/${projectId}`, undefined, 'member');
  assert.deepEqual(await read.json(), { projectId, workspace, origin, settings, createdBy: { userId: 'staff-id', displayName: 'Staff Example' } });
});
// W4e second review (ASTR11): outside the caller's scope answers as not found, as an id that does not exist.
test('scope refused for creation and read', async t => {
  const request = await setup(t);
  const body = { workspace: 'other-workspace', origin };
  assert.equal((await request('POST', '', body, 'member')).status, 404);
  const { projectId } = await (await request('POST', '', body)).json();
  assert.equal((await request('GET', `/${projectId}`, undefined, 'member')).status, 404);
});
test('same dataset twice concurrently returns one project', async t => {
  const request = await setup(t);
  const responses = await Promise.all([request('POST', '', { workspace, origin }), request('POST', '', { workspace, origin })]);
  const values = await Promise.all(responses.map(r => r.json()));
  assert.ok(values[0].projectId);
  assert.equal(values[0].projectId, values[1].projectId);
});
// FIX-G12: the bare Admin link (?dataset=<id>, no project) finds the dataset's project and its preparation settings.
test('a dataset project is found by its dataset with its settings', async t => {
  const request = await setup(t);
  const settings = { sampleSheet: 'Samples', groupColumn: 'Group' };
  const { projectId } = await (await request('POST', '', { workspace, origin, settings })).json();
  const found = await request('GET', `?dataset=${origin.id}`, undefined, 'member');
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), { projectId, workspace, settings, createdBy: { userId: 'staff-id', displayName: 'Staff Example' } });
});
test('another client\'s member does not find the dataset project', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace, origin });
  const found = await request('GET', `?dataset=${origin.id}`, undefined, 'stranger');
  assert.equal(found.status, 404);
  assert.deepEqual(await found.json(), { error: 'unknown_project' });
});
test('a dataset without a project yet is not found', async t => {
  const request = await setup(t);
  const found = await request('GET', `?dataset=${origin.id}`, undefined, 'member');
  assert.equal(found.status, 404);
  assert.deepEqual(await found.json(), { error: 'unknown_project' });
});
test('finding a dataset project without a token answers 401', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace, origin });
  assert.equal((await request('GET', `?dataset=${origin.id}`, undefined, '')).status, 401);
});
test('the newest dataset project the caller may open is found', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace: 'nexo-lab', origin });
  const { projectId } = await (await request('POST', '', { workspace, origin })).json();
  assert.equal((await (await request('GET', `?dataset=${origin.id}`)).json()).projectId, projectId);
});

test('staff sees lab and client projects, newest first with creator names', async t => {
  const request = await setup(t);
  const lab = await (await request('POST', '', { workspace: 'nexo-lab', origin: { kind: 'checkpoint', id: 'lab' } })).json();
  const clientProject = await (await request('POST', '', { workspace, origin })).json();
  const response = await request('GET');
  assert.equal(response.status, 200);
  const { projects } = await response.json();
  assert.deepEqual(new Set(projects.map(p => p.projectId)), new Set([lab.projectId, clientProject.projectId]));
  const row = projects.find(p => p.projectId === clientProject.projectId);
  assert.deepEqual(row.createdBy, { userId: 'staff-id', displayName: 'Staff Example' });
  assert.deepEqual(row.origin, origin);
  assert.equal(row.workspace, workspace);
  assert.ok(row.createdAt && row.updatedAt);
  assert.deepEqual(row.online, []);
  assert.deepEqual(projects.map(p => p.updatedAt), projects.map(p => p.updatedAt).sort().reverse());
});
test('client member sees only its client projects', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace: 'nexo-lab', origin: { kind: 'checkpoint', id: 'lab' } });
  const { projectId } = await (await request('POST', '', { workspace, origin })).json();
  const { projects } = await (await request('GET', '', undefined, 'member')).json();
  assert.deepEqual(projects.map(p => p.projectId), [projectId]);
});
test('another client member sees none of those projects', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace, origin });
  assert.deepEqual(await (await request('GET', '', undefined, 'stranger')).json(), { projects: [] });
});
test('listing projects requires a token', async t => {
  const request = await setup(t);
  assert.equal((await request('GET', '', undefined, '')).status, 401);
});
test('online lists distinct people in document awareness', async t => {
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  db.prepare("INSERT INTO projects (id, workspace, created_by) VALUES ('p', 'nexo-lab', 'one')").run();
  const projects = createProjects({ db, auth: { caller: async () => ({ userId: 'one', staff: true }), allow() {}, sourceAllowed: async () => true },
    roles: {}, restUrl: '', anonKey: '', online: () => [{ userId: 'two', displayName: 'Second Example' }, { userId: 'two', displayName: 'Second Example' }] });
  let body;
  await projects({ method: 'GET', url: '/collab/projects', headers: {} }, { writeHead() { return this; }, end(value) { body = JSON.parse(value); } }, '');
  assert.deepEqual(body.projects[0].online, [{ userId: 'two', displayName: 'Second Example' }]);
});

test('staff with null members_prepare creates a dataset project', async t => {
  const request = await setup(t);
  assert.equal((await request('POST', '', { workspace, origin })).status, 201);
});
test('client with members_prepare true creates a dataset project', async t => {
  const request = await setup(t);
  assert.equal((await request('POST', '', { workspace, origin }, 'enabled')).status, 201);
});
test('client with members_prepare false cannot create a dataset project', async t => {
  const request = await setup(t);
  const response = await request('POST', '', { workspace, origin }, 'disabled');
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'lab_prepares' });
});
test('client with absent members_prepare cannot create a dataset project', async t => {
  const request = await setup(t);
  const response = await request('POST', '', { workspace, origin }, 'member');
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'lab_prepares' });
});
test('client with members_prepare false joins an existing project', async t => {
  const request = await setup(t);
  const created = await (await request('POST', '', { workspace, origin })).json();
  const response = await request('POST', '', { workspace, origin }, 'disabled');
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), created);
});
test('another staff member sees the stored creator name on a lab board', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace: 'nexo-lab', origin }, namedStaff);
  const { projects } = await (await request('GET')).json();
  assert.deepEqual(projects[0].createdBy, { userId: 'creator-id', displayName: 'Creator Example' });
});
// ENTRY-INT step 4: a joiner's page names who prepared the board (the join card, BoardNotice) from the same answers.
test('a dataset project found by its dataset names who created it, as the list does', async t => {
  const request = await setup(t);
  await request('POST', '', { workspace, origin, settings: { samples: ['A'] } }, 'enabled');
  const found = await (await request('GET', `?dataset=${origin.id}`, undefined, 'member')).json();
  assert.deepEqual(found.createdBy, { userId: 'enabled-id', displayName: 'Member' });
});
test('a project read by its id names who created it with the stored name', async t => {
  const request = await setup(t);
  const { projectId } = await (await request('POST', '', { workspace: 'nexo-lab', origin }, namedStaff)).json();
  assert.deepEqual((await (await request('GET', `/${projectId}`)).json()).createdBy, { userId: 'creator-id', displayName: 'Creator Example' });
});
// FIX-PROD-E: production tokens carry no name; the Share dialog's members list says Admin's name for the caller.
test('the members of a lab board name the caller with the name Admin gives', async t => {
  const request = await setup(t);
  const { projectId } = await (await request('POST', '', { workspace: 'nexo-lab', origin: { kind: 'checkpoint', id: 'lab' } })).json();
  const { members } = await (await request('GET', `/${projectId}/members`)).json();
  assert.deepEqual(members, [{ userId: 'staff-id', displayName: 'Staff Example', kind: 'staff', role: 'owner' }]);
});
// P4SOL-13 / P4ASTRA-14: a behaviour dataset Admin answers through its own lookup gets its project (R then says the board
// is unsupported); with no behaviour lookup on the Admin (before P3), a dataset Admin does not know stays not found.
test('a behaviour dataset is admitted through the behaviour lookup', async t => {
  process.env.LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS = '1'; t.after(() => { delete process.env.LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS; }); // G8.2: the one switch
  const id = 'be000000-0000-4000-8000-0000000000b2';
  const admin = await fakePostgrest({ staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }] },
    { behaviour: [{ dataset_id: id, client_id: client }] });
  const server = await start({ port: 0, dbPath: ':memory:', restUrl: admin.url, anonKey: 'test' });
  t.after(async () => { await server.close(); await admin.close(); });
  const create = body => fetch(`${server.httpUrl}/collab/projects`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': 'staff' } });
  assert.equal((await create({ workspace, origin: { kind: 'dataset', id } })).status, 201);
  const unknown = await create({ workspace, origin: { kind: 'dataset', id: 'e0000000-0000-4000-8000-0000000000e0' } });
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'dataset_not_found' });
});

// Decision G6.6 (P4R2ASTRA-8): a board whose behaviour source Admin cannot check now is left out of the list, which says
// so; the boards Admin did check (here a lipid dataset's) are still listed. Opening the behaviour board stays unavailable.
test('a failing behaviour lookup leaves the other projects listed', async t => {
  process.env.LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS = '1'; t.after(() => { delete process.env.LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS; }); // G8.2: the one switch
  const behaviourId = 'be000000-0000-4000-8000-0000000000b3';
  const admin = await fakePostgrest({ staff: [{ caller: 'staff-id', caller_view: 'staff', members_prepare: null }],
    member: [{ caller: 'member-id', caller_view: 'client', client_id: client }] },
  { datasets: [{ dataset_id: origin.id, client_id: client }], behaviour: [{ dataset_id: behaviourId, client_id: client }] });
  const server = await start({ port: 0, dbPath: ':memory:', restUrl: admin.url, anonKey: 'test' });
  t.after(async () => { await server.close(); await admin.close(); });
  const request = (method, suffix = '', body, token = 'staff') => fetch(`${server.httpUrl}/collab/projects${suffix}`, {
    method, headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': token }, body: body && JSON.stringify(body) });
  const lipid = await (await request('POST', '', { workspace, origin })).json();
  const behaviour = await request('POST', '', { workspace, origin: { kind: 'dataset', id: behaviourId } });
  assert.equal(behaviour.status, 201);
  const { projectId: behaviourProject } = await behaviour.json();
  admin.setBehaviour(500);
  const listed = await request('GET', '', undefined, 'member');
  assert.equal(listed.status, 200);
  const answer = await listed.json();
  assert.deepEqual(answer.projects.map(p => p.projectId), [lipid.projectId]);
  assert.equal(answer.unavailable, true);
  const direct = await request('GET', `/${behaviourProject}`, undefined, 'member');
  assert.equal(direct.status, 503);
  assert.deepEqual(await direct.json(), { error: 'admin_unavailable' });
});
