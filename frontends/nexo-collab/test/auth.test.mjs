import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakePostgrest } from './fake-postgrest.mjs';
import { openDatabase } from '../src/db.mjs';
import { behaviourEnabled, createAuth } from '../src/auth.mjs';

// Synthetic identities (the rows admin.nexo_caller() returns, docs/integration/nexo-store-scope.md).
const clientA = 'aaaaaaaa-0000-4000-8000-00000000000a';
const clientB = 'bbbbbbbb-0000-4000-8000-00000000000b';
const projectA = '0a000000-0000-4000-8000-000000000001';
const projectB = '0b000000-0000-4000-8000-000000000002';
const callers = {
  'token-staff': [{ caller: '44444444-0000-4000-8000-000000000004', caller_view: 'staff', client_id: null }],
  'token-a': [{ caller: '11111111-0000-4000-8000-000000000001', caller_view: 'client', client_id: clientA }],
  'token-expired': 401,
  'token-none': [],
};

let admin;
let db;
const logged = [];
const auth = () => createAuth({ restUrl: admin.url, anonKey: 'anon-test', db, log: line => logged.push(line) });
const connect = (token, documentName) => auth().onAuthenticate({ token, documentName });

before(async () => {
  admin = await fakePostgrest(callers);
  db = openDatabase(':memory:').db;
  const insert = db.prepare('INSERT INTO projects (id, workspace) VALUES (?, ?)');
  insert.run(projectA, `nexo-client-${clientA}`);
  insert.run(projectB, `nexo-client-${clientB}`);
});
after(() => admin.close());

test('staff connects to a project in client A workspace', async () => {
  await connect('token-staff', projectA);
});

test('member of A connects to A project', async () => {
  await connect('token-a', projectA);
});

test('member of A is refused on B project', async () => {
  await assert.rejects(connect('token-a', projectB));
});

test('expired token is refused', async () => {
  await assert.rejects(connect('token-expired', projectA));
});

test('token with no scope is refused', async () => {
  await assert.rejects(connect('token-none', projectA));
});

test('unknown project id is refused', async () => {
  await assert.rejects(connect('token-staff', '0c000000-0000-4000-8000-000000000003'));
});

test('nexo_caller is asked with apikey, the bearer token and the admin profile', async () => {
  const from = admin.calls.length;
  await connect('token-staff', projectA);
  const { method, url, headers } = admin.calls[from];
  assert.deepEqual({ method, url, apikey: headers.apikey, authorization: headers.authorization,
    accept: headers['accept-profile'], content: headers['content-profile'] },
  { method: 'POST', url: '/rpc/nexo_caller', apikey: 'anon-test', authorization: 'Bearer token-staff',
    accept: 'admin', content: 'admin' });
});

test('the nexo_caller answer is cached', async () => {
  const verifier = auth();
  await verifier.onAuthenticate({ token: 'token-a', documentName: projectA });
  const from = admin.calls.length;
  await verifier.onAuthenticate({ token: 'token-a', documentName: projectA });
  assert.equal(admin.calls.length, from);
});

test('a refusal is logged by project and user, never the token', async () => {
  logged.length = 0;
  await assert.rejects(connect('token-a', projectB));
  assert.equal(logged.length, 1);
  assert.match(logged[0], new RegExp(projectB));
  assert.match(logged[0], /11111111-0000-4000-8000-000000000001/);
  assert.doesNotMatch(logged[0], /token-a/);
});

test('admin is reachable after an answer and unreachable when it fails', async () => {
  const verifier = auth();
  await verifier.onAuthenticate({ token: 'token-staff', documentName: projectA });
  assert.equal(verifier.admin(), 'reachable');
  const down = createAuth({ restUrl: 'http://127.0.0.1:1', anonKey: 'anon-test', db, log: () => {} });
  await assert.rejects(down.onAuthenticate({ token: 'token-staff', documentName: projectA }));
  assert.equal(down.admin(), 'unreachable');
});

