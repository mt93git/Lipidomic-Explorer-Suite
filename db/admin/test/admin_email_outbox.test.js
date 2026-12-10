// 0085_admin_email_outbox.sql (campaign "sample sync risks", W4a, 2026-12-09): the outbox that keeps an email across a
// restart (risk 9), the results check claimed per order and under the current rule (ASTR2, ASTR4), the withdrawn-dataset
// email with the hide-files choice (risk 24), the shared-file email grouped by hour (F12), the two new kinds, and the
// refused clinical session queued with its mark. One session (PGlite): two workers at once are in
// admin_email_outbox_two_sessions.sh. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
// 0087 (ASTR1): the seed's pending orders and received shipments queue their emails by trigger; they are finished here
// so each test sees only its own rows.
beforeEach(async () => {
  db = await freshDb();
  await db.query(`UPDATE admin.notification_outbox SET created_at = now() - interval '3 hours', due_at = now() - interval '3 hours',
    done_at = now() - interval '3 hours', outcome = 'done', event = NULL, claimed_until = NULL WHERE done_at IS NULL`);
});
afterEach(async () => { await db?.close(); db = undefined; });

const code = async (p) => p.then(() => 'ok', (e) => e.code);
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
const queue = (event) => db.query('SELECT admin.queue_notification($1) AS id', [event]).then((r) => r.rows[0].id);
const claim = (only = null) => db.query('SELECT * FROM admin.claim_notification_outbox($1)', [only]).then((r) => r.rows);
const finish = (row, done) => db.query('SELECT admin.finish_notification_outbox($1, $2, $3) AS ok', [row.id, row.claim_token, done]).then((r) => r.rows[0].ok);
const outbox = (where = 'true', params = []) => db.query(`SELECT * FROM admin.notification_outbox WHERE ${where} ORDER BY created_at, id`, params).then((r) => r.rows);
// The worker's mark: one log row per recipient, written right after its send (service role).
const logSent = (outboxId, userId, status = 'sent') => db.query(
  `INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, reference, outbox_id)
   VALUES ('order_requested', $1, 'someone@example.test', 'New order request ORD001', $2, $3, 'ORD001', $4)`,
  [userId, status, status === 'sent' ? null : 'Sending failed', outboxId]);
// 0086 (ASTR9): a row the database queues keeps references; its email's event is built when a worker takes it.
const resolved = (outboxId) => db.query('SELECT admin.notification_outbox_event(x) AS e FROM admin.notification_outbox x WHERE x.id = $1', [outboxId]).then((r) => r.rows[0].e);
const expire = (outboxId, by = "interval '1 second'") => db.query(`UPDATE admin.notification_outbox SET claimed_until = now() - ${by} WHERE id = $1`, [outboxId]);
const EVENT = { kind: 'order_requested', orderId: id(101), code: 'ORD001', title: 'Synthetic plasma', clientId: C.A, clientName: 'Synthetic Lab Alpha' };

