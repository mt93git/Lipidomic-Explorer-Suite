// Lipids path fixes, round 1 (0073_lipids_path_fixes_round1.sql): the adversarial review of 0072, findings ASTR1-ASTR12
// that one session can show (ASTR3 and the concurrent half of ASTR11 are in lipids_path_two_sessions.sh). Synthetic data
// only. Seed: order 101 (client A, samples 103/104) and 201 (client B, 203/204); the seeded batches are archived first.
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, applyMigrations, seedAll, as, count, id, recordChecked, U, C, acceptResults, recordReview } from './helpers.js';

let db;
let CODE;
let ORDER_CODE;
beforeEach(async () => {
  db = await freshDb();
  CODE = Object.fromEntries((await db.query('SELECT id, sample_code FROM admin.sample')).rows.map((r) => [r.id, r.sample_code]));
  ORDER_CODE = Object.fromEntries((await db.query('SELECT id, code FROM admin."order"')).rows.map((r) => [r.id, r.code]));
  await as(db, null);
  await db.query("UPDATE admin.\"order\" SET stage = 'registered'");
  await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
});
afterEach(async () => { await db?.close(); });

const O = { a: id(101), b: id(201) };
const CLIENT = { [id(101)]: C.A, [id(201)]: C.B };
const S = { a1: id(103), a2: id(104), b1: id(203), b2: id(204) };
const sha = (c) => c.repeat(64);
const owner = async (sql, p = []) => { await as(db, null); return (await db.query(sql, p)).rows; };
const stage = async (oid) => (await owner('SELECT stage FROM admin."order" WHERE id = $1', [oid]))[0].stage;
const unknown = (seq, sample) => ({ seq, sample_type: 'Unknown', sample_name: CODE[sample], sample_id: sample, plate: 'P1', vial: `A${seq}` });
async function createBatch(samples, u = U.operator) {
  await as(db, u);
  const inj = [{ seq: 1, sample_type: 'Blank', sample_name: 'Blank_001', sample_id: null, plate: 'P1', vial: 'B1' }, ...samples.map((s, n) => unknown(n + 2, s))];
  return (await db.query("SELECT admin.create_batch(NULL, $1, '{}'::jsonb, $2::jsonb) AS id", [id(501), JSON.stringify(inj)])).rows[0].id;
}
async function exportBatch(bid) {
  const rows = await owner(`SELECT i.seq, i.sample_type, i.sample_name, i.client_id, i.aliquot_id, coalesce(i.plate, '') AS plate, coalesce(i.vial, '') AS vial
    FROM admin.injection i JOIN admin.batch_version v ON v.id = i.batch_version_id WHERE v.batch_id = $1 AND i.archived_at IS NULL ORDER BY i.seq`, [bid]);
  await as(db, U.operator);
  await db.query('SELECT admin.mark_batch_exported($1, $2, $3::jsonb)', [bid, sha('c'), JSON.stringify(rows)]);
}
async function exportAndAcquire(bid) {
  await exportBatch(bid);
  await as(db, U.operator);
  await db.query('SELECT admin.mark_batch_acquired($1)', [bid]);
}
const fail = async (bid, sample) => {
  await as(db, U.operator);
  await db.query('SELECT admin.record_injection_status($1, $2::jsonb)', [bid, JSON.stringify([{ sample_name: CODE[sample], status: 'failed' }])]);
};
const requeue = async (bid, sample) => { await as(db, U.operator); await db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[sample]]); };
// 0074 (ASTR1): every accept goes through the checked path (helpers.js acceptResults).
const accept = async (oid, u = U.operator, c = 'a') => (await acceptResults(db, oid, { user: u, sha: sha(c) })).id;
const batchOf = async (bid) => (await owner('SELECT name, status, archived_at FROM admin.batch WHERE id = $1', [bid]))[0];

