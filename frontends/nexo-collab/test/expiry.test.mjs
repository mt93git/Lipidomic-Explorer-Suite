import { test } from 'node:test';
import assert from 'node:assert/strict';
import { watchExpiry, holdConnection } from '../src/expiry.mjs';
import * as Y from 'yjs';
const token = exp => `test.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.signature`;

test('expired token closes 4401 and a fresh token reconnects', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 });
  const codes = [];
  const close = ({ code }) => codes.push(code);
  const stop = watchExpiry({ token: token(101), close, revalidate: async () => {} });
  t.mock.timers.tick(1000);
  assert.deepEqual(codes, [4401]); stop();
  const fresh = watchExpiry({ token: token(200), close, revalidate: async () => {} });
  t.mock.timers.tick(1000);
  assert.deepEqual(codes, [4401]); fresh();
});

test('lost scope closes 4403 within one revalidation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 });
  const codes = [];
  const stop = watchExpiry({ token: token(300), close: ({ code }) => codes.push(code),
    revalidate: async () => { throw Object.assign(new Error(), { reason: 'forbidden_scope' }); } });
  t.mock.timers.tick(60000); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(codes, [4403]); stop();
});

test('Admin outage keeps the socket and does not close it as signed out', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 });
  const codes = [];
  const stop = watchExpiry({ token: token(300), close: ({ code }) => codes.push(code),
    revalidate: async () => { throw Object.assign(new Error(), { reason: 'admin_unavailable' }); } });
  t.mock.timers.tick(60000); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(codes, []); stop();
});

test('the socket closes 4401 and the provider reconnects with a fresh token', { timeout: 10000 }, async t => {
  const { fakePostgrest } = await import('./fake-postgrest.mjs');
  const { start } = await import('../src/server.mjs');
  const { HocuspocusProvider } = await import('@hocuspocus/provider');
  const projectId = 'aaaaaaaa-0000-4000-8000-00000000000a';
  // The first token must still be valid when the socket authenticates, after the server starts and the project is
  // created: floor(now) + 1 left anywhere from 0 to 1 s and failed under a loaded full run. ceil(now) + 2 leaves 2 to 3 s.
  const first = token(Math.ceil(Date.now() / 1000) + 2), fresh = token(Math.floor(Date.now() / 1000) + 300);
  const rows = [{ caller: 'synthetic-staff', caller_view: 'staff' }];
  const admin = await fakePostgrest({ [first]: rows, [fresh]: rows });
  const server = await start({ port: 0, dbPath: ':memory:', restUrl: admin.url, anonKey: 'test' });
  t.after(async () => { await server.close(); await admin.close(); });
  const created = await fetch(`${server.httpUrl}/collab/projects`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nexo-Admin-Token': fresh },
    body: JSON.stringify({ workspace: 'test-lab', origin: { kind: 'checkpoint', id: projectId } }) });
  const project = (await created.json()).projectId;
  let calls = 0, closed;
  await new Promise((resolve, reject) => {
    const provider = new HocuspocusProvider({ url: `${server.wsUrl}/collab`, name: project,
      token: () => ++calls === 1 ? first : fresh,
      onClose: ({ event }) => { closed = event.code; },
      onSynced: () => { if (calls > 1) resolve(); },
      onAuthenticationFailed: ({ reason }) => reject(new Error(reason)) });
    t.after(() => provider.destroy());
  });
  assert.equal(closed, 4401);
  assert.equal(calls, 2);
});

// Third review of 2026-12-05, finding 3: a definitive source denial closes the socket; while Admin cannot answer, sync
// and writes are suspended, and they resume once a revalidation succeeds.
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
for (const reason of ['dataset_not_found', 'source_withdrawn']) {
  test(`a definitive source denial (${reason}) closes the socket 4403`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 });
    const codes = [];
    const stop = watchExpiry({ token: token(300), close: ({ code }) => codes.push(code),
      revalidate: async () => { throw Object.assign(new Error(), { reason }); } });
    t.mock.timers.tick(60000); await settle();
    assert.deepEqual(codes, [4403]); stop();
  });
}
test('Admin outage suspends sync and writes until a revalidation succeeds', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 });
  const codes = [], events = [];
  let down = true;
  const stop = watchExpiry({ token: token(1000), close: ({ code }) => codes.push(code),
    suspend: () => events.push('suspend'), resume: () => events.push('resume'),
    revalidate: async () => { if (down) throw Object.assign(new Error(), { reason: 'admin_unavailable' }); } });
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual(events, ['suspend']);
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual(events, ['suspend']); // still down: suspended once
  down = false;
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual(events, ['suspend', 'resume']);
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual({ events, codes }, { events: ['suspend', 'resume'], codes: [] }); stop();
});

test('a held connection receives nothing and writes nothing until resumed, then gets the whole document', () => {
  const document = new Y.Doc(); document.name = 'project';
  const sent = [];
  const connection = { document, messageAddress: 'project', readOnly: false, context: { identity: { role: 'editor' } },
    send(message) { sent.push(message); }, sendCurrentAwareness() { sent.push('awareness'); } };
  const hold = holdConnection(connection);
  hold.suspend();
  connection.send(new Uint8Array([1]));
  document.getMap('canvas').set('version', 2);
  assert.deepEqual({ sent, readOnly: connection.readOnly, suspended: connection.context.suspended }, { sent: [], readOnly: true, suspended: true });
  hold.resume();
  assert.equal(connection.readOnly, false);
  assert.equal(sent.length, 2); // the whole document as one update, then the awareness
  connection.send(new Uint8Array([2]));
  assert.equal(sent.length, 3);
  // A viewer stays read-only after resuming.
  connection.context.identity.role = 'viewer'; hold.suspend(); hold.resume();
  assert.equal(connection.readOnly, true);
});
