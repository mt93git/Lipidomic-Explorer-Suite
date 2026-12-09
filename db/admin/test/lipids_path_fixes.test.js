// Lipids path data fixes (0072_lipids_path_data_fixes.sql; campaign "sample sync risks", risks 18, 19, 27, 28, 33 and
// the batch stage). Synthetic data only. Seed: order 101 (client A, samples 103/104) and 201 (client B, 203/204); the
// seeded batches are archived first so their samples are free to batch.
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, as, count, id, U, C, acceptResults, recordReview } from './helpers.js';

let db;
let CODE;
beforeEach(async () => {
  db = await freshDb();
  CODE = Object.fromEntries((await db.query('SELECT id, sample_code FROM admin.sample')).rows.map((r) => [r.id, r.sample_code]));
  await as(db, null);
  await db.query("UPDATE admin.\"order\" SET stage = 'registered'");
  await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
});
afterEach(async () => { await db?.close(); });

const O = { a: id(101), b: id(201) };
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
async function exportAndAcquire(bid) {
  const rows = await owner(`SELECT i.seq, i.sample_type, i.sample_name, i.client_id, i.aliquot_id, coalesce(i.plate, '') AS plate, coalesce(i.vial, '') AS vial
    FROM admin.injection i JOIN admin.batch_version v ON v.id = i.batch_version_id WHERE v.batch_id = $1 AND i.archived_at IS NULL ORDER BY i.seq`, [bid]);
  await as(db, U.operator);
  await db.query('SELECT admin.mark_batch_exported($1, $2, $3::jsonb)', [bid, sha('c'), JSON.stringify(rows)]);
  await db.query('SELECT admin.mark_batch_acquired($1)', [bid]);
}
// 0074 (ASTR1): every accept goes through the checked path (helpers.js acceptResults).
const accept = async (oid, u = U.operator, c = 'a') => (await acceptResults(db, oid, { user: u, sha: sha(c) })).id;
const batchOf = async (bid) => (await owner('SELECT name, status, archived_at, archived_reason FROM admin.batch WHERE id = $1', [bid]))[0];
const injectionOf = async (bid, sample) => (await owner(`SELECT i.* FROM admin.injection i JOIN admin.batch_version v ON v.id = i.batch_version_id
  WHERE v.batch_id = $1 AND i.sample_name = $2`, [bid, CODE[sample]]))[0];

describe('risk 28: the stage moves only through the stage functions', () => {
  test('a lab writer, a lab owner and a client cannot set the stage directly, forward or back', async () => {
    for (const [u, target] of [[U.operator, 'released'], [U.owner, 'request'], [U.admin, 'acquired']]) {
      await as(db, u);
      await expect(db.query('UPDATE admin."order" SET stage = $2 WHERE id = $1', [O.a, target]), u).rejects.toThrow(/moves only through the lab's steps/);
    }
    await as(db, U.aAdmin);
    expect((await db.query("UPDATE admin.\"order\" SET stage = 'released' WHERE id = $1", [O.a])).affectedRows).toBe(0);
    expect(await stage(O.a)).toBe('registered');
  });

  test('other columns, archiving included, are still written directly; the stage functions still move the stage', async () => {
    await as(db, U.operator);
    expect((await db.query("UPDATE admin.\"order\" SET title = 'Renamed synthetic', stage = stage WHERE id = $1", [O.a])).affectedRows).toBe(1);
    expect((await db.query("UPDATE admin.\"order\" SET archived_at = now(), archived_reason = 'synthetic cancel' WHERE id = $1", [O.b])).affectedRows).toBe(1);
    const bid = await createBatch([S.a1]);
    expect(await stage(O.a)).toBe('in_batch');
    await exportAndAcquire(bid);
    expect(await stage(O.a)).toBe('acquired');
    await accept(O.a);
    expect(await stage(O.a)).toBe('processed');
  });

  test('the flag does not outlive advance_stage: a direct update later in the same transaction is refused', async () => {
    await as(db, U.operator);
    await db.exec('BEGIN');
    try {
      await createBatch([S.a1]);
      expect((await db.query("SELECT coalesce(current_setting('admin.stage_change', true), '') AS f")).rows[0].f).toBe('');
      await expect(db.query("UPDATE admin.\"order\" SET stage = 'registered' WHERE id = $1", [O.a])).rejects.toThrow(/moves only through/);
    } finally { await db.exec('ROLLBACK'); }
  });
});

describe('risk 27: accepting a second file supersedes the first', () => {
  test('one accepted file per order: the earlier one becomes superseded, both kept', async () => {
    const first = await accept(O.a, U.operator, 'a');
    const second = await accept(O.a, U.admin, 'b');
    const rows = await owner('SELECT id, status FROM admin.result_file WHERE order_id = $1 ORDER BY accepted_at, id', [O.a]);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [first]: 'superseded', [second]: 'accepted' });
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'result_file' AND entity_id = $1 AND action = 'UPDATE'", [first])).toBe(1);
  });

  test('refused once QC is checked (the stage never moves back)', async () => {
    await accept(O.a);
    for (const s of ['qc_checked', 'excel_built', 'released']) {
      await owner('UPDATE admin."order" SET stage = $2 WHERE id = $1', [O.a, s]);
      await expect(accept(O.a), s).rejects.toThrow(/can no longer be replaced|choose a registered, acquired or processed order/);
    }
    expect(await count(db, "SELECT 1 FROM admin.result_file WHERE order_id = $1 AND status = 'accepted'", [O.a])).toBe(1);
  });
});