// The file under review: its bytes are an object of admin-files at a reserved path of its order, written by the author.
const uuid = () => crypto.randomUUID();
const reservedPath = (order, c = 'e') => `${CLIENT[order]}/${ORDER_CODE[order]}/${uuid()}/${uuid()}-${sha(c)}.txt`;
async function putObject(path, { by = U.operator, size = 1200 } = {}) {
  await owner("INSERT INTO storage.objects(bucket_id, name, owner, metadata) VALUES ('admin-files', $1, $2, $3::jsonb)", [path, by, JSON.stringify({ size })]);
}
const OK_SUMMARY = { analytes: ['PC 34:1'], checks: [{ id: 'header-rows', status: 'ok' }] };
const STOP_SUMMARY = { analytes: ['PC 34:1'], checks: [{ id: 'sample-registry', status: 'stop' }] };
async function review(order, { u = U.operator, c = 'e', path, store = true, batch, summary = OK_SUMMARY } = {}) {
  const p = path ?? reservedPath(order, c);
  if (store && !path) await putObject(p, { by: u });
  const rid = await recordReview(db, { user: u, order, batch, path: p, sha: sha(c), summary }); // 0074: the server's record
  return { rid, path: p };
}
const acceptReview = async (rid, u = U.operator, reason = '') => {
  await as(db, u);
  return (await db.query('SELECT admin.accept_result_review($1, $2) AS id', [rid, reason])).rows[0].id;
};

describe('ASTR1: the TXT under review keeps its bytes until it is accepted', () => {
  test('a review is recorded only for an object of its author at a reserved path naming its digest, up to 5 MB', async () => {
    await expect(review(O.a, { store: false })).rejects.toThrow(/no stored file/);
    const someoneElse = reservedPath(O.a);
    await putObject(someoneElse, { by: U.admin });
    await expect(review(O.a, { path: someoneElse })).rejects.toThrow(/uploaded by someone else/);
    const big = reservedPath(O.a);
    await putObject(big, { size: 5_000_001 });
    await expect(review(O.a, { path: big })).rejects.toThrow(/5 MB/);
    const other = reservedPath(O.a, 'f'); // names another digest
    await putObject(other);
    await expect(review(O.a, { path: other })).rejects.toThrow(/reserved path/);
    const { path } = await review(O.a);
    await expect(review(O.a, { path })).rejects.toThrow(/already used/);
  });

  test('the bytes of a pending review cannot be removed by the upload compensation (record committed, answer lost)', async () => {
    const { rid, path } = await review(O.a);
    await as(db, U.operator);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [path])).affectedRows).toBe(0);
    await owner("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [O.a]);
    const fid = await acceptReview(rid);
    expect((await owner('SELECT storage_path FROM admin.result_file WHERE id = $1', [fid]))[0].storage_path).toBe(path);
    expect(await count(db, "SELECT 1 FROM storage.objects WHERE name = $1", [path])).toBe(1);
  });

  test('accepting checks the object again and the stop checks: an open stop needs the override reason', async () => {
    const stopped = await review(O.a, { summary: STOP_SUMMARY });
    await expect(acceptReview(stopped.rid, U.operator, '  ')).rejects.toThrow(/stop check/);
    await owner('DELETE FROM storage.objects WHERE name = $1', [stopped.path]); // gone behind the database's back
    await expect(acceptReview(stopped.rid, U.operator, 'Synthetic override')).rejects.toThrow(/no stored file/);
    const ok = await review(O.a, { summary: STOP_SUMMARY });
    const fid = await acceptReview(ok.rid, U.operator, 'Synthetic override');
    expect((await owner('SELECT summary FROM admin.result_file WHERE id = $1', [fid]))[0].summary.overrideReason).toBe('Synthetic override');
  });
});

