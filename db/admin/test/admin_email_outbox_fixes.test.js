// 0086_admin_email_outbox_fixes.sql (campaign "sample sync risks", W4a fixes round 1, 2026-12-09): the review of 0085
// (ASTR1-ASTR17). One session (PGlite); two workers at once are in admin_email_outbox_two_sessions.sh. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { as, C, count, freshDb, id, markPrivacy, U } from './helpers.js';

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
const one = (sql, params = []) => db.query(sql, params).then((r) => r.rows[0]);
const take = (only = null) => db.query('SELECT * FROM admin.take_notification_outbox($1)', [only]).then((r) => r.rows);
const close = (row, result) => one('SELECT admin.close_notification_outbox($1, $2, $3) AS state', [row.id, row.claim_token, result]).then((r) => r.state);
const outbox = (where = 'true', params = []) => db.query(`SELECT * FROM admin.notification_outbox WHERE ${where} ORDER BY created_at, id`, params).then((r) => r.rows);
const EVENT = { kind: 'order_requested', orderId: id(101), code: 'ORD001', title: 'Synthetic plasma', clientId: C.A, clientName: 'Synthetic Lab Alpha' };
const queue = (event) => one('SELECT admin.queue_notification($1) AS id', [event]).then((r) => r.id);
// Move the clock of a row back (as the migration owner), then act as the service role again.
async function age(rowId, sets) {
  await as(db, null);
  await db.query(`UPDATE admin.notification_outbox SET ${sets} WHERE id = $1`, [rowId]);
  await asService();
}

describe('ASTR1: each event queues its email in its own transaction, with a stable key', () => {
  test('release, order request, answer, access request, shipment and receipt: queued by the new functions only, once per event', async () => {
    // A built version 2 of order 101 (pseudonymised, checked), signed by two eligible people, released through the new function.
    await as(db, null);
    const v2 = id(7001);
    const sha = (c) => c.repeat(64);
    await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)`, [v2, C.A, id(101), id(405), sha('c'), sha('d'), sha('e')]);
    await markPrivacy(db, { dataset: v2, pseudonymised: true });
    await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared'), ($5, $2, $3, $6, 'approved')",
      [id(7002), C.A, v2, U.owner, id(7003), U.admin]);
    await as(db, U.owner);
    const released = (await one('SELECT admin.release_dataset_notify($1, $2) AS id', [v2, 'datasets/companion.json'])).id;
    await as(db, null);
    const [row] = await outbox('id = $1', [released]);
    expect(row).toMatchObject({ kind: 'dataset_released', dedupe_key: `dataset_released:${v2}`, order_id: id(101), by_reference: true });
    // References only: no client name, no title.
    expect(row.event).toEqual({ kind: 'dataset_released', datasetId: v2 });
    expect(await count(db, "SELECT 1 FROM admin.dataset WHERE id = $1 AND status = 'released'", [v2])).toBe(1);

    // A refused event queues nothing (the same transaction).
    await as(db, U.operator);
    expect(await code(db.query('SELECT admin.release_dataset_notify($1, $2)', [id(209), 'x']))).toBe('42501');

    // An order request and its answer.
    await as(db, U.aReq);
    const requested = await one("SELECT admin.request_order_notify($1, NULL, 'Synthetic serum', 'serum', 4, NULL, NULL) AS r", [C.A]).then((r) => r.r);
    expect(requested).toEqual({ orderId: expect.any(String), outbox: expect.any(String) });
    await as(db, U.operator);
    const declined = (await one("SELECT admin.decline_order_notify($1, 'No capacity this month') AS id", [requested.orderId])).id;
    await as(db, null);
    expect((await outbox('id IN ($1, $2)', [requested.outbox, declined])).map((r) => [r.kind, r.dedupe_key, r.event])).toEqual([
      ['order_requested', `order_requested:${requested.orderId}`, { kind: 'order_requested' }],
      ['request_answered', `request_answered:${requested.orderId}`, { kind: 'request_answered' }],
    ]);

    // An access request: the reference, never the name or the organisation (ASTR9).
    await asService();
    const access = await one("SELECT admin.submit_access_request_notify('Synthetic Person', 'synthetic.person@example.test', 'Synthetic Org', 'pi_lab', NULL) AS r").then((r) => r.r);
    expect(access.reference).toMatch(/^AR-/);
    await as(db, null);
    const [accessRow] = await outbox('id = $1', [access.outbox]);
    expect(Object.keys(accessRow.event).sort()).toEqual(['kind', 'requestId']);
    expect(JSON.stringify(accessRow.event)).not.toMatch(/Synthetic (Person|Org)|example\.test/);

    // A shipment that arrived thawed: its arrival and the failed gate; a receipt is its own key.
    await as(db, U.operator);
    const shipment = await one("SELECT admin.receive_shipment_notify($1, 'courier', 'T-1', 'thawed', 2, NULL) AS r", [id(101)]).then((r) => r.r);
    await as(db, null);
    expect((await outbox("id = ANY($1::uuid[]) ", [shipment.outbox])).map((r) => r.dedupe_key).sort())
      .toEqual([`gate_failed:${shipment.shipmentId}`, `shipment_received:${shipment.shipmentId}`]);
    // The key is stable: queueing the same event again returns the same row.
    const again = (await one("SELECT admin.enqueue_notification('dataset_released', $1, $2, $3) AS id", [`dataset_released:${v2}`, id(101), { datasetId: v2 }])).id;
    expect(again).toBe(released);
    expect(await count(db, "SELECT 1 FROM admin.notification_outbox WHERE dedupe_key = $1", [`dataset_released:${v2}`])).toBe(1);
  });

  test('the functions keep their callers: lab writers, client requesters, the service role for the public form', async () => {
    const privileges = async (fn) => one(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', '${fn}', 'EXECUTE') AS app, has_function_privilege('service_role', '${fn}', 'EXECUTE') AS service`);
    for (const fn of ['admin.release_dataset_notify(uuid, text)', 'admin.request_order_notify(uuid, uuid, text, text, integer, text, text)',
      'admin.accept_order_notify(uuid, uuid)', 'admin.decline_order_notify(uuid, text)', 'admin.receive_shipment_notify(uuid, text, text, text, integer, text)',
      'admin.confirm_shipment_receipt_notify(uuid, text, text)']) expect(await privileges(fn), fn).toMatchObject({ anon: false, app: true });
    expect(await privileges('admin.submit_access_request_notify(text, text, text, text, text)')).toEqual({ anon: false, app: false, service: true });
    for (const fn of ['admin.enqueue_notification(text, text, uuid, jsonb, timestamp with time zone)', 'admin.notification_outbox_event(admin.notification_outbox)']) {
      expect(await privileges(fn), fn).toEqual({ anon: false, app: false, service: false });
    }
  });
});