describe('batch stage: processed once every order of the batch has its accepted file', () => {
  test('a two-order batch stays acquired after the first order and is processed after the second', async () => {
    const bid = await createBatch([S.a1, S.b1]);
    await exportAndAcquire(bid);
    await accept(O.a);
    expect((await batchOf(bid)).status).toBe('acquired');
    await accept(O.b);
    expect((await batchOf(bid)).status).toBe('processed');
    // A re-run of one order keeps it processed (the superseded file's order still has an accepted one).
    await owner('UPDATE admin."order" SET stage = $2 WHERE id = $1', [O.a, 'acquired']);
    await accept(O.a, U.operator, 'd');
    expect((await batchOf(bid)).status).toBe('processed');
  });

  test('a re-queued injection does not hold the batch back; the injection status stops at processed', async () => {
    const bid = await createBatch([S.a1, S.b1]);
    await exportAndAcquire(bid);
    await as(db, U.operator);
    await db.query("SELECT admin.record_injection_status($1, $2::jsonb)", [bid, JSON.stringify([{ sample_name: CODE[S.b1], status: 'failed' }])]);
    await db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.b1]]);
    await accept(O.a);
    expect((await batchOf(bid)).status).toBe('processed');
    await as(db, U.operator);
    await expect(db.query("SELECT admin.record_injection_status($1, $2::jsonb)", [bid, JSON.stringify([{ sample_name: CODE[S.a1], status: 'failed' }])]))
      .rejects.toThrow(/until results are accepted/);
  });
});