describe('ASTR2: result_file is written only through the accept functions', () => {
  test('a lab writer can neither insert nor update a result_file row directly', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    const fid = await accept(O.a);
    await as(db, U.operator);
    await expect(db.query("INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at, accepted_by) VALUES ($1, $2, $3, 'x.txt', 'accepted', now(), $4)",
      [bid, O.a, sha('9'), U.operator])).rejects.toThrow(/permission denied/);
    await expect(db.query("UPDATE admin.result_file SET status = 'superseded' WHERE id = $1", [fid])).rejects.toThrow(/permission denied/);
    expect((await owner('SELECT status FROM admin.result_file WHERE id = $1', [fid]))[0].status).toBe('accepted');
  });

  test('one live accepted file per order, even for the migration owner', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    await accept(O.a);
    await expect(owner("INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at) VALUES ($1, $2, $3, 'y.txt', 'accepted', now())", [bid, O.a, sha('8')]))
      .rejects.toThrow(/result_file_one_accepted_per_order|duplicate key/);
  });
});

describe('ASTR4: a second TXT before QC (the order is already Processed)', () => {
  test('a Processed order takes a new review, which supersedes the first file without moving the stage back', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    const first = await review(O.a);
    const f1 = await acceptReview(first.rid);
    expect(await stage(O.a)).toBe('processed');
    const second = await review(O.a, { c: 'd' });
    const f2 = await acceptReview(second.rid);
    expect(Object.fromEntries((await owner('SELECT id, status FROM admin.result_file WHERE order_id = $1', [O.a])).map((r) => [r.id, r.status])))
      .toEqual({ [f1]: 'superseded', [f2]: 'accepted' });
    expect(await stage(O.a)).toBe('processed');
  });
});

describe('ASTR5: the review keeps the batch that produced the TXT', () => {
  test('the review records its batch and version; once that batch is archived and the sample re-batched, it is refused', async () => {
    const a = await createBatch([S.a1]);
    await exportAndAcquire(a);
    const { rid } = await review(O.a);
    const [row] = await owner('SELECT r.batch_id, r.batch_version_id, r.imported, v.batch_id AS version_batch FROM admin.result_review r JOIN admin.batch_version v ON v.id = r.batch_version_id WHERE r.id = $1', [rid]);
    expect(row).toEqual({ batch_id: a, batch_version_id: expect.any(String), imported: false, version_batch: a });
    await as(db, U.operator);
    await db.query("SELECT admin.archive_batch($1, 'Column failed')", [a]);
    const b = await createBatch([S.a1]); // planned
    await expect(acceptReview(rid)).rejects.toThrow(/batch .* (was archived|is archived)/);
    expect(await count(db, 'SELECT 1 FROM admin.result_file WHERE order_id = $1', [O.a])).toBe(0);
    expect((await batchOf(b)).status).toBe('planned');
  });

  test('an order in two batches: the review names its batch, and the accepted file is of that batch', async () => {
    const a = await createBatch([S.a1, S.a2]);
    await exportAndAcquire(a);
    await fail(a, S.a1);
    await requeue(a, S.a1);
    const b = await createBatch([S.a1]);
    await exportAndAcquire(b);
    await expect(review(O.a)).rejects.toThrow(/choose the batch/);
    await expect(review(O.a, { batch: id(999) })).rejects.toThrow(/not found or is archived|not in batch .* any more/);
    const { rid } = await review(O.a, { batch: a });
    const fid = await acceptReview(rid);
    expect((await owner('SELECT batch_id FROM admin.result_file WHERE id = $1', [fid]))[0].batch_id).toBe(a);
  });

  test('a manual import (no batch) is refused at accept once a batch holds the order', async () => {
    const { rid } = await review(O.a);
    expect((await owner('SELECT imported, batch_id FROM admin.result_review WHERE id = $1', [rid]))[0]).toEqual({ imported: true, batch_id: null });
    await createBatch([S.a1]);
    await expect(acceptReview(rid)).rejects.toThrow(/a batch now holds/);
  });

  test('a batch that is not acquired yet takes no review', async () => {
    const a = await createBatch([S.a1]);
    await exportAndAcquire(a); // the order is Acquired
    const b = await createBatch([S.a2]); // its other sample, planned
    await expect(review(O.a, { batch: b })).rejects.toThrow(/mark it acquired/);
    await exportBatch(b);
    await expect(review(O.a, { batch: b })).rejects.toThrow(/mark it acquired/);
    await review(O.a, { batch: a });
  });
});