describe('0085 item 1: the outbox', () => {
  test('only the service role queues, claims and finishes; nobody reads the table directly', async () => {
    const fns = ['queue_notification(jsonb)', 'claim_notification_outbox(uuid)', 'finish_notification_outbox(uuid, uuid, boolean)', 'queue_results_missing()'];
    for (const fn of fns) {
      const r = (await db.query(`SELECT has_function_privilege('anon', 'admin.${fn}', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'admin.${fn}', 'EXECUTE') AS app, has_function_privilege('service_role', 'admin.${fn}', 'EXECUTE') AS service`)).rows[0];
      expect(r, fn).toEqual({ anon: false, app: false, service: true });
    }
    const p = (await db.query(`SELECT r FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
      WHERE has_table_privilege(r, 'admin.notification_outbox', 'SELECT') OR has_table_privilege(r, 'admin.notification_outbox', 'INSERT')
         OR has_table_privilege(r, 'admin.notification_outbox', 'UPDATE')`)).rows;
    expect(p).toEqual([]);
    await as(db, U.owner);
    expect(await code(queue(EVENT))).toBe('42501');
    expect(await code(claim())).toBe('42501');
  });

  test('a queued row survives a restart between queueing and sending: the next run takes it once, and it is done once finished', async () => {
    await asService();
    const queued = await queue(EVENT);
    // The process stopped before its after() ran: nothing was sent. The timer's run takes the row.
    const [row] = await claim();
    expect(row).toMatchObject({ id: queued, kind: 'order_requested', attempts: 1, done_users: [] });
    expect(row.event).toEqual(EVENT);
    // Reserved: a second worker gets nothing.
    expect(await claim()).toEqual([]);
    await logSent(queued, U.owner);
    expect(await finish(row, true)).toBe(true);
    expect(await claim()).toEqual([]);
    await as(db, null);
    const [done] = await outbox('id = $1', [queued]);
    expect(done).toMatchObject({ outcome: 'done', event: null, claimed_until: null });
    expect(done.done_at).not.toBeNull();
    expect(await count(db, 'SELECT 1 FROM admin.notification_log WHERE outbox_id = $1', [queued])).toBe(1);
  });

  test('a reservation that expired (the worker stopped mid-send) is taken again, with the recipients already logged', async () => {
    await asService();
    const queued = await queue(EVENT);
    const [first] = await claim();
    await logSent(queued, U.owner); // sent and logged before the stop
    await as(db, null);
    await expire(queued);
    await asService();
    const [again] = await claim();
    expect(again).toMatchObject({ id: queued, attempts: 2, done_users: [U.owner] });
    expect(again.claim_token).not.toBe(first.claim_token);
    // The stopped worker's late finish does nothing: the row is the new holder's.
    expect(await finish(first, true)).toBe(false);
    expect(await finish(again, true)).toBe(true);
  });

  test('a provider success whose log row failed is never logged twice: one sent or skipped row per outbox row and person', async () => {
    await asService();
    const queued = await queue(EVENT);
    await claim();
    await logSent(queued, U.owner);
    expect(await code(logSent(queued, U.owner))).toBe('23505');
    expect(await code(logSent(queued, U.owner, 'skipped'))).toBe('23505');
    // A failed attempt is history and may repeat; the person is then tried again.
    await logSent(queued, U.admin, 'failed');
    await logSent(queued, U.admin, 'failed');
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.notification_log WHERE outbox_id = $1', [queued])).toBe(3);
  });

  test('a row with a failed send is retried later with a growing wait, given up after the sixth attempt', async () => {
    await asService();
    const queued = await queue(EVENT);
    for (let attempt = 1; attempt <= 6; attempt++) {
      const [row] = await claim();
      expect(row, `attempt ${attempt}`).toMatchObject({ id: queued, attempts: attempt });
      expect(await finish(row, false)).toBe(true);
      await as(db, null);
      const [after] = await outbox('id = $1', [queued]);
      if (attempt < 6) {
        const wait = (new Date(after.claimed_until) - Date.now()) / 60000;
        expect(wait).toBeGreaterThan(attempt * 15 - 1);
        expect(wait).toBeLessThanOrEqual(attempt * 15);
        expect(after.done_at).toBeNull();
        await expire(queued);
      } else {
        expect(after).toMatchObject({ outcome: 'gave_up', event: null });
      }
      await asService();
    }
    expect(await claim()).toEqual([]);
  });

  test('a row first taken more than 23 hours ago is never sent again (the provider forgets its key after 24 hours); one never taken still goes', async () => {
    await asService();
    const old = await queue(EVENT);
    await claim();
    const late = await queue({ ...EVENT, code: 'ORD009' });
    await as(db, null);
    await db.query("UPDATE admin.notification_outbox SET created_at = now() - interval '2 days', due_at = now() - interval '2 days' WHERE id = $1", [late]);
    await db.query("UPDATE admin.notification_outbox SET first_claimed_at = now() - interval '23 hours 1 minute', claimed_until = now() - interval '1 minute' WHERE id = $1", [old]);
    await asService();
    const [row] = await claim();
    expect(row.id).toBe(late);
    // 0086 (ASTR12, ASTR14): the claim leaves it; the timer's run closes it and reports it.
    expect((await db.query('SELECT id, outcome FROM admin.expire_notification_outbox(10)')).rows).toEqual([{ id: old, outcome: 'expired' }]);
    await as(db, null);
    expect((await outbox('id = $1', [old]))[0]).toMatchObject({ outcome: 'expired', event: null });
  });

  test('claim with an id takes that row only, when it is due and free; a row due later waits', async () => {
    await asService();
    const a = await queue(EVENT);
    const b = await queue({ ...EVENT, code: 'ORD002' });
    expect((await claim(b)).map((r) => r.id)).toEqual([b]);
    expect(await claim(b)).toEqual([]);
    await as(db, null);
    await db.query("UPDATE admin.notification_outbox SET due_at = now() + interval '5 minutes' WHERE id = $1", [a]);
    await asService();
    expect(await claim()).toEqual([]);
  });

  test('the outbox refuses an unknown kind, an event of another kind, and a finished row that keeps its text', async () => {
    await asService();
    expect(await code(queue({ kind: 'invitation' }))).toBe('23514');
    expect(await code(queue([1, 2]))).toBe('22023');
    await as(db, null);
    expect(await code(db.query("INSERT INTO admin.notification_outbox(kind, event) VALUES ('files_shared', '{\"kind\": \"dataset_released\"}')"))).toBe('23514');
    expect(await code(db.query("INSERT INTO admin.notification_outbox(kind, event, done_at, outcome) VALUES ('files_shared', '{\"kind\": \"files_shared\"}', now(), 'done')"))).toBe('23514');
    expect(await code(db.query('DELETE FROM admin.notification_outbox'))).not.toBe('ok');
  });
});