describe('ASTR9: the outbox keeps references; the worker reads only what the email needs, when it sends', () => {
  test('an access request erased or answered before the send sends nothing; a pending one is read at send time', async () => {
    await asService();
    const access = await one("SELECT admin.submit_access_request_notify('Synthetic Person', 'synthetic.person@example.test', 'Synthetic Org', 'company', NULL) AS r").then((r) => r.r);
    const [row] = await take(access.outbox);
    expect(row.event).toEqual({ kind: 'access_requested', reference: access.reference, fullName: 'Synthetic Person', organisation: 'Synthetic Org' });
    expect(await close(row, 'retry')).toBe('retry');
    // Declined (and so answered) before the retry: nothing is sent, the row is cancelled without its text.
    await as(db, null);
    await db.query("UPDATE admin.access_request SET status = 'declined', decided_at = now(), decline_reason = 'synthetic' WHERE id = $1", [(await outbox('id = $1', [access.outbox]))[0].event.requestId]);
    await age(access.outbox, 'claimed_until = now()');
    expect(await take(access.outbox)).toEqual([]);
    await as(db, null);
    expect((await outbox('id = $1', [access.outbox]))[0]).toMatchObject({ outcome: 'cancelled', event: null });
  });

  test('a withdrawal with a long reason no longer depends on the outbox\'s size cap', async () => {
    await as(db, U.owner);
    const reason = 'Synthetic reason. '.repeat(4000).trim();
    const queued = (await one('SELECT admin.withdraw_dataset($1, $2, false) AS id', [id(109), reason])).id;
    await as(db, null);
    const [row] = await outbox('id = $1', [queued]);
    expect(row.event).toEqual({ kind: 'dataset_withdrawn', datasetId: id(109), filesHidden: false });
  });
});