describe('ASTR6: the checked workbook names the results file it was built from', () => {
  test('a workbook checked for file A is refused for a build of file B, which superseded A meanwhile', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    const fa = await accept(O.a, U.operator, 'a');
    const next = (await owner('SELECT coalesce(max(version), 0) + 1 AS v FROM admin.dataset WHERE order_id = $1', [O.a]))[0].v;
    const files = { sha256: sha('1'), analysis: sha('2'), companion: sha('3') };
    await as(db, U.operator);
    await recordChecked(db, { order: O.a, version: next, ...files, resultFile: fa });
    expect((await owner('SELECT result_file_id FROM admin.checked_workbook WHERE order_id = $1 AND version = $2', [O.a, next]))[0].result_file_id).toBe(fa);
    const fb = await accept(O.a, U.operator, 'b');
    await as(db, U.operator);
    await expect(db.query('SELECT admin.build_dataset($1, $2, $3, $4, $5, $6, 100, $7, 50)', [O.a, fb, next, `${C.A}/${ORDER_CODE[O.a]}/datasets/${files.sha256}/dataset-v1.xlsx`, files.sha256, files.analysis, files.companion]))
      .rejects.toThrow(/not built and checked/);
  });

  test('the attestation of an order names its live accepted file', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    const fa = await accept(O.a, U.operator, 'a');
    await accept(O.a, U.operator, 'b');
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE service_role');
    const sql = 'SELECT admin.record_checked_workbook($1, $2, NULL, 2, $3, $4, $5, \'{}\'::text[], $6)';
    await expect(db.query(sql, [U.operator, O.a, sha('1'), sha('2'), sha('3'), fa])).rejects.toThrow(/live accepted results file/);
    await expect(db.query(sql, [U.operator, O.a, sha('1'), sha('2'), sha('3'), null])).rejects.toThrow(/live accepted results file/);
  });
});

describe('ASTR7: re-queue never strands a batch or a sample', () => {
  test('the last pending order re-queued: the batch closes (processed)', async () => {
    const bid = await createBatch([S.a1, S.b1]);
    await exportAndAcquire(bid);
    await accept(O.a);
    expect((await batchOf(bid)).status).toBe('acquired');
    await fail(bid, S.b1);
    await requeue(bid, S.b1);
    expect((await batchOf(bid)).status).toBe('processed');
  });

  test('acquiring a batch whose orders all have their file closes it', async () => {
    const bid = await createBatch([S.a1]);
    await exportBatch(bid);
    // A file accepted while the sequence was exported (the removed six-argument accept allowed it; 0074 only the
    // checked path, which needs the batch acquired): written as the migration owner.
    await owner("INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at) VALUES ($1, $2, $3, 'results/early.txt', 'accepted', now())", [bid, O.a, sha('a')]);
    await as(db, U.operator);
    await db.query('SELECT admin.mark_batch_acquired($1)', [bid]);
    expect((await batchOf(bid)).status).toBe('processed');
  });

  test('a sample of an order past Acquired is not released (the builder would refuse it)', async () => {
    const a = await createBatch([S.a1, S.a2, S.b1]); // order b keeps the batch acquired
    await exportAndAcquire(a);
    await fail(a, S.a2);
    await accept(O.a);
    expect((await batchOf(a)).status).toBe('acquired');
    expect(await stage(O.a)).toBe('processed');
    await expect(requeue(a, S.a2)).rejects.toThrow(/order .* is at processed/);
    expect((await owner('SELECT requeued_at FROM admin.injection WHERE sample_name = $1', [CODE[S.a2]]))[0].requeued_at).toBe(null);
  });
});