describe('0085 item 5: the two new kinds', () => {
  test('each person may turn them off; their matrix rows start as the release email\'s row', async () => {
    await as(db, U.aReq);
    await db.query("SELECT admin.set_my_notification_pref('dataset_withdrawn', false)");
    await db.query("SELECT admin.set_my_notification_pref('files_shared', false)");
    expect(await code(db.query("SELECT admin.set_my_notification_pref('nothing', false)"))).toBe('22023');
    await as(db, null);
    const rows = (await db.query(`SELECT kind, lab_roles, step_owner, client_admin, requester, client_members, days FROM admin.notification_rule
      WHERE kind IN ('dataset_released', 'dataset_withdrawn', 'files_shared') ORDER BY kind`)).rows;
    const release = rows.find((r) => r.kind === 'dataset_released');
    for (const kind of ['dataset_withdrawn', 'files_shared']) expect(rows.find((r) => r.kind === kind)).toEqual({ ...release, kind });
    await as(db, U.admin);
    await db.query("SELECT admin.set_notification_rule('files_shared', '{admin}', false, true, true, false, NULL)");
  });
});

describe('0085 item 3: a withdrawn dataset (risk 24)', () => {
  // Client A's released v1 (id 109) and an order file of order 101 shown to the client (and one hidden, one retired).
  async function orderFiles() {
    await as(db, null);
    const add = (n, visible, retired = false) => db.query(`INSERT INTO admin.deliverable(id, client_id, order_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by${retired ? ', archived_at, archived_reason' : ''})
      VALUES ($1, $2, $3, $4, 'report', 'r.pdf', 'application/pdf', 10, $5, $6, $7, $8${retired ? ", now(), 'wrong file'" : ''})`,
      [id(n), C.A, id(101), `Order file ${n}`, String(n % 10).repeat(64), `${C.A}/ORD001/deliverables/${String(n % 10).repeat(64)}/r.pdf`, visible, U.operator]);
    await add(161, true);
    await add(162, false);
    await add(163, true, true);
  }
  const visible = () => db.query('SELECT id, visible_to_client FROM admin.deliverable WHERE order_id = $1 ORDER BY id', [id(101)]).then((r) => Object.fromEntries(r.rows.map((x) => [x.id, x.visible_to_client])));

  test('withdrawing with the choice hides the order\'s own visible files and queues the email with the reason, in the same transaction', async () => {
    await orderFiles();
    await as(db, U.owner);
    const queued = (await db.query("SELECT admin.withdraw_dataset($1, '  Wrong normalisation  ', true) AS id", [id(109)])).rows[0].id;
    await as(db, null);
    expect(await visible()).toEqual({ [id(113)]: true, [id(161)]: false, [id(162)]: false, [id(163)]: true });
    const [row] = await outbox('id = $1', [queued]);
    expect(row).toMatchObject({ kind: 'dataset_withdrawn', order_id: id(101), attempts: 0 });
    expect(row.event).toEqual({ kind: 'dataset_withdrawn', datasetId: id(109), filesHidden: true });
    expect(await resolved(queued)).toEqual({
      kind: 'dataset_withdrawn', datasetId: id(109), orderId: id(101), code: 'ORD001', clientId: C.A, clientName: 'Synthetic Lab Alpha',
      requestedBy: null, version: 1, reason: 'Wrong normalisation', filesHidden: true,
    });
    // The client no longer sees the order file (its version file is gone with the version).
    await as(db, U.aReq);
    expect(await count(db, 'SELECT 1 FROM admin.deliverable WHERE order_id = $1', [id(101)])).toBe(0);
  });

  test('without the choice the order\'s files stay as they are; the old two-argument call still emails', async () => {
    await orderFiles();
    await as(db, U.owner);
    await db.query("SELECT admin.withdraw_dataset($1, 'Superseded by a rerun')", [id(109)]);
    await as(db, null);
    expect(await visible()).toEqual({ [id(113)]: true, [id(161)]: true, [id(162)]: false, [id(163)]: true });
    const rows = await outbox("kind = 'dataset_withdrawn'");
    expect(rows).toHaveLength(1);
    expect(await resolved(rows[0].id)).toMatchObject({ reason: 'Superseded by a rerun', filesHidden: false });
    await as(db, U.aReq);
    expect((await db.query('SELECT id FROM admin.deliverable WHERE order_id = $1', [id(101)])).rows.map((r) => r.id)).toEqual([id(161)]);
  });

  test('a refused withdrawal queues nothing; the choice is required; an operator is not a release signer', async () => {
    await as(db, U.owner);
    expect(await code(db.query("SELECT admin.withdraw_dataset($1, 'x', NULL)", [id(109)]))).toBe('22023');
    expect(await code(db.query("SELECT admin.withdraw_dataset($1, '', true)", [id(109)]))).toBe('22023');
    await as(db, U.operator);
    expect(await code(db.query("SELECT admin.withdraw_dataset($1, 'x', true)", [id(109)]))).toBe('42501');
    await as(db, null);
    expect(await outbox("kind = 'dataset_withdrawn'")).toEqual([]);
    expect(await count(db, "SELECT 1 FROM admin.dataset WHERE id = $1 AND status = 'released'", [id(109)])).toBe(1);
  });
});

