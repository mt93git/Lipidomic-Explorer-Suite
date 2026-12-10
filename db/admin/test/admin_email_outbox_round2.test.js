// 0087_admin_email_outbox_round2.sql and 0088_admin_email_outbox_round2_fixes.sql (campaign "sample sync risks", W4a, review round 2, 2026-12-09): ASTR1, ASTR3,
// ASTR5, ASTR6, ASTR9, ASTR10, ASTR12, ASTR13, ASTR15-ASTR21 and the access declined email. One session (PGlite); two
// workers at once are in admin_email_outbox_two_sessions.sh. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, markPrivacy, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const code = async (p) => p.then(() => 'ok', (e) => e.code);
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
const one = (sql, params = []) => db.query(sql, params).then((r) => r.rows[0]);
const take = (only = null) => db.query('SELECT * FROM admin.take_notification_outbox_row($1)', [only]).then((r) => r.rows);
const close = (row, result) => one('SELECT admin.close_notification_outbox($1, $2, $3) AS state', [row.id, row.claim_token, result]).then((r) => r.state);
const expire = () => db.query('SELECT * FROM admin.expire_notification_outbox(100)').then((r) => r.rows);
const outbox = (where = 'true', params = []) => db.query(`SELECT * FROM admin.notification_outbox WHERE ${where} ORDER BY created_at, id`, params).then((r) => r.rows);
const person = (row, user, event = row.event, client = C.A) =>
  db.query('SELECT * FROM admin.notification_outbox_person($1, $2, $3, $4, $5)', [row.id, row.claim_token, event, client, user]).then((r) => r.rows);
// As the migration owner: change rows, then act as the service role again.
async function owner(sql, params = []) {
  await as(db, null);
  const rows = (await db.query(sql, params)).rows;
  await asService();
  return rows;
}
// Every row queued by the seed is finished, so take() sees only this test's rows.
async function quiet() {
  await as(db, null);
  await db.query("UPDATE admin.notification_outbox SET done_at = now(), outcome = 'done', event = NULL, claimed_until = NULL WHERE done_at IS NULL");
}
const logSent = (outboxId, kind, user, orderId, at = 'now()') => db.query(`INSERT INTO admin.notification_log(created_at, kind, user_id, email, subject, status, order_id, reference, outbox_id)
  VALUES (${at}, $1, $2, 'operator@example.test', 'Synthetic subject', 'sent', $3, 'ORD001', $4)`, [kind, user, orderId, outboxId]);