// Third review of 2026-12-05, finding 3: an allow is cached only when Admin's row names the dataset asked about and the
// caller the token belongs to; anything else is no answer (admin_unavailable), never cached.
test('an Admin answer naming another dataset or another caller is not an allow and is not cached', async t => {
  const dataset = 'da000000-0000-4000-8000-0000000000a1', other = 'db000000-0000-4000-8000-0000000000b1';
  const row = { dataset_id: dataset, order_code: 'SYN001', version: 1, client_id: clientA, storage_path: 'x.xlsx', sha256: '0'.repeat(64), members_prepare: true };
  let tamper = rows => rows.map(r => ({ ...r, dataset_id: other }));
  const fake = await fakePostgrest(callers, { datasets: [row], tamper: rows => tamper(rows) });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {} });
  const workspace = `nexo-client-${clientA}`;
  await assert.rejects(checker.dataset('token-a', dataset, workspace), { reason: 'admin_unavailable' });
  tamper = rows => rows.map(r => ({ ...r, caller: '99999999-0000-4000-8000-000000000009' }));
  await assert.rejects(checker.dataset('token-a', dataset, workspace), { reason: 'admin_unavailable' });
  tamper = rows => rows;
  assert.equal(await checker.dataset('token-a', dataset, workspace), true);
  assert.equal(fake.calls.filter(c => c.url === '/rpc/nexo_dataset_for_caller').length, 3);
});

// Third review of 2026-12-05, finding 8: lab staff keep the boards and saved versions they have, whatever happened to
// the source version since; the released-and-pseudonymised rule is for client members and for fresh dataset loads.
test('lab staff keep a board whose source was superseded; a client member and a fresh load do not', async t => {
  const superseded = 'de000000-0000-4000-8000-0000000000e1';
  const fake = await fakePostgrest(callers, { datasets: [{ dataset_id: superseded, order_code: 'SYN001', version: 1, client_id: clientA,
    storage_path: 'x.xlsx', sha256: '0'.repeat(64), members_prepare: true, status: 'superseded' }] });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {} });
  const workspace = `nexo-client-${clientA}`, origin = { adminDatasetId: superseded };
  assert.equal(await checker.sourceAllowed('token-staff', { project: projectA, workspace, origin }), true);
  assert.equal(await checker.sourceAllowed('token-a', { project: projectA, workspace, origin }), false);
  assert.equal(await checker.dataset('token-staff', superseded, workspace), false); // a fresh load: released only
});

// Review 2 (docs/admin/nexo-client-enable-checklist.md): a board whose source is not known (a checkpoint saved outside
// Collab, or whose Collab version row was pruned) is lab staff's only; missing ancestry no longer allows a client member.
test('a board from a checkpoint without a known source is lab staff\'s only; a board without R data is not affected', async () => {
  const checker = auth(), workspace = `nexo-client-${clientA}`, fromCheckpoint = '0a000000-0000-4000-8000-0000000000c2';
  db.prepare("INSERT INTO projects (id, workspace, origin_kind, origin_id) VALUES (?, ?, 'checkpoint', 'chk-unknown')").run(fromCheckpoint, workspace);
  assert.equal(await checker.sourceAllowed('token-staff', { project: fromCheckpoint, workspace }), true);
  assert.equal(await checker.sourceAllowed('token-a', { project: fromCheckpoint, workspace }), false);
  assert.equal(await checker.sourceAllowed('token-a', { project: projectA, workspace, origin: { checkpointId: 'chk-unknown' } }), false);
  assert.equal(await checker.boardAllowed('token-a', null, workspace), false);
  assert.equal(await checker.boardAllowed('token-staff', null, workspace), true);
  await assert.rejects(checker.onAuthenticate({ token: 'token-a', documentName: fromCheckpoint }), { reason: 'dataset_not_found' });
  await checker.onAuthenticate({ token: 'token-a', documentName: projectA }); // no origin: no R data, as before
});