describe('0085 item 4: a file shared with the client (F12)', () => {
  const addFile = (n, visible, dataset = null) => db.query(`SELECT admin.add_deliverable($1, $2, $3, 'report', 'f${n}.pdf', 'application/pdf', 10, $4, $5)`,
    [id(101), dataset, `Shared file ${n}`, String(n % 10).repeat(63) + 'f', visible]);
  const shares = () => outbox("kind = 'files_shared' AND order_id = $1", [id(101)]);
  // The seed's confirmed version report queued its own share email: sent two hours ago here.
  beforeEach(async () => {
    await as(db, null);
    await db.query(`UPDATE admin.notification_outbox SET created_at = now() - interval '2 hours', due_at = now() - interval '2 hours',
      done_at = now() - interval '2 hours', outcome = 'done', event = NULL WHERE kind = 'files_shared' AND done_at IS NULL`);
  });

  test('files shown together go in one email, due 5 minutes after the first; a hidden file is not announced until shown', async () => {
    await as(db, null);
    const before = (await shares()).length;
    await as(db, U.operator);
    await addFile(1, true);
    await addFile(2, false);
    await addFile(3, true);
    await as(db, null);
    let rows = await shares();
    expect(rows).toHaveLength(before + 1);
    const row = rows.at(-1);
    expect(await resolved(row.id)).toMatchObject({ kind: 'files_shared', orderId: id(101), code: 'ORD001', clientId: C.A, clientName: 'Synthetic Lab Alpha', files: ['Shared file 1', 'Shared file 3'], count: 2 });
    const delay = (new Date(row.due_at) - new Date(row.created_at)) / 60000;
    expect(delay).toBeGreaterThanOrEqual(5);
    // Shown later: the pending email takes it too.
    const hidden = (await db.query("SELECT id FROM admin.deliverable WHERE title = 'Shared file 2'")).rows[0].id;
    await as(db, U.operator);
    await db.query('SELECT admin.set_deliverable_visibility($1, true)', [hidden]);
    // Shown within the five minutes while the email is pending: the same email, never a second one (in the files' order).
    await as(db, null);
    rows = await shares();
    expect(rows).toHaveLength(before + 1);
    expect(await resolved(rows.at(-1).id)).toMatchObject({ files: ['Shared file 1', 'Shared file 2', 'Shared file 3'], count: 3 });
  });

  test('once the email was taken, the next file waits for the hour: at most one share email per order an hour', async () => {
    await as(db, U.operator);
    await addFile(1, true);
    await as(db, null);
    let first = (await shares()).at(-1);
    await db.query("UPDATE admin.notification_outbox SET due_at = now() WHERE id = $1", [first.id]);
    [first] = await outbox('id = $1', [first.id]);
    await asService();
    const [taken] = await claim(first.id);
    expect(taken.event.files).toEqual(['Shared file 1']);
    await logSent(first.id, U.aReq);
    expect(await finish(taken, true)).toBe(true);
    await as(db, U.operator);
    await addFile(2, true);
    await as(db, null);
    const rows = await shares();
    const next = rows.at(-1);
    expect(next.id).not.toBe(first.id);
    expect((await resolved(next.id)).files).toEqual(['Shared file 2']);
    // 0087 (ASTR10, round 2): due or not, it is taken only an hour after the order's last email delivered.
    await db.query("UPDATE admin.notification_outbox SET due_at = now() - interval '1 minute' WHERE id = $1", [next.id]);
    await asService();
    expect(await claim(next.id)).toEqual([]);
    await as(db, null);
    const [taken1, waiting] = await outbox('id IN ($1, $2)', [first.id, next.id]);
    const { delivered } = (await db.query("SELECT max(created_at) AS delivered FROM admin.notification_log WHERE outbox_id = $1 AND status = 'sent'", [first.id])).rows[0];
    expect((new Date(waiting.due_at) - new Date(delivered)) / 60000).toBeGreaterThanOrEqual(60);
    // The second file went to its own row, not into the email already taken (whose references are cleared once done).
    expect(taken1.event).toBeNull();
  });

  test('a version file is announced when a lab writer confirms it, not before; another client\'s order is its own email', async () => {
    await as(db, null);
    const before = (await shares()).length;
    await as(db, U.operator);
    const fileId = (await db.query(`SELECT admin.add_deliverable($1, $2, 'Version figure', 'figure', 'v.png', 'image/png', 10, $3, true) AS id`, [id(101), id(109), 'e'.repeat(64)])).rows[0].id;
    await as(db, null);
    expect(await shares()).toHaveLength(before);
    await as(db, U.operator);
    await db.query('SELECT admin.confirm_deliverable($1)', [fileId]);
    await as(db, null);
    expect((await resolved((await shares()).at(-1).id)).files).toEqual(['Version figure']);
    // ASTR20 (round 2): the event of a row by reference has no clientId; the email's, built when sent, is compared (NULL
    // counts as different), and there is at least one row to compare.
    const built = "SELECT admin.notification_outbox_event(x) ->> 'clientId' AS client FROM admin.notification_outbox x WHERE x.kind = 'files_shared' AND x.order_id = $1 AND x.done_at IS NULL";
    const clients = (await db.query(built, [id(101)])).rows.map((r) => r.client);
    expect(clients.length).toBeGreaterThan(0);
    expect(clients.every((client) => client === C.A)).toBe(true);
    // Another client's order: its own row, built for that client only.
    await as(db, U.operator);
    await db.query(`SELECT admin.add_deliverable($1, NULL, 'Other client file', 'report', 'o.pdf', 'application/pdf', 10, $2, true)`, [id(201), 'f'.repeat(64)]);
    await as(db, null);
    expect((await db.query(built, [id(201)])).rows.map((r) => r.client)).toEqual([C.B]);
  });
});