describe('risk 19: archive a batch, re-queue a failed sample', () => {
  test('archive_batch needs a reason and a lab writer, is audited and frees the samples', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    await expect(createBatch([S.a1])).rejects.toThrow(/already in batch/);
    await as(db, U.operator);
    await expect(db.query("SELECT admin.archive_batch($1, '  ')", [bid])).rejects.toThrow(/needs a reason/);
    for (const u of [U.member, U.aAdmin]) {
      await as(db, u);
      await expect(db.query("SELECT admin.archive_batch($1, 'synthetic')", [bid]), u).rejects.toThrow(/only lab staff/);
    }
    await as(db, U.operator);
    await db.query("SELECT admin.archive_batch($1, ' Column failed ')", [bid]);
    expect(await batchOf(bid)).toMatchObject({ archived_reason: 'Column failed' });
    const [ev] = await owner("SELECT actor, after->>'archived_reason' AS reason FROM admin.audit_event WHERE entity = 'batch' AND entity_id = $1 AND action = 'UPDATE' ORDER BY id DESC LIMIT 1", [bid]);
    expect(ev).toEqual({ actor: U.operator, reason: 'Column failed' });
    await createBatch([S.a1]);
    await as(db, U.operator);
    await expect(db.query("SELECT admin.archive_batch($1, 'again')", [bid])).rejects.toThrow(/not found or archived/);
  });

  test('archive_batch is refused once results were accepted for the batch', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    await accept(O.a);
    await as(db, U.operator);
    await expect(db.query("SELECT admin.archive_batch($1, 'synthetic')", [bid])).rejects.toThrow(/results were accepted/);
    expect((await batchOf(bid)).archived_at).toBe(null);
  });

  test('requeue_injection: only a failed sample injection of an exported batch; it then frees the sample and is final', async () => {
    const bid = await createBatch([S.a1, S.a2]);
    await as(db, U.operator);
    await expect(db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.a1]])).rejects.toThrow(/once the sequence is exported/);
    await exportAndAcquire(bid);
    await as(db, U.operator);
    await expect(db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.a1]])).rejects.toThrow(/only a failed sample injection/);
    await expect(db.query('SELECT admin.requeue_injection($1, $2)', [bid, 'Blank_001'])).rejects.toThrow(/only a failed sample injection/);
    await db.query('SELECT admin.record_injection_status($1, $2::jsonb)', [bid, JSON.stringify([{ sample_name: CODE[S.a1], status: 'failed' }])]);
    await as(db, U.aAdmin);
    await expect(db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.a1]])).rejects.toThrow(/only lab staff/);
    await as(db, U.operator);
    await db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.a1]]);
    expect(await injectionOf(bid, S.a1)).toMatchObject({ status: 'failed', requeued_by: U.operator });
    await as(db, U.operator);
    await expect(db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.a1]])).rejects.toThrow(/already re-queued/);
    await expect(db.query('SELECT admin.record_injection_status($1, $2::jsonb)', [bid, JSON.stringify([{ sample_name: CODE[S.a1], status: 'acquired' }])]))
      .rejects.toThrow(/re-queued and is final/);
    // The re-queued sample goes into a new batch; its neighbour is still held.
    await createBatch([S.a1]);
    await expect(createBatch([S.a2])).rejects.toThrow(/already in batch/);
  });
});

describe('risk 18: the file under review lives in the database', () => {
  // 0073 (ASTR1): a reserved path naming the digest, with the author's object stored there; the summary carries its checks.
  const folder = {};
  const pathFor = (k = 'r1') => `${C.A}/ORD001/${folder[k] ??= crypto.randomUUID()}/${folder[k]}-${sha('e')}.txt`;
  const review = async (u = U.operator, k = 'r1', order = O.a) => {
    await owner("INSERT INTO storage.objects(bucket_id, name, owner, metadata) VALUES ('admin-files', $1, $2, '{\"size\": 1200}')", [pathFor(k), u]);
    return recordReview(db, { user: u, order, path: pathFor(k), sha: sha('e'), summary: { analytes: ['PC 34:1'], checks: [] } });
  };
  const acceptReview = async (rid, u = U.operator, reason = '') => {
    await as(db, u);
    return (await db.query('SELECT admin.accept_result_review($1, $2) AS id', [rid, reason])).rows[0].id;
  };
  beforeEach(async () => { await owner('UPDATE admin."order" SET stage = \'acquired\' WHERE id = $1', [O.a]); });

  test('a review survives (it is a row) and is accepted once, by its author, with the override reason', async () => {
    const rid = await review();
    await as(db, U.aAdmin);
    expect(await count(db, 'SELECT 1 FROM admin.result_review')).toBe(0);
    await expect(acceptReview(rid, U.admin)).rejects.toThrow(/expired or was replaced/);
    const fid = await acceptReview(rid, U.operator, ' Synthetic override ');
    const [f] = await owner('SELECT status, storage_path, sha256, summary FROM admin.result_file WHERE id = $1', [fid]);
    expect(f).toMatchObject({ status: 'accepted', storage_path: pathFor(), sha256: sha('e') });
    expect(f.summary).toEqual({ analytes: ['PC 34:1'], checks: [], samplePairs: [], overrideReason: 'Synthetic override' }); // 0081: the review's pairs
    expect((await owner('SELECT status, result_file_id FROM admin.result_review WHERE id = $1', [rid]))[0]).toEqual({ status: 'accepted', result_file_id: fid });
    await expect(acceptReview(rid)).rejects.toThrow(/expired or was replaced/);
  });

  test('a new upload discards the author\'s earlier review; the path must be under the order; stage registered, acquired or processed (0073)', async () => {
    const first = await review(U.operator, 'r1');
    const other = await review(U.admin, 'r9');
    await review(U.operator, 'r2');
    expect((await owner('SELECT status FROM admin.result_review WHERE id = $1', [first]))[0].status).toBe('discarded');
    expect((await owner('SELECT status FROM admin.result_review WHERE id = $1', [other]))[0].status).toBe('pending');
    await expect(acceptReview(first)).rejects.toThrow(/expired or was replaced/);
    await expect(recordReview(db, { order: O.a, path: `${C.B}/ORD001/x.txt`, sha: sha('e') })).rejects.toThrow(/stored under its order/);
    await owner('UPDATE admin."order" SET stage = \'qc_checked\' WHERE id = $1', [O.a]);
    await expect(review(U.operator, 'r3')).rejects.toThrow(/choose a registered, acquired or processed order/);
  });

  test('60 minutes: an older review cannot be accepted, expires, and its bytes are handed back once', async () => {
    const old = await review(U.operator, 'r1');
    const kept = await review(U.admin, 'r2');
    await owner("UPDATE admin.result_review SET created_at = now() - interval '61 minutes' WHERE id = $1", [old]);
    await expect(acceptReview(old)).rejects.toThrow(/expired or was replaced/);
    await as(db, U.operator);
    const paths = (await db.query('SELECT admin.expire_result_reviews() AS p')).rows.map((r) => r.p);
    expect(paths).toEqual([pathFor('r1')]);
    // 0073 (ASTR10): handed back until the object is gone, then marked released.
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [pathFor('r1')])).affectedRows).toBe(1);
    expect((await db.query('SELECT admin.expire_result_reviews() AS p')).rows).toEqual([]);
    expect((await owner('SELECT status FROM admin.result_review WHERE id = $1', [old]))[0].status).toBe('expired');
    expect((await owner('SELECT status FROM admin.result_review WHERE id = $1', [kept]))[0].status).toBe('pending');
  });
});