describe('ASTR7: a withdrawn version the client may not read is announced to the lab only', () => {
  test('a pseudonymised version reaches the client\'s audience; one that is not is scoped to the lab', async () => {
    await as(db, U.owner);
    const queued = (await one("SELECT admin.withdraw_dataset($1, 'Wrong normalisation', true) AS id", [id(109)])).id;
    await asService();
    const [row] = await take(queued);
    expect(row.event).toMatchObject({ kind: 'dataset_withdrawn', datasetId: id(109), code: 'ORD001', clientName: 'Synthetic Lab Alpha', version: 1, reason: 'Wrong normalisation', filesHidden: false });
    expect(row.event.scope).toBeUndefined();
    // Client B's historical version 2, released before client pseudonyms (0058): the client's people cannot read it.
    await as(db, null);
    const legacy = id(7201);
    await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)`, [legacy, C.B, id(201), id(405), 'c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)]);
    await markPrivacy(db, { dataset: legacy, pseudonymised: false });
    await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared'), ($5, $2, $3, $6, 'approved')",
      [id(7202), C.B, legacy, U.owner, id(7203), U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [legacy]);
    expect(await one('SELECT admin.is_pseudonymised_version($1) AS p', [legacy])).toEqual({ p: false });
    await as(db, U.owner);
    const hidden = (await one("SELECT admin.withdraw_dataset($1, 'Synthetic historical reason', false) AS id", [legacy])).id;
    await asService();
    const [lab] = await take(hidden);
    expect(lab.event).toMatchObject({ kind: 'dataset_withdrawn', datasetId: legacy, version: 2, scope: 'lab' });
  });
});

describe('ASTR6, ASTR10, ASTR17: a file shared with the client', () => {
  const addFile = (order, n, visible) => db.query(`SELECT admin.add_deliverable($1, NULL, $2, 'report', 'f${n}.pdf', 'application/pdf', 10, $3, $4) AS id`,
    [order, `Shared file ${n}`, String(n % 10).repeat(63) + 'f', visible]).then((r) => r.rows[0].id);
  // The share emails of this test (the seed's are moved three hours back, done).
  const shares = (order) => outbox("kind = 'files_shared' AND order_id = $1 AND created_at > now() - interval '1 hour'", [order]);
  beforeEach(async () => {
    await as(db, null);
    await db.query(`UPDATE admin.notification_outbox SET created_at = now() - interval '3 hours', due_at = now() - interval '3 hours',
      done_at = now() - interval '3 hours', outcome = 'done', event = NULL WHERE kind = 'files_shared' AND done_at IS NULL`);
  });

  test('ASTR6: the row keeps file ids; a file hidden before the send is not named, and nothing is sent when none is visible', async () => {
    await as(db, U.operator);
    const a = await addFile(id(101), 1, true);
    const b = await addFile(id(101), 2, true);
    await db.query('SELECT admin.set_deliverable_visibility($1, false)', [b]);
    await db.query('SELECT admin.set_deliverable_visibility($1, true)', [b]);
    await as(db, null);
    const [row] = await shares(id(101));
    expect(row.event).toEqual({ kind: 'files_shared', fileIds: [a, b] });
    await as(db, U.operator);
    await db.query('SELECT admin.set_deliverable_visibility($1, false)', [b]);
    await age(row.id, "due_at = now() - interval '1 minute'");
    const [taken] = await take(row.id);
    expect(taken.event).toMatchObject({ kind: 'files_shared', orderId: id(101), code: 'ORD001', clientId: C.A, files: ['Shared file 1'], count: 1 });
    expect(await close(taken, 'done')).toBe('done');
    // A second group whose only file is hidden again before the send: cancelled, nothing claimed.
    await as(db, U.operator);
    const c = await addFile(id(101), 3, true);
    await db.query('SELECT admin.set_deliverable_visibility($1, false)', [c]);
    await as(db, null);
    const second = (await shares(id(101))).at(-1);
    await age(row.id, "first_claimed_at = now() - interval '2 hours'");
    await age(second.id, "created_at = now() - interval '2 hours', due_at = now() - interval '1 minute'");
    expect(await take(second.id)).toEqual([]);
    await as(db, null);
    expect((await outbox('id = $1', [second.id]))[0]).toMatchObject({ outcome: 'cancelled', event: null, attempts: 0 });
  });

  test('ASTR10: the group closes five minutes after its first file; the next email waits an hour from the effective send', async () => {
    await as(db, U.operator);
    await addFile(id(101), 1, true);
    await as(db, null);
    const [first] = await shares(id(101));
    // Six minutes later (still never taken): a new file opens a new group.
    await db.query("UPDATE admin.notification_outbox SET created_at = now() - interval '6 minutes', due_at = now() - interval '1 minute' WHERE id = $1", [first.id]);
    await as(db, U.operator);
    await addFile(id(101), 2, true);
    await as(db, null);
    let rows = await shares(id(101));
    expect(rows).toHaveLength(2);
    expect(rows[0].event.fileIds).toHaveLength(1);
    // The first is sent now (late); the second is not taken before an hour after that send, even once it is due.
    await asService();
    const [sent] = await take(first.id);
    await as(db, null);
    await db.query(`INSERT INTO admin.notification_log(kind, user_id, email, subject, status, order_id, reference, outbox_id)
      VALUES ('files_shared', $1, 'someone@example.test', 'Files shared', 'sent', $2, 'ORD001', $3)`, [U.aReq, id(101), first.id]);
    await asService();
    expect(await close(sent, 'done')).toBe('done');
    await age(rows[1].id, "due_at = now() - interval '1 minute'");
    expect(await take(rows[1].id)).toEqual([]);
    await as(db, null);
    rows = await shares(id(101));
    // 0087 (ASTR10, round 2): an hour from the order's last email delivered (its log row), not from the first take.
    const { delivered } = (await db.query("SELECT max(created_at) AS delivered FROM admin.notification_log WHERE outbox_id = $1 AND status = 'sent'", [first.id])).rows[0];
    expect((new Date(rows[1].due_at) - new Date(delivered)) / 60000).toBeGreaterThanOrEqual(60);

  });

  test('ASTR17: two clients sharing in the same window get one email each, each with its own files only', async () => {
    await as(db, U.operator);
    await addFile(id(101), 1, true);
    await addFile(id(201), 2, true);
    await addFile(id(101), 3, true);
    await addFile(id(201), 4, true);
    await as(db, null);
    const a = await shares(id(101));
    const b = await shares(id(201));
    expect([a.length, b.length]).toEqual([1, 1]);
    await db.query("UPDATE admin.notification_outbox SET due_at = now() - interval '1 minute' WHERE id IN ($1, $2)", [a[0].id, b[0].id]);
    await asService();
    const [ta] = await take(a[0].id);
    const [tb] = await take(b[0].id);
    expect([ta.event.clientId, ta.event.code, ta.event.files]).toEqual([C.A, 'ORD001', ['Shared file 1', 'Shared file 3']]);
    expect([tb.event.clientId, tb.event.code, tb.event.files]).toEqual([C.B, 'ORD002', ['Shared file 2', 'Shared file 4']]);
  });
});

describe('ASTR3, ASTR4: the results reminder', () => {
  async function acquireOrderA(daysAgo) {
    await as(db, null);
    await db.query("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [id(101)]);
    await db.query(`INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action, after)
      VALUES (now() - make_interval(days => $1), $2, $3, 'order', $4, 'UPDATE', '{"stage": "acquired"}')`, [daysAgo, U.operator, C.A, id(101)]);
  }
  const setDays = async (days) => { await as(db, U.admin); await db.query("SELECT admin.set_notification_rule('results_missing', '{operator,admin}', false, false, false, false, $1)", [days]); };
  const queueResults = () => one('SELECT admin.queue_results_missing() AS n').then((r) => r.n);
  const event = async () => {
    const role = (await one('SELECT current_user AS r')).r;
    await db.exec('RESET ROLE');
    const row = await one("SELECT claimed_at, sent_at FROM admin.notification_event WHERE kind = 'results_missing' AND order_id = $1", [id(101)]);
    await db.exec(`SET ROLE ${role}`);
    return row;
  };
  const logSent = (outboxId, status) => db.query(`INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, order_id, reference, outbox_id)
    VALUES ('results_missing', $1, 'operator@example.test', 'No results TXT for ORD001 after 3 days', $2, $3, $4, 'ORD001', $5)`,
  [U.operator, status, status === 'sent' ? null : 'Sending is off (ADMIN_NOTIFY_ENABLED is not true)', id(101), outboxId]);

  test('ASTR3: queued is not sent; a postponed reminder stays pending; sent_at is set by the first accepted email', async () => {
    await acquireOrderA(4);
    await asService();
    expect(await queueResults()).toBe(1);
    expect((await event()).sent_at).toBeNull();
    await as(db, null);
    const [row] = await outbox("kind = 'results_missing'");
    await asService();
    expect(row.event).toEqual({ kind: 'results_missing', orderId: id(101) });
    // Sending is off on the server when the worker takes it: postponed, the attempt given back, nothing logged.
    const [taken] = await take();
    expect(taken.event).toMatchObject({ kind: 'results_missing', orderId: id(101), code: 'ORD001', days: 3 });
    expect(await close(taken, 'postpone')).toBe('postponed');
    await as(db, null);
    const [after] = await outbox('id = $1', [row.id]);
    expect(after).toMatchObject({ attempts: 0, first_claimed_at: null, done_at: null, claimed_until: null });
    expect(new Date(after.due_at) > new Date()).toBe(true);
    // Not queued twice while it is pending, even once the old lease ran out.
    await db.query("UPDATE admin.notification_event SET claimed_at = now() - interval '1 hour' WHERE order_id = $1", [id(101)]);
    await asService();
    expect(await queueResults()).toBe(0);
    expect((await db.query('SELECT order_id FROM admin.claim_results_missing()')).rows).toEqual([]);
    // Turned on: the reminder goes; the first accepted email marks the order announced.
    await age(row.id, "due_at = now() - interval '1 second'");
    const [again] = await take();
    await logSent(again.id, 'sent');
    expect((await event()).sent_at).not.toBeNull();
    expect(await close(again, 'done')).toBe('done');
  });

  test('ASTR4: a reminder no longer due when the worker takes it is cancelled; due again later, it is queued again once', async () => {
    await acquireOrderA(4);
    await asService();
    expect(await queueResults()).toBe(1);
    await setDays(10);
    await asService();
    expect(await take()).toEqual([]);
    await as(db, null);
    expect((await outbox("kind = 'results_missing'"))[0]).toMatchObject({ outcome: 'cancelled', event: null });
    await db.query("UPDATE admin.notification_event SET claimed_at = now() - interval '16 minutes' WHERE order_id = $1", [id(101)]);
    await asService();
    expect(await queueResults()).toBe(0);
    await setDays(3);
    await asService();
    expect(await queueResults()).toBe(1);
    expect(await queueResults()).toBe(0);
    // Results accepted (the order moves on) before the send: cancelled too.
    await as(db, null);
    await db.query("UPDATE admin.\"order\" SET stage = 'processed' WHERE id = $1", [id(101)]).catch(async () => db.query("UPDATE admin.\"order\" SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [id(101)]));
    await asService();
    expect(await take()).toEqual([]);
  });
});

describe('ASTR12, ASTR14: the effective state of a row', () => {
  test('close answers what SQL did: done, retry, gave_up after the sixth attempt, lost for a token that no longer holds', async () => {
    await asService();
    const queued = await queue(EVENT);
    let row;
    for (let attempt = 1; attempt <= 6; attempt++) {
      [row] = await take();
      expect(row, `attempt ${attempt}`).toMatchObject({ id: queued, attempts: attempt });
      const state = await close(row, 'retry');
      expect(state).toBe(attempt < 6 ? 'retry' : 'gave_up');
      if (attempt < 6) await age(queued, 'claimed_until = now()');
    }
    expect(await close(row, 'done')).toBe('lost');
    expect(await code(close(row, 'nothing'))).toBe('22023');
  });

  test('expired and given-up rows are reported once, by id and kind only, in batches that skip locked rows; the claim never waits on them', async () => {
    await asService();
    const stale = await queue(EVENT);
    const old = await queue({ ...EVENT, code: 'ORD009' });
    const fresh = await queue({ ...EVENT, code: 'ORD010' });
    await take(stale);
    await age(stale, "first_claimed_at = now() - interval '23 hours 1 minute', claimed_until = now() - interval '1 minute'");
    await age(old, "created_at = now() - interval '8 days', due_at = now() - interval '8 days'");
    // The claim skips both without touching them.
    expect((await take()).map((r) => r.id)).toEqual([fresh]);
    await as(db, null);
    expect((await outbox('id IN ($1, $2)', [stale, old])).map((r) => r.done_at)).toEqual([null, null]);
    await asService();
    const first = (await db.query('SELECT * FROM admin.expire_notification_outbox(1)')).rows;
    const second = (await db.query('SELECT * FROM admin.expire_notification_outbox(10)')).rows;
    expect([...first, ...second].map((r) => [r.id, r.kind, r.outcome]).sort()).toEqual([[old, 'order_requested', 'expired'], [stale, 'order_requested', 'expired']].sort());
    expect(Object.keys(first[0]).sort()).toEqual(['id', 'kind', 'outcome']);
    expect((await db.query('SELECT * FROM admin.expire_notification_outbox(10)')).rows).toEqual([]);
    await as(db, null);
    expect((await outbox('id IN ($1, $2)', [stale, old])).map((r) => r.event)).toEqual([null, null]);
  });
});

describe('ASTR5, ASTR15: the audience by pages, each recipient checked when taken, only while the reservation holds', () => {
  test('the audience is walked by user id until exhausted', async () => {
    await asService();
    const all = (await db.query('SELECT user_id FROM admin.notification_audience($1)', [C.A])).rows.map((r) => r.user_id);
    const seen = [];
    let after = null;
    for (let page = 0; page < 20; page++) {
      const rows = (await db.query('SELECT * FROM admin.notification_audience_page($1, $2, 2)', [C.A, after])).rows;
      const users = [...new Set(rows.map((r) => r.user_id))];
      seen.push(...users);
      if (users.length < 2) break;
      after = users.at(-1);
    }
    expect(seen).toEqual([...new Set(all)].sort());
  });

  test('a recipient removed, readdressed or turned off after the page was read is read again when taken; a lapsed reservation stops the worker', async () => {
    await asService();
    const queued = await queue(EVENT);
    const [row] = await take();
    const recipient = (user) => db.query('SELECT * FROM admin.notification_outbox_recipient($1, $2, $3, $4)', [row.id, row.claim_token, C.A, user]).then((r) => r.rows);
    expect(await recipient(U.aReq)).toEqual([{ held: true, user_id: U.aReq, email: 'areq@example.test', lab_role: null, client_role: 'requester', off: [] }]);
    await as(db, null);
    await db.query("UPDATE admin.client_member SET archived_at = now(), archived_reason = 'synthetic' WHERE user_id = $1 AND client_id = $2", [U.aReq, C.A]);
    await db.query("UPDATE auth.users SET email = 'aadmin.new@example.test' WHERE id = $1", [U.aAdmin]);
    await db.query("INSERT INTO admin.notification_pref(user_id, kind, enabled) VALUES ($1, 'order_requested', false)", [U.owner]);
    await asService();
    expect(await recipient(U.aReq)).toEqual([]);
    expect((await recipient(U.aAdmin))[0]).toMatchObject({ held: true, email: 'aadmin.new@example.test' });
    expect((await recipient(U.owner))[0]).toMatchObject({ held: true, off: ['order_requested'] });
    // Less than a minute left, or another worker's token: not held.
    await age(queued, "claimed_until = now() + interval '30 seconds'");
    expect(await recipient(U.owner)).toEqual([{ held: false, user_id: null, email: null, lab_role: null, client_role: null, off: null }]);
    await age(queued, "claimed_until = now() + interval '10 minutes', claim_token = gen_random_uuid()");
    expect((await recipient(U.owner))[0].held).toBe(false);
  });
});

describe('ASTR11, ASTR13: the refused clinical session', () => {
  test('the old signature queues and answers false (an older Admin never sends it itself); the new one answers the real mark; the reference is the client id', async () => {
    await as(db, U.admin);
    await db.query("SELECT admin.set_client_clinical_source($1, 'https://synthetic1-my.sharepoint.com/personal/synthetic_person_1', '0a1b2c3d-0000-4000-8000-000000000001', true)", [C.A]);
    await asService();
    expect((await one('SELECT admin.note_clinical_sync_refused($1) AS r', [C.A])).r).toBe(false);
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.notification_outbox WHERE kind = 'clinical_workbook_changed'")).toBe(1);
    await db.query('UPDATE admin.client_clinical_sync SET refused_since = NULL WHERE client_id = $1', [C.A]);
    await asService();
    const queued = (await one('SELECT admin.queue_clinical_sync_refused($1) AS id', [C.A])).id;
    expect(queued).toEqual(expect.any(String));
    expect((await one('SELECT admin.queue_clinical_sync_refused($1) AS id', [C.A])).id).toBeNull();
    const [row] = await take(queued);
    expect(row.event).toEqual({ kind: 'clinical_workbook_changed', orderId: null, code: C.A, clientId: C.A, clientName: 'Synthetic Lab Alpha', sync: 'session_refused' });
  });

  test('a log row\'s reference never keeps an address, and a clinical row\'s reference is its client id, old rows too', async () => {
    await asService();
    await db.query(`INSERT INTO admin.notification_log(kind, user_id, email, subject, status, client_id, reference)
      VALUES ('clinical_workbook_changed', $1, 'owner@example.test', 'Clinical workbook synced', 'sent', $2, 'Lab of someone@example.test'),
             ('order_requested', $1, 'owner@example.test', 'New order request', 'sent', $2, 'ORD x@example.test')`, [U.owner, C.A]);
    await as(db, null);
    expect((await db.query("SELECT kind, reference FROM admin.notification_log WHERE user_id = $1 AND created_at > now() - interval '1 minute' ORDER BY kind", [U.owner])).rows)
      .toEqual([{ kind: 'clinical_workbook_changed', reference: C.A }, { kind: 'order_requested', reference: 'ORD [address removed]' }]);
  });
});

describe('ASTR16: pg_temp is searched last', () => {
  test('every privileged function of 0086 pins pg_temp last; a temporary type named like a built-in never breaks the worker', async () => {
    const names = ['withdraw_dataset', 'take_notification_outbox', 'close_notification_outbox', 'expire_notification_outbox', 'notification_outbox_event',
      'enqueue_notification', 'queue_files_shared', 'queue_deliverable_shared', 'queue_results_missing', 'claim_results_missing', 'note_clinical_sync_refused',
      'queue_clinical_sync_refused', 'notification_audience_page', 'notification_outbox_recipient', 'release_dataset_notify', 'request_order_notify',
      'accept_order_notify', 'decline_order_notify', 'submit_access_request_notify', 'receive_shipment_notify', 'confirm_shipment_receipt_notify',
      'claim_notification_outbox', 'finish_notification_outbox', 'queue_notification', 'results_missing_due', 'note_results_missing_sent', 'notification_log_clean_text'];
    const rows = (await db.query(`SELECT p.oid::regprocedure::text AS name, p.proconfig FROM pg_proc p
      WHERE p.pronamespace = 'admin'::regnamespace AND p.prosecdef AND p.proname = ANY($1) ORDER BY 1`, [names])).rows;
    expect(new Set(rows.map((r) => r.name.split('(')[0].replace('admin.', '')))).toEqual(new Set(names));
    for (const f of rows) expect(f.proconfig, f.name).toEqual(['search_path=pg_catalog, admin, pg_temp']);

    // The worker's path (take, close) with the caller's temporary types named like built-ins.
    await asService();
    const queued = await queue(EVENT);
    await db.exec("RESET ROLE; CREATE TYPE pg_temp.text AS ENUM ('shadow'); CREATE TYPE pg_temp.uuid AS ENUM ('shadow'); CREATE TYPE pg_temp.jsonb AS ENUM ('shadow')");
    await asService();
    const [row] = await take(queued);
    const state = await close(row, 'done');
    await db.exec('RESET ROLE; DROP TYPE pg_temp.text; DROP TYPE pg_temp.uuid; DROP TYPE pg_temp.jsonb');
    expect([row.id, state]).toEqual([queued, 'done']);
  });
});