describe('0085 item 2: the results check (ASTR2, ASTR4)', () => {
  async function acquireOrderA(daysAgo) {
    await as(db, null);
    await db.query("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [id(101)]);
    await db.query(`INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action, after)
      VALUES (now() - make_interval(days => $1), $2, $3, 'order', $4, 'UPDATE', '{"stage": "acquired"}')`, [daysAgo, U.operator, C.A, id(101)]);
  }
  const setDays = async (days) => { await as(db, U.admin); await db.query("SELECT admin.set_notification_rule('results_missing', '{operator,admin}', false, false, false, false, $1)", [days]); };
  const queueResults = () => db.query('SELECT admin.queue_results_missing() AS n').then((r) => r.rows[0].n);

  test('ASTR4: an expired claim is not handed out again once the rule waits longer than the order has been acquired', async () => {
    await acquireOrderA(4);
    await asService();
    expect((await db.query('SELECT order_id FROM admin.claim_results_missing()')).rows).toEqual([{ order_id: id(101) }]);
    await setDays(10);
    await as(db, null);
    await db.query("UPDATE admin.notification_event SET claimed_at = now() - interval '16 minutes' WHERE order_id = $1", [id(101)]);
    await asService();
    expect((await db.query('SELECT order_id FROM admin.claim_results_missing()')).rows).toEqual([]);
    expect(await queueResults()).toBe(0);
    // Back to 3 days: the claim is due again, once.
    await setDays(3);
    await asService();
    expect(await queueResults()).toBe(1);
    expect(await queueResults()).toBe(0);
  });

  test('ASTR2: each due order becomes its own outbox row, marked announced in the same statement, queued once', async () => {
    await acquireOrderA(4);
    await asService();
    expect(await queueResults()).toBe(1);
    expect(await queueResults()).toBe(0);
    await as(db, null);
    // 0086 (ASTR3): claimed, not sent; the first accepted email marks it sent.
    expect(await count(db, 'SELECT 1 FROM admin.notification_event WHERE order_id = $1 AND claimed_at IS NOT NULL AND sent_at IS NULL', [id(101)])).toBe(1);
    const [row] = await outbox("kind = 'results_missing'");
    expect(row).toMatchObject({ order_id: id(101), attempts: 0 });
    const event = await resolved(row.id);
    expect(event).toMatchObject({ kind: 'results_missing', orderId: id(101), code: 'ORD001', clientId: C.A, clientName: 'Synthetic Lab Alpha', days: 3 });
    expect(event.acquiredAt).toEqual(expect.any(String));
    // Every audience off: nothing is queued.
    await acquireOrderA(4);
    await as(db, U.admin);
    await db.query("SELECT admin.set_notification_rule('results_missing', '{}', false, false, false, false, 3)");
    await as(db, null);
    await db.query("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [id(201)]);
    await db.query(`INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action, after)
      VALUES (now() - interval '9 days', $1, $2, 'order', $3, 'UPDATE', '{"stage": "acquired"}')`, [U.operator, C.B, id(201)]);
    await asService();
    expect(await queueResults()).toBe(0);
  });

  test('a claim an older Admin left unsent is queued once its lease ran out, not before', async () => {
    await acquireOrderA(4);
    await asService();
    await db.query('SELECT * FROM admin.claim_results_missing()');
    expect(await queueResults()).toBe(0);
    await as(db, null);
    await db.query("UPDATE admin.notification_event SET claimed_at = now() - interval '16 minutes' WHERE order_id = $1", [id(101)]);
    await asService();
    expect(await queueResults()).toBe(1);
    expect(await queueResults()).toBe(0);
    expect((await db.query('SELECT order_id FROM admin.claim_results_missing()')).rows).toEqual([]);
  });
});

describe('0085 item 6: a refused clinical workbook session', () => {
  test('the first refusal queues the lab\'s email with its mark; the next ones queue nothing', async () => {
    await as(db, U.admin);
    await db.query("SELECT admin.set_client_clinical_source($1, 'https://synthetic1-my.sharepoint.com/personal/synthetic_person_1', '0a1b2c3d-0000-4000-8000-000000000001', true)", [C.A]);
    await asService();
    // 0086 (ASTR11): the old signature always answers false (an older Admin never sends it itself).
    expect((await db.query('SELECT admin.note_clinical_sync_refused($1) AS r', [C.A])).rows[0].r).toBe(false);
    expect((await db.query('SELECT admin.note_clinical_sync_refused($1) AS r', [C.A])).rows[0].r).toBe(false);
    await as(db, null);
    const rows = await outbox("kind = 'clinical_workbook_changed'");
    expect(rows).toHaveLength(1);
    // 0086 (ASTR13): the code is the client id.
    expect(await resolved(rows[0].id)).toEqual({ kind: 'clinical_workbook_changed', orderId: null, code: C.A, clientId: C.A, clientName: 'Synthetic Lab Alpha', sync: 'session_refused' });
  });
});

describe('0085 is replay-safe', () => {
  test('applied twice: no error; the outbox, the log and the matrix rows unchanged', async () => {
    await asService();
    const queued = await queue(EVENT);
    await as(db, null);
    const snapshot = async () => ({
      outbox: await outbox(), rules: (await db.query("SELECT * FROM admin.notification_rule WHERE kind IN ('dataset_withdrawn', 'files_shared') ORDER BY kind")).rows,
      log: (await db.query('SELECT * FROM admin.notification_log ORDER BY id')).rows,
    });
    const before = await snapshot();
    await applyMigrations(db, '0085');
    expect(await snapshot()).toEqual(before);
    await asService();
    expect((await claim()).map((r) => r.id)).toContain(queued);
  });
});