describe('risk 33: public rate limits in the database', () => {
  const take = async (action, ip, email) => {
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE service_role');
    return (await db.query('SELECT admin.take_public_rate_limit($1, $2, $3) AS ok', [action, ip, email])).rows[0].ok;
  };

  test('5 an hour per IP and 3 a day per email, counted across sessions ("restarts"), per form', async () => {
    const results = [];
    for (let n = 0; n < 6; n += 1) results.push(await take('access_request', '198.51.100.7', `p${n}@example.test`));
    expect(results).toEqual([true, true, true, true, true, false]);
    // A new connection of a restarted app sees the same counts (they are rows, not process memory).
    await as(db, null);
    expect(await take('access_request', '198.51.100.7', 'late@example.test')).toBe(false);
    expect(await take('password_reset', '198.51.100.7', 'p0@example.test')).toBe(true);
    const byEmail = [];
    for (let n = 0; n < 4; n += 1) byEmail.push(await take('access_request', `203.0.113.${n}`, ' Same@Example.test '));
    expect(byEmail).toEqual([true, true, true, false]);
    // A window that ended starts a new one.
    await owner("UPDATE admin.public_rate_limit SET window_start = now() - interval '61 minutes' WHERE scope = 'access_request:ip'");
    expect(await take('access_request', '198.51.100.7', 'fresh@example.test')).toBe(true);
    // Only hashes are stored.
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.public_rate_limit WHERE key_hash LIKE '%198.51%' OR key_hash LIKE '%example%'")).toBe(0);
  });

  test('only service_role may take a limit; nobody reads the table', async () => {
    await as(db, null);
    const [p] = (await db.query(`SELECT has_function_privilege('anon', 'admin.take_public_rate_limit(text, text, text)', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'admin.take_public_rate_limit(text, text, text)', 'EXECUTE') AS auth,
      has_function_privilege('service_role', 'admin.take_public_rate_limit(text, text, text)', 'EXECUTE') AS service,
      has_table_privilege('service_role', 'admin.public_rate_limit', 'SELECT') AS read`)).rows;
    expect(p).toEqual({ anon: false, auth: false, service: true, read: false });
    await expect(take('other', '1', 'a@example.test')).rejects.toThrow(/unknown rate limit/);
  });
});