describe('ASTR8: batch holds change only through the audited functions', () => {
  test('a lab writer cannot reactivate an archived batch or version, nor archive a batch directly', async () => {
    const a = await createBatch([S.a1]);
    await as(db, U.operator);
    await db.query("SELECT admin.archive_batch($1, 'Column failed')", [a]);
    await createBatch([S.a1]);
    await as(db, U.operator);
    await expect(db.query('UPDATE admin.batch SET archived_at = NULL, archived_reason = NULL WHERE id = $1', [a])).rejects.toThrow(/reactivated|archive_batch/);
    await owner("UPDATE admin.batch_version SET archived_at = now(), archived_reason = 'synthetic' WHERE batch_id = $1", [id(400)]);
    await as(db, U.operator);
    await expect(db.query("UPDATE admin.batch_version SET archived_at = NULL, archived_reason = NULL WHERE batch_id = $1", [id(400)])).rejects.toThrow(/reactivated/);
    const c = await createBatch([S.b1]);
    await as(db, U.operator);
    await expect(db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'direct' WHERE id = $1", [c])).rejects.toThrow(/archive_batch/);
    expect(await count(db, 'SELECT 1 FROM admin.batch WHERE archived_at IS NULL')).toBe(2);
  });

  test('re-queue columns are written only by requeue_injection; a held sample cannot be put in a second batch directly', async () => {
    const a = await createBatch([S.a1]);
    await exportAndAcquire(a);
    await fail(a, S.a1);
    await as(db, U.operator);
    await expect(db.query('UPDATE admin.injection SET requeued_at = now(), requeued_by = $2 WHERE sample_name = $1', [CODE[S.a1], U.operator])).rejects.toThrow(/requeue_injection/);
    const c = await createBatch([S.b1]);
    const [{ vid }] = await owner('SELECT id AS vid FROM admin.batch_version WHERE batch_id = $1', [c]);
    const [{ ali }] = await owner('SELECT id AS ali FROM admin.aliquot WHERE sample_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [S.a1]);
    await as(db, U.operator);
    await expect(db.query("INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id) VALUES ($1, 9, 'Unknown', $2, $3, $4)", [vid, CODE[S.a1], C.A, ali]))
      .rejects.toThrow(/already in batch/);
  });
});

describe('ASTR9: an order is created at Request', () => {
  test('a lab writer cannot insert an order directly in a later stage', async () => {
    await as(db, U.operator);
    await expect(db.query("INSERT INTO admin.\"order\"(client_id, panel_id, title, stage) VALUES ($1, $2, 'Synthetic', 'released')", [C.A, id(501)])).rejects.toThrow(/created at Request/);
    expect((await db.query("INSERT INTO admin.\"order\"(client_id, panel_id, title) VALUES ($1, $2, 'Synthetic') RETURNING stage", [C.A, id(501)])).rows[0].stage).toBe('request');
  });
});

describe('ASTR10: the cleanup marks bytes released only once the object is gone', () => {
  test('an expired review hands its path back until the object is removed; then it is marked released', async () => {
    const old = await review(O.a);
    await owner("UPDATE admin.result_review SET created_at = now() - interval '61 minutes' WHERE id = $1", [old.rid]);
    await as(db, U.operator);
    const expire = async () => (await db.query('SELECT admin.expire_result_reviews() AS p')).rows.map((r) => r.p);
    expect(await expire()).toEqual([old.path]);
    expect(await expire()).toEqual([old.path]); // the removal failed: handed back again
    expect((await owner('SELECT bytes_released_at FROM admin.result_review WHERE id = $1', [old.rid]))[0].bytes_released_at).toBe(null);
    await as(db, U.operator);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [old.path])).affectedRows).toBe(1);
    expect(await expire()).toEqual([]);
    expect((await owner('SELECT status, bytes_released_at IS NOT NULL AS released FROM admin.result_review WHERE id = $1', [old.rid]))[0]).toEqual({ status: 'expired', released: true });
  });

  test('a person reads only their own reviews', async () => {
    const { rid } = await review(O.a);
    await as(db, U.admin);
    expect(await count(db, 'SELECT 1 FROM admin.result_review WHERE created_by = $1', [U.operator])).toBe(0);
    await as(db, U.operator);
    expect(await count(db, 'SELECT 1 FROM admin.result_review WHERE id = $1', [rid])).toBe(1);
    expect(await count(db, 'SELECT 1 FROM admin.result_review WHERE created_by <> $1', [U.operator])).toBe(0);
  });
});