// Quick check 6: a dataset decision cached for a caller scope is not reused once the caller's scope changed (the caller
// and dataset caches expire independently): a cached lab staff allow does not survive a downgrade to client member.
test('a cached staff allow does not survive a downgrade to client member', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const legacy = 'd6000000-0000-4000-8000-0000000000d6', person = '66666666-0000-4000-8000-000000000006';
  const table = { 'token-moving': [{ caller: person, caller_view: 'staff', client_id: null }] };
  const fake = await fakePostgrest(table, { datasets: [{ dataset_id: legacy, order_code: 'SYN006', version: 1, client_id: clientA,
    storage_path: 'x.xlsx', sha256: '0'.repeat(64), members_prepare: true, pseudonymised: false }] });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {} });
  const workspace = `nexo-client-${clientA}`;
  assert.equal((await checker.caller('token-moving')).staff, true); // caller cached until +60 s
  t.mock.timers.tick(30_000);
  assert.equal(await checker.dataset('token-moving', legacy, workspace), true); // staff allow cached until +90 s
  table['token-moving'] = [{ caller: person, caller_view: 'client', client_id: clientA }]; // Admin downgrades the person
  t.mock.timers.tick(31_000); // the caller entry expired, the dataset entry did not
  assert.equal(await checker.dataset('token-moving', legacy, workspace), false);
  assert.equal(await checker.boardAllowed('token-moving', legacy, workspace), false);
});

// Quick check 6 (review U12, item 8): an answer is allowed, and cached, only when its user, its view (staff or client)
// and its client match the CURRENT caller. A fresh 'staff' row for a client caller is a denial and is not cached; so is
// a client row for a client the caller is not a member of.
test('a fresh staff row for a client caller, or a row of another client, is a denial and is not cached', async t => {
  const dataset = 'd8000000-0000-4000-8000-0000000000d8';
  const row = { dataset_id: dataset, order_code: 'SYN008', version: 1, client_id: clientA, storage_path: 'x.xlsx', sha256: '0'.repeat(64), members_prepare: true };
  let tamper = rows => rows.map(r => ({ ...r, caller_view: 'staff' }));
  const fake = await fakePostgrest(callers, { datasets: [row], tamper: rows => tamper(rows) });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {} });
  const workspace = `nexo-client-${clientA}`, origin = { adminDatasetId: dataset };
  assert.equal(await checker.dataset('token-a', dataset, workspace), false);
  assert.equal(await checker.sourceAllowed('token-a', { project: projectA, workspace, origin }), false);
  tamper = rows => rows.map(r => ({ ...r, client_id: clientB }));
  assert.equal(await checker.dataset('token-a', dataset, `nexo-client-${clientB}`), false); // not a member of B
  tamper = rows => rows;
  assert.equal(await checker.dataset('token-a', dataset, workspace), true); // the denials above were not cached
  assert.equal(fake.calls.filter(c => c.url === '/rpc/nexo_dataset_for_caller').length, 4);
});

// P4 (P4SOL-13, P4ASTRA-14; docs/integration/nexo-behaviour/P0-ANSWERS.md, notes for P4): a behaviour dataset is
// answered by its own lookup, admin.nexo_behaviour_dataset_for_caller (behaviour-admin.md section 6), asked only when
// the lipid lookup answers no row, as R does (datasets.R, decision G1). An allow from it admits, with the lipid rules
// (a client's workspace holds only that client's datasets), and keeps admitting the board afterwards (boardAllowed).
const behaviourRow = { dataset_id: 'be000000-0000-4000-8000-0000000000b1', order_code: 'SYNB01', version: 1, client_id: clientA,
  storage_path: 'behaviour/x.xlsx', sha256: '0'.repeat(64), members_prepare: true };