async function releasable() {
  await as(db, null);
  const v2 = id(7001);
  await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
    VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)`, [v2, C.A, id(101), id(405), 'c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)]);
  await markPrivacy(db, { dataset: v2, pseudonymised: true });
  await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared'), ($5, $2, $3, $6, 'approved')",
    [id(7002), C.A, v2, U.owner, id(7003), U.admin]);
  return v2;
}

describe('ASTR1: the old signatures queue exactly like the new ones, in their own transaction', () => {
  test('release, order request and answer, arrival, receipt and access request through the old functions: one row each, with the new functions\' keys', async () => {
    await quiet();
    const v2 = await releasable();
    await as(db, U.owner);
    await db.query('SELECT admin.release_dataset($1, $2)', [v2, 'datasets/companion.json']);
    await as(db, U.aReq);
    const orderId = (await one("SELECT admin.request_order($1, NULL, 'Synthetic serum', 'serum', 4, NULL, NULL) AS id", [C.A])).id;
    await as(db, U.operator);
    await db.query("SELECT admin.decline_order($1, 'No capacity this month')", [orderId]);
    const shipmentId = (await one("SELECT admin.receive_shipment($1, 'courier', 'T-1', 'thawed', 2, NULL) AS id", [id(101)])).id;
    await asService();
    const reference = (await one("SELECT admin.submit_access_request('Synthetic Person', 'synthetic.person@example.test', 'Synthetic Org', 'pi_lab', NULL) AS r")).r;
    await as(db, null);
    const requestId = (await one('SELECT id FROM admin.access_request WHERE email = $1', ['synthetic.person@example.test'])).id;
    expect(reference).toMatch(/^AR-\d{4}$/);
    expect((await outbox('done_at IS NULL')).map((r) => r.dedupe_key).sort()).toEqual([
      `access_requested:${requestId}`, `dataset_released:${v2}`, `gate_failed:${shipmentId}`, `order_requested:${orderId}`,
      `request_answered:${orderId}`, `shipment_received:${shipmentId}`,
    ].sort());
    // The new function finds the same row (the key): never a second one.
    await as(db, U.aReq);
    const again = await one("SELECT admin.request_order_notify($1, NULL, 'Synthetic plasma', 'plasma', 2, NULL, NULL) AS r", [C.A]).then((r) => r.r);
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.notification_outbox WHERE dedupe_key = $1', [`order_requested:${again.orderId}`])).toBe(1);
  });

  test('ASTR20: a receipt with a discrepancy through confirm_shipment_receipt_notify queues its counts and the note is read when sent', async () => {
    await as(db, null);
    await db.query('UPDATE admin.shipment SET received_at = now() WHERE id = $1', [id(102)]);
    await quiet();
    await as(db, U.operator);
    // The seed checked in one of the two tubes: one missing.
    const answer = (await one("SELECT admin.confirm_shipment_receipt_notify($1, 'One synthetic tube did not arrive', '-80 °C') AS r", [id(102)])).r;
    expect(answer).toMatchObject({ expected: 2, checked_in: 1, missing: 1, damaged: 0, outbox: expect.any(String) });
    await as(db, null);
    const [row] = await outbox('id = $1', [answer.outbox]);
    expect(row).toMatchObject({ kind: 'shipment_received', dedupe_key: `shipment_receipt:${id(102)}` });
    expect(row.event).toEqual({ kind: 'shipment_received', shipmentId: id(102), receipt: { expected: 2, checkedIn: 1, missing: 1, notIntact: 0 } });
    await asService();
    const [taken] = await take(answer.outbox);
    expect(taken.event.checkin).toEqual({ expected: 2, checkedIn: 1, missing: 1, notIntact: 0, note: 'One synthetic tube did not arrive' });
    expect(taken.idem_key).toBe(`shipment_receipt:${id(102)}`);
  });

  test('a batch acquired through the old acquire_batch: the lab once and each order once, built when taken', async () => {
    await as(db, null);
    const code = Object.fromEntries((await db.query('SELECT id, sample_code FROM admin.sample')).rows.map((r) => [r.id, r.sample_code]));
    await db.query("UPDATE admin.\"order\" SET stage = 'registered'");
    await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
    await quiet();
    await as(db, U.operator);
    const inj = [{ seq: 1, sample_type: 'Blank', sample_name: 'Blank_001', sample_id: null, plate: 'P1', vial: 'B1' },
      ...[id(103), id(203)].map((s, n) => ({ seq: n + 2, sample_type: 'Unknown', sample_name: code[s], sample_id: s, plate: 'P1', vial: `A${n + 2}` }))];
    const bid = (await one("SELECT admin.create_batch(NULL, $1, '{}'::jsonb, $2::jsonb) AS id", [id(501), JSON.stringify(inj)])).id;
    await as(db, null);
    const rows = (await db.query(`SELECT i.seq, i.sample_type, i.sample_name, i.client_id, i.aliquot_id, coalesce(i.plate, '') AS plate, coalesce(i.vial, '') AS vial
      FROM admin.injection i JOIN admin.batch_version v ON v.id = i.batch_version_id WHERE v.batch_id = $1 AND i.archived_at IS NULL ORDER BY i.seq`, [bid])).rows;
    await as(db, U.operator);
    await db.query('SELECT admin.mark_batch_exported($1, $2, $3::jsonb)', [bid, 'c'.repeat(64), JSON.stringify(rows)]);
    await db.query('SELECT admin.acquire_batch($1)', [bid]);
    await as(db, null);
    const queued = await outbox("kind = 'batch_acquired' AND done_at IS NULL");
    expect(queued.map((r) => [r.order_id, r.event.scope])).toEqual(expect.arrayContaining([[null, 'lab'], [id(101), 'client'], [id(201), 'client']]));
    expect(queued).toHaveLength(3);
    const name = (await one('SELECT name FROM admin.batch WHERE id = $1', [bid])).name;
    await asService();
    const built = [];
    for (const r of queued) built.push((await take(r.id))[0].event);
    expect(built.find((e) => e.scope === 'lab')).toEqual({ kind: 'batch_acquired', scope: 'lab', batch: name, orderId: null, code: name, clientId: null, clientName: null, orders: expect.any(Array) });
    expect(built.find((e) => e.orderId === id(101))).toMatchObject({ kind: 'batch_acquired', scope: 'client', batch: name, code: 'ORD001', clientId: C.A, clientName: 'Synthetic Lab Alpha' });
  });

  test('an applied clinical workbook through the old sync_clinical_workbook queues its email in the same transaction', async () => {
    await quiet();
    await asService();
    const answer = await one('SELECT admin.sync_clinical_workbook($1, $2, $3) AS r', [C.A, JSON.stringify([{ patient: 'SYN-001', age: 41, draws: [] }]), 'a'.repeat(64)]).then((r) => r.r);
    expect(answer).toMatchObject({ unchanged: false, patients_updated: 1 });
    await as(db, null);
    const rows = await outbox("kind = 'clinical_workbook_changed' AND done_at IS NULL");
    expect(rows).toHaveLength(1);
    expect(rows[0].event).toMatchObject({ kind: 'clinical_workbook_changed', clientId: C.A, sync: 'applied', patients: 1, completed: [], conflicts: [] });
  });
});

describe('ASTR9: an applied clinical workbook is queued by reference, never undone by the outbox', () => {
  test('the row keeps patient ids and field names; the codes and the client name are read when it is sent', async () => {
    await quiet();
    await asService();
    const conflicts = [{ patient: 'syn-001', fields: ['Age', 'Sex'] }, { patient: 'Not-Registered-7', fields: ['Age'] }];
    const answer = await one('SELECT admin.sync_clinical_workbook_notify($1, $2, $3, false, $4) AS r',
      [C.A, JSON.stringify([{ patient: 'SYN-001', age: 41, draws: [] }]), 'a'.repeat(64), JSON.stringify(conflicts)]).then((r) => r.r);
    expect(answer.outbox).toEqual(expect.any(String));
    await as(db, null);
    const [row] = await outbox('id = $1', [answer.outbox]);
    const patient = (await one("SELECT id FROM admin.patient WHERE client_id = $1 AND code = 'SYN-001'", [C.A])).id;
    expect(row.event).toEqual({ kind: 'clinical_workbook_changed', clientId: C.A, sync: 'applied', patients: 1, visits: 0, times: 0,
      completed: [], completedMore: 0, conflicts: [{ patientId: patient, fields: ['Age', 'Sex'] }], conflictsMore: 1 });
    expect(JSON.stringify(row.event)).not.toMatch(/SYN-001|Not-Registered|Synthetic Lab/);
    await asService();
    const [taken] = await take(answer.outbox);
    expect(taken.event).toMatchObject({ code: C.A, clientName: 'Synthetic Lab Alpha', conflicts: [{ patient: 'SYN-001', fields: ['Age', 'Sex'] }], conflictsMore: 1 });
  });

  test('thousands of conflicts never reach the 64 KiB cap: the workbook is applied and the rest counted', async () => {
    await quiet();
    await asService();
    const conflicts = Array.from({ length: 5000 }, (_, n) => ({ patient: n ? `Unknown-${n}` : 'SYN-001', fields: Array.from({ length: 30 }, (__, k) => `Field ${k}`) }));
    const answer = await one('SELECT admin.sync_clinical_workbook_notify($1, $2, $3, false, $4) AS r',
      [C.A, JSON.stringify([{ patient: 'SYN-001', age: 43, draws: [] }]), 'b'.repeat(64), JSON.stringify(conflicts)]).then((r) => r.r);
    expect(answer).toMatchObject({ unchanged: false, patients_updated: 1, outbox: expect.any(String) });
    await as(db, null);
    const [row] = await outbox('id = $1', [answer.outbox]);
    expect(row.event.conflicts).toHaveLength(1);
    expect(row.event.conflicts[0].fields).toHaveLength(12);
    expect(row.event.conflictsMore).toBe(4999);
  });
});

describe('ASTR18: the access request reference', () => {
  test('AR-1000 and AR-10000 are two requests, each queued with its own id', async () => {
    await quiet();
    await as(db, null);
    await db.query("SELECT setval(pg_get_serial_sequence('admin.access_request', 'number'), 999)");
    await asService();
    const first = await one("SELECT admin.submit_access_request_notify('Synthetic One', 'one@example.test', 'Synthetic Org', 'pi_lab', NULL) AS r").then((r) => r.r);
    await owner("SELECT setval(pg_get_serial_sequence('admin.access_request', 'number'), 9999)");
    const second = await one("SELECT admin.submit_access_request_notify('Synthetic Two', 'two@example.test', 'Synthetic Org', 'pi_lab', NULL) AS r").then((r) => r.r);
    expect([first.reference, second.reference]).toEqual(['AR-1000', 'AR-10000']);
    const rows = await owner('SELECT x.id, x.event, r.email FROM admin.notification_outbox x JOIN admin.access_request r ON r.id = (x.event ->> \'requestId\')::uuid WHERE x.id = ANY($1::uuid[]) ORDER BY r.number', [[first.outbox, second.outbox]]);
    expect(rows.map((r) => r.email)).toEqual(['one@example.test', 'two@example.test']);
  });
});

describe('ASTR6, ASTR5, ASTR21: each email is checked against the rows as they are, right before it is sent', () => {
  test('ASTR6: a file hidden after the row was taken makes the row stale (given back, rebuilt); a row holding titles is cancelled', async () => {
    await quiet();
    await as(db, U.operator);
    const add = (n) => one(`SELECT admin.add_deliverable($1, NULL, $2, 'report', $3, 'application/pdf', 10, $4, true) AS id`,
      [id(101), `Synthetic file ${n}`, `f${n}.pdf`, String(n).repeat(63) + 'f']).then((r) => r.id);
    const a = await add(1);
    const b = await add(2);
    await owner("UPDATE admin.notification_outbox SET due_at = now() WHERE kind = 'files_shared' AND done_at IS NULL");
    const [row] = await take();
    expect(row.event.files).toEqual(['Synthetic file 1', 'Synthetic file 2']);
    expect((await person(row, U.aReq))[0]).toMatchObject({ held: true, fresh: true, user_id: U.aReq });
    await as(db, U.operator);
    await db.query('SELECT admin.set_deliverable_visibility($1, false)', [b]);
    await asService();
    expect(await person(row, U.aReq)).toEqual([{ held: true, fresh: false, rule: null, user_id: null, email: null, lab_role: null, client_role: null, off: null }]);
    expect(await close(row, 'release')).toBe('released');
    const [again] = await take(row.id);
    expect([again.event.files, again.attempts]).toEqual([['Synthetic file 1'], 1]);
    expect(a).toEqual(expect.any(String));

    // A share row as 0085 queued it (titles, not ids): cancelled, never sent.
    const legacy = (await one('SELECT admin.queue_notification($1) AS id', [{ kind: 'files_shared', orderId: id(101), code: 'ORD001', title: null, clientId: C.A, clientName: 'Synthetic Lab Alpha', files: ['Hidden title'], count: 1 }])).id;
    expect(await take(legacy)).toEqual([]);
    expect((await owner('SELECT outcome, event FROM admin.notification_outbox WHERE id = $1', [legacy]))[0]).toEqual({ outcome: 'cancelled', event: null });
  });

  test('ASTR5: the matrix row in force is read with each recipient', async () => {
    await quiet();
    await as(db, U.owner);
    await db.query('SELECT admin.withdraw_dataset($1, $2, false)', [id(109), 'Synthetic reason']);
    await asService();
    const [row] = await take();
    expect((await person(row, U.aReq))[0].rule).toMatchObject({ kind: 'dataset_withdrawn', client_members: expect.any(Boolean) });
    await as(db, U.admin);
    await db.query("SELECT admin.set_notification_rule('dataset_withdrawn', '{operator}', false, true, false, false, NULL)");
    await asService();
    expect((await person(row, U.aReq))[0].rule).toMatchObject({ lab_roles: ['operator'], client_admin: true, requester: false, client_members: false });
  });

  test('ASTR21: a refused clinical session is sent only while its episode is active', async () => {
    await as(db, U.admin);
    await db.query("SELECT admin.set_client_clinical_source($1, 'https://synthetic1-my.sharepoint.com/personal/synthetic_person_1', '0a1b2c3d-0000-4000-8000-000000000001', true)", [C.A]);
    await quiet();
    await asService();
    const first = (await one('SELECT admin.queue_clinical_sync_refused($1) AS id', [C.A])).id;
    // The session works again before the send: the first episode is over.
    expect((await one('SELECT admin.note_clinical_sync($1, $2) AS r', [C.A, 'a'.repeat(64)])).r).toBe(true);
    const second = (await one('SELECT admin.queue_clinical_sync_refused($1) AS id', [C.A])).id;
    expect(second).not.toBe(first);
    expect(await take(first)).toEqual([]);
    expect((await owner('SELECT outcome FROM admin.notification_outbox WHERE id = $1', [first]))[0].outcome).toBe('cancelled');
    const [row] = await take(second);
    expect(row.event).toMatchObject({ sync: 'session_refused', clientId: C.A });
    // Resolved while it is being sent: the next recipient finds it stale.
    await asService();
    await one('SELECT admin.note_clinical_sync($1, $2) AS r', [C.A, 'a'.repeat(64)]);
    expect((await person(row, U.operator, row.event, null))[0]).toMatchObject({ held: true, fresh: false });
  });
});

describe('ASTR19, ASTR12: mandatory emails never expire silently; failures are reported until acknowledged', () => {
  test('a release email past seven days and six attempts is still sent, reported overdue every hour, closed only by delivery or by hand', async () => {
    await quiet();
    const v2 = await releasable();
    await as(db, U.owner);
    const queued = (await one('SELECT admin.release_dataset_notify($1, $2) AS id', [v2, 'datasets/companion.json'])).id;
    await owner("UPDATE admin.notification_outbox SET created_at = now() - interval '8 days', due_at = now() - interval '8 days' WHERE id = $1", [queued]);
    for (let attempt = 1; attempt <= 7; attempt++) {
      const [row] = await take(queued);
      expect(row?.attempts).toBe(attempt);
      expect(await close(row, 'retry')).toBe('retry');
      await owner('UPDATE admin.notification_outbox SET claimed_until = now() WHERE id = $1', [queued]);
    }
    expect(await expire()).toEqual([{ id: queued, kind: 'dataset_released', outcome: 'overdue' }]);
    expect(await expire()).toEqual([]);
    await owner("UPDATE admin.notification_outbox SET alert_reported_at = now() - interval '61 minutes' WHERE id = $1", [queued]);
    expect(await expire()).toEqual([{ id: queued, kind: 'dataset_released', outcome: 'overdue' }]);
    expect((await owner('SELECT done_at FROM admin.notification_outbox WHERE id = $1', [queued]))[0].done_at).toBeNull();
    expect((await one('SELECT admin.resolve_notification_outbox($1) AS ok', [queued])).ok).toBe(true);
    expect((await owner('SELECT outcome FROM admin.notification_outbox WHERE id = $1', [queued]))[0].outcome).toBe('resolved');
    await owner("UPDATE admin.notification_outbox SET alert_reported_at = now() - interval '2 hours' WHERE id = $1", [queued]);
    expect(await expire()).toEqual([]);
  });

  test('a row given up is reported again every hour until acknowledged', async () => {
    await quiet();
    await asService();
    const queued = (await one('SELECT admin.queue_notification($1) AS id', [{ kind: 'order_requested', orderId: id(101), code: 'ORD001', title: null, clientId: C.A, clientName: 'Synthetic Lab Alpha' }])).id;
    for (let attempt = 1; attempt <= 6; attempt++) {
      const [row] = await take(queued);
      expect(await close(row, 'retry')).toBe(attempt === 6 ? 'gave_up' : 'retry');
      await owner('UPDATE admin.notification_outbox SET claimed_until = now() WHERE id = $1 AND done_at IS NULL', [queued]);
    }
    expect(await expire()).toEqual([{ id: queued, kind: 'order_requested', outcome: 'gave_up' }]);
    expect(await expire()).toEqual([]);
    await owner("UPDATE admin.notification_outbox SET alert_reported_at = now() - interval '61 minutes' WHERE id = $1", [queued]);
    expect(await expire()).toEqual([{ id: queued, kind: 'order_requested', outcome: 'gave_up' }]);
    expect((await one('SELECT admin.acknowledge_notification_outbox($1) AS n', [[queued]])).n).toBe(1);
    await owner("UPDATE admin.notification_outbox SET alert_reported_at = now() - interval '2 hours' WHERE id = $1", [queued]);
    expect(await expire()).toEqual([]);
  });
});

describe('ASTR3, ASTR15, ASTR17, ASTR10: the worker\'s results', () => {
  async function dueReminder() {
    await as(db, null);
    await db.query("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [id(101)]);
    await db.query(`INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action, after)
      VALUES (now() - interval '5 days', $1, $2, 'order', $3, 'UPDATE', '{"stage": "acquired"}')`, [U.operator, C.A, id(101)]);
    await quiet();
    await asService();
    expect((await one('SELECT admin.queue_results_missing() AS n')).n).toBe(1);
    return (await owner("SELECT id FROM admin.notification_outbox WHERE kind = 'results_missing' AND done_at IS NULL"))[0].id;
  }

  test('ASTR3: a due reminder that reached nobody stays pending, its attempt given back, and never expires while it waits', async () => {
    const queued = await dueReminder();
    const [row] = await take(queued);
    expect(await close(row, 'done')).toBe('postponed');
    await owner("UPDATE admin.notification_outbox SET due_at = now(), created_at = now() - interval '8 days' WHERE id = $1", [queued]);
    expect(await expire()).toEqual([]);
    const [again] = await take(queued);
    expect(again.attempts).toBe(1);
    // Once one email was delivered, done is done.
    await owner('SELECT 1');
    await as(db, null);
    await logSent(queued, 'results_missing', U.operator, id(101));
    await asService();
    expect(await close(again, 'done')).toBe('done');
  });

  test('ASTR17: a recreated reminder keeps its provider key and the people already reached', async () => {
    const queued = await dueReminder();
    const [row] = await take(queued);
    expect(row.idem_key).toBe(`results_missing:${id(101)}`);
    await as(db, null);
    await logSent(queued, 'results_missing', U.operator, id(101));
    // The provider accepted, then the row was lost before it was closed: a later row of the same order.
    await db.query("UPDATE admin.notification_outbox SET done_at = now(), outcome = 'expired', event = NULL, claimed_until = NULL WHERE id = $1", [queued]);
    const recreated = (await one("INSERT INTO admin.notification_outbox(kind, order_id, by_reference, event) VALUES ('results_missing', $1, true, '{\"kind\":\"results_missing\"}') RETURNING id", [id(101)])).id;
    await asService();
    const [next] = await take(recreated);
    expect([next.idem_key, next.done_users]).toEqual([`results_missing:${id(101)}`, [U.operator]]);
  });

  test('ASTR15: release gives the attempt back', async () => {
    await quiet();
    await asService();
    const queued = (await one('SELECT admin.queue_notification($1) AS id', [{ kind: 'order_requested', orderId: id(101), code: 'ORD001', title: null, clientId: C.A, clientName: 'Synthetic Lab Alpha' }])).id;
    const [row] = await take(queued);
    expect(await close(row, 'release')).toBe('released');
    expect((await owner('SELECT attempts, first_claimed_at FROM admin.notification_outbox WHERE id = $1', [queued]))[0]).toEqual({ attempts: 0, first_claimed_at: null });
  });

  test('ASTR10: the next share email waits an hour from the last one delivered, not from when it was first taken', async () => {
    await quiet();
    await as(db, null);
    const first = (await one(`INSERT INTO admin.notification_outbox(kind, order_id, by_reference, event, created_at, due_at, attempts, first_claimed_at, done_at, outcome)
      VALUES ('files_shared', $1, true, NULL, now() - interval '3 hours', now() - interval '3 hours', 2, now() - interval '3 hours', now() - interval '10 minutes', 'done') RETURNING id`, [id(101)])).id;
    await logSent(first, 'files_shared', U.aReq, id(101), "now() - interval '10 minutes'");
    await as(db, U.operator);
    await one(`SELECT admin.add_deliverable($1, NULL, 'Synthetic later file', 'report', 'later.pdf', 'application/pdf', 10, $2, true) AS id`, [id(101), '9'.repeat(63) + 'f']);
    const second = (await owner("UPDATE admin.notification_outbox SET due_at = now() WHERE kind = 'files_shared' AND done_at IS NULL RETURNING id"))[0].id;
    expect(await take(second)).toEqual([]);
    const [{ due_at: due }] = await owner('SELECT due_at FROM admin.notification_outbox WHERE id = $1', [second]);
    expect(due.getTime()).toBeGreaterThan(Date.now() + 45 * 60_000);
  });
});

describe('ASTR13, ASTR20: the log reference', () => {
  test('a clinical row without a client id keeps no reference', async () => {
    await asService();
    await db.query(`INSERT INTO admin.notification_log(kind, user_id, email, subject, status, client_id, reference)
      VALUES ('clinical_workbook_changed', $1, 'owner@example.test', 'Clinical workbook synced', 'sent', NULL, 'Lab of Synthetic Person')`, [U.owner]);
    await as(db, null);
    expect((await one("SELECT reference FROM admin.notification_log WHERE kind = 'clinical_workbook_changed' AND user_id = $1", [U.owner])).reference).toBeNull();
  });

  test('rows logged before 0086 are cleaned by the migrations, through the guard (only the reference changes)', async () => {
    await db.close();
    db = await freshDb({ before: '0086' });
    await db.query("INSERT INTO auth.users(id, email) VALUES ($1, 'lab@example.test')", [U.owner]);
    await db.query(`INSERT INTO admin.notification_log(kind, user_id, email, subject, status, client_id, reference) VALUES
      ('clinical_workbook_changed', $1, 'lab@example.test', 'Clinical workbook synced', 'sent', NULL, 'Lab of Synthetic Person'),
      ('order_requested', $1, 'lab@example.test', 'New order request', 'sent', NULL, 'ORD x@example.test'),
      ('order_requested', $1, 'lab@example.test', 'New order request', 'sent', NULL, 'ORD002')`, [U.owner]);
    await applyMigrations(db, '0086');
    expect((await db.query('SELECT kind, reference FROM admin.notification_log ORDER BY reference NULLS FIRST')).rows).toEqual([
      { kind: 'clinical_workbook_changed', reference: null }, { kind: 'order_requested', reference: 'ORD [address removed]' }, { kind: 'order_requested', reference: 'ORD002' }]);
    // Any other change is still refused.
    expect(await code(db.query("UPDATE admin.notification_log SET reference = 'ORD003' WHERE reference = 'ORD002'"))).toBe('42501');
    expect(await code(db.query("UPDATE admin.notification_log SET subject = 'x' WHERE reference = 'ORD002'"))).toBe('42501');
  });
});

describe('0088: applying the outbox\'s migrations again', () => {
  test('0086, 0087 and 0088 applied again: no error, the take keeps both shapes, the Atlas revision does not move', async () => {
    await as(db, null);
    const before = (await one('SELECT revision FROM admin.atlas_registry_revision WHERE singleton')).revision;
    await applyMigrations(db, '0086');
    expect((await one('SELECT revision FROM admin.atlas_registry_revision WHERE singleton')).revision).toBe(before);
    const shape = async (fn) => (await one(`SELECT pg_get_function_result('${fn}'::regprocedure) AS r`)).r;
    expect(await shape('admin.take_notification_outbox(uuid)')).toBe('TABLE(id uuid, kind text, event jsonb, attempts integer, claim_token uuid, claimed_until timestamp with time zone, done_users uuid[])');
    expect(await shape('admin.take_notification_outbox_row(uuid)')).toMatch(/done_users uuid\[\], idem_key text\)$/);
  });
});

describe('ASTR16: the whole public path searches pg_temp last', () => {
  test('a client\'s order request with temporary types named like built-ins', async () => {
    await as(db, null);
    // Every admin function pinned (the delegated ones, what they call, the triggers and defaults their writes fire).
    const unpinned = (await db.query(`SELECT p.oid::regprocedure::text AS f FROM pg_proc p CROSS JOIN LATERAL unnest(p.proconfig) AS c(setting)
      WHERE p.pronamespace = 'admin'::regnamespace AND c.setting LIKE 'search_path=%' AND c.setting !~ ', pg_temp$'`)).rows;
    expect(unpinned).toEqual([]);
    await db.exec("CREATE TYPE pg_temp.text AS ENUM ('shadow'); CREATE TYPE pg_temp.uuid AS ENUM ('shadow'); CREATE TYPE pg_temp.jsonb AS ENUM ('shadow')");
    await as(db, U.aReq);
    const answer = await one("SELECT admin.request_order_notify($1, NULL, 'Synthetic serum', 'serum', 4, NULL, NULL) AS r", [C.A]).then((r) => r.r);
    expect(answer.outbox).toEqual(expect.any(String));
  });
});

describe('access declined: through the outbox by reference', () => {
  test('the note is kept with the request, the address and the note are read when sent, nothing after the erase', async () => {
    await quiet();
    await as(db, U.owner);
    const answer = (await one("SELECT admin.decline_access_request_notify($1, 'Internal reason', '  Try again   next year ') AS r", [id(700)])).r;
    expect(answer).toMatchObject({ email: 'robin@larch.example.test', reference: 'AR-0001', outbox: expect.any(String) });
    await as(db, null);
    const [row] = await outbox('id = $1', [answer.outbox]);
    expect(row.event).toEqual({ kind: 'access_declined', requestId: id(700) });
    expect((await one('SELECT decline_note FROM admin.access_request WHERE id = $1', [id(700)])).decline_note).toBe('Try again next year');
    expect(JSON.stringify((await db.query("SELECT after FROM admin.audit_event WHERE entity = 'access_request' AND entity_id = $1", [id(700)])).rows)).not.toMatch(/next year/);
    await asService();
    const [taken] = await take(answer.outbox);
    expect(taken.event).toEqual({ kind: 'access_declined', requestId: id(700), reference: 'AR-0001', note: 'Try again next year' });
    const requester = () => db.query('SELECT * FROM admin.notification_outbox_requester($1, $2, $3)', [taken.id, taken.claim_token, taken.event]).then((r) => r.rows);
    expect(await requester()).toEqual([{ held: true, fresh: true, done: false, email: 'robin@larch.example.test' }]);
    expect(await close(taken, 'retry')).toBe('retry');
    // Erased before the retry: cancelled.
    await owner("UPDATE admin.access_request SET decided_at = now() - interval '91 days' WHERE id = $1", [id(700)]);
    await owner('SELECT admin.erase_expired_access_requests()');
    await owner('UPDATE admin.notification_outbox SET claimed_until = now() WHERE id = $1', [answer.outbox]);
    expect(await take(answer.outbox)).toEqual([]);
    expect((await owner('SELECT outcome FROM admin.notification_outbox WHERE id = $1', [answer.outbox]))[0].outcome).toBe('cancelled');
  });

  test('who may call the new functions', async () => {
    const privileges = async (fn) => one(`SELECT has_function_privilege('anon', '${fn}', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', '${fn}', 'EXECUTE') AS app, has_function_privilege('service_role', '${fn}', 'EXECUTE') AS service`);
    for (const fn of ['admin.acquire_batch_notify(uuid)', 'admin.decline_access_request_notify(uuid, text, text)']) expect(await privileges(fn), fn).toMatchObject({ anon: false, app: true });
    for (const fn of ['admin.notification_outbox_person(uuid, uuid, jsonb, uuid, uuid)', 'admin.notification_outbox_requester(uuid, uuid, jsonb)',
      'admin.acknowledge_notification_outbox(uuid[])', 'admin.resolve_notification_outbox(uuid)', 'admin.sync_clinical_workbook_notify(uuid, jsonb, text, boolean, jsonb)',
      'admin.take_notification_outbox(uuid)']) expect(await privileges(fn), fn).toEqual({ anon: false, app: false, service: true });
    for (const fn of ['admin.queue_clinical_sync_applied(uuid, jsonb, uuid[], jsonb)', 'admin.queue_batch_acquired()', 'admin.notification_log_reference(text, uuid, text)']) {
      expect(await privileges(fn), fn).toEqual({ anon: false, app: false, service: false });
    }
  });
});