describe('ASTR11: one pending review per person', () => {
  test('a second pending row of one author is refused by the database itself', async () => {
    const { rid } = await review(O.a);
    const [r] = await owner('SELECT * FROM admin.result_review WHERE id = $1', [rid]);
    await expect(owner(`INSERT INTO admin.result_review(created_by, order_id, storage_path, sha256, summary, imported)
      VALUES ($1, $2, $3, $4, '{}'::jsonb, true)`, [r.created_by, O.b, `${C.B}/${ORDER_CODE[O.b]}/x/y.txt`, r.sha256])).rejects.toThrow(/result_review_one_pending|duplicate key/);
  });
});

describe('ASTR12: denied attempts do not grow the counters; ended windows are purged', () => {
  const take = async (ip, email) => {
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE service_role');
    return (await db.query("SELECT admin.take_public_rate_limit('access_request', $1, $2) AS ok", [ip, email])).rows[0].ok;
  };
  test('an exhausted address adds no row for each new email', async () => {
    for (let n = 0; n < 5; n += 1) expect(await take('198.51.100.9', `p${n}@example.test`)).toBe(true);
    for (let n = 5; n < 15; n += 1) expect(await take('198.51.100.9', `p${n}@example.test`)).toBe(false);
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.public_rate_limit WHERE scope = 'access_request:email'")).toBe(5);
  });
  test('rows whose window ended are removed, a bounded number per call', async () => {
    for (let n = 0; n < 3; n += 1) await take(`203.0.113.${n}`, `q${n}@example.test`);
    await owner("UPDATE admin.public_rate_limit SET window_start = now() - interval '25 hours'");
    await take('192.0.2.1', 'fresh@example.test');
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.public_rate_limit')).toBe(2);
  });
});

describe('0073 on older data: duplicate accepted files reconciled, complete batches closed', () => {
  test('the file the newest dataset was built from stays accepted; an acquired batch with every file is processed', async () => {
    await db.close();
    db = await freshDb({ before: '0073' });
    await seedAll(db);
    await as(db, null);
    await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
    await db.query("UPDATE admin.\"order\" SET stage = 'acquired' WHERE id = $1", [O.a]);
    const [{ bid }] = (await db.query("INSERT INTO admin.batch(name, status) VALUES ('B2026-777', 'acquired') RETURNING id AS bid")).rows;
    const [{ vid }] = (await db.query('INSERT INTO admin.batch_version(batch_id, version) VALUES ($1, 1) RETURNING id AS vid', [bid])).rows;
    await db.query("INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, status) VALUES ($1, 1, 'Unknown', 'x', $2, $3, 'acquired')", [vid, C.A, id(105)]);
    const ins = "INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at) VALUES ($1, $2, $3, $4, 'accepted', $5) RETURNING id";
    const older = (await db.query(ins, [bid, O.a, sha('1'), 'r/1.txt', '2026-11-01T10:00:00Z'])).rows[0].id;
    const newer = (await db.query(ins, [bid, O.a, sha('2'), 'r/2.txt', '2026-11-02T10:00:00Z'])).rows[0].id;
    await db.query(`INSERT INTO admin.dataset(client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, 2, 'datasets/v2.xlsx', $4, $5, 100, $6, 50)`, [C.A, O.a, older, sha('4'), sha('5'), sha('6')]);
    await applyMigrations(db, '0073');
    await as(db, null);
    expect(Object.fromEntries((await db.query('SELECT id, status FROM admin.result_file WHERE order_id = $1', [O.a])).rows.map((r) => [r.id, r.status])))
      .toEqual({ [older]: 'accepted', [newer]: 'superseded' });
    expect((await db.query('SELECT status FROM admin.batch WHERE id = $1', [bid])).rows[0].status).toBe('processed');
  });
});