test('a behaviour dataset answered by its own lookup is allowed as a lipid one, a fresh load and an existing board alike', async t => {
  const fake = await fakePostgrest(callers, { behaviour: [behaviourRow] });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  const id = behaviourRow.dataset_id, workspace = `nexo-client-${clientA}`, origin = { adminDatasetId: id };
  assert.equal(await checker.dataset('token-staff', id, workspace), true);
  assert.equal(await checker.dataset('token-a', id, workspace), true);
  assert.equal(await checker.dataset('token-a', id, `nexo-client-${clientB}`), false); // another client's workspace
  assert.equal(await checker.sourceAllowed('token-a', { project: projectA, workspace, origin }), true); // revalidation
  const asked = fake.calls.filter(c => c.url.includes('dataset_for_caller'));
  assert.deepEqual(asked.slice(0, 2).map(c => [c.url, JSON.parse(c.body)]),
    [['/rpc/nexo_dataset_for_caller', { p_dataset_id: id }], ['/rpc/nexo_behaviour_dataset_for_caller', { p_dataset_id: id }]]);
});
test('a lipid allow never asks the behaviour lookup', async t => {
  const fake = await fakePostgrest(callers, { datasets: [{ ...behaviourRow, dataset_id: 'd1000000-0000-4000-8000-0000000000d1' }], behaviour: 500 });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  assert.equal(await checker.dataset('token-a', 'd1000000-0000-4000-8000-0000000000d1', `nexo-client-${clientA}`), true);
  assert.equal(fake.calls.some(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller'), false);
});
// Until Admin's phase P3 the behaviour lookup does not exist: PostgREST answers 404 PGRST202. That is no row (the
// dataset is not found, as today), never an Admin failure; any other failure of it is one, as for the lipid lookup.
test('an Admin without the behaviour lookup answers dataset not found, not unavailable', async t => {
  const fake = await fakePostgrest(callers);
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  const unknown = 'e0000000-0000-4000-8000-0000000000e0', workspace = `nexo-client-${clientA}`;
  assert.equal(await checker.dataset('token-staff', unknown, workspace), false);
  assert.equal(await checker.boardAllowed('token-a', unknown, workspace), false);
  assert.ok(fake.calls.some(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller'));
  const failing = await fakePostgrest(callers, { behaviour: 500 });
  t.after(() => failing.close());
  const down = createAuth({ restUrl: failing.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  await assert.rejects(down.dataset('token-staff', unknown, workspace), { reason: 'admin_unavailable' });
});

// Decision G6.6 (P4R2ASTRA-19): only PostgREST's "no such function" (404 PGRST202) is no row, and that denial is asked again
// next time (never cached: the function may appear); any other 404 from the behaviour lookup is Admin unavailable.
test('a behaviour lookup 404 is never a cached denial', async t => {
  const unknown = 'e0000000-0000-4000-8000-0000000000e1', workspace = `nexo-client-${clientA}`;
  const missing = await fakePostgrest(callers);
  t.after(() => missing.close());
  const before = createAuth({ restUrl: missing.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  assert.equal(await before.dataset('token-staff', unknown, workspace), false);
  assert.equal(await before.dataset('token-staff', unknown, workspace), false);
  assert.equal(missing.calls.filter(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller').length, 2);
  const gateway = await fakePostgrest(callers, { behaviour: 404 });
  t.after(() => gateway.close());
  const routed = createAuth({ restUrl: gateway.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  await assert.rejects(routed.dataset('token-staff', unknown, workspace), { reason: 'admin_unavailable' });
  await assert.rejects(routed.dataset('token-staff', unknown, workspace), { reason: 'admin_unavailable' });
  assert.equal(gateway.calls.filter(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller').length, 2);
});
// Decision G8.2 (CANDASTRA-17): the sidecar reads the API's one switch, off by default: off, the behaviour lookup is never
// asked, so no project, admission or listing can exist for a dataset the API does not open.
test('with the behaviour switch off the behaviour lookup is never asked', async t => {
  const fake = await fakePostgrest(callers, { behaviour: [behaviourRow] });
  t.after(() => fake.close());
  assert.equal(behaviourEnabled({}), false);
  assert.equal(behaviourEnabled({ LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS: '1' }), true);
  const off = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {}, behaviour: false });
  assert.equal(await off.dataset('token-staff', behaviourRow.dataset_id, `nexo-client-${clientA}`), false);
  assert.equal(fake.calls.some(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller'), false);
});
// Decision G8.3 (CANDASTRA-2): a behaviour allow is never cached; a withdrawal is refused at the next admission.
test('a behaviour allow is asked again at every admission', async t => {
  const fake = await fakePostgrest(callers, { behaviour: [behaviourRow] });
  t.after(() => fake.close());
  const checker = createAuth({ restUrl: fake.url, anonKey: 'anon-test', db, log: () => {}, behaviour: true });
  const workspace = `nexo-client-${clientA}`;
  assert.equal(await checker.dataset('token-a', behaviourRow.dataset_id, workspace), true);
  assert.equal(await checker.dataset('token-a', behaviourRow.dataset_id, workspace), true);
  assert.equal(fake.calls.filter(c => c.url === '/rpc/nexo_behaviour_dataset_for_caller').length, 2);
});
