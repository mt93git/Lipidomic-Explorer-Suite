// Lipids path fixes, round 2 (0074_lipids_path_fixes_round2.sql): the second review of 0072 + 0073, the findings one
// session can show (ASTR3, ASTR8, ASTR12 and the overlap of ASTR21 are in lipids_path_two_sessions.sh). Synthetic data
// only. Seed: order 101 (client A, samples 103/104) and 201 (client B, 203/204); the seeded batches are archived first.
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, applyMigrations, seedAll, as, count, id, recordChecked, markPrivacy, acceptResults, liveQc, recordReview, U, C } from './helpers.js';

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
const unknown = (seq, sample) => ({ seq, sample_type: 'Unknown', sample_name: CODE[sample], sample_id: sample, plate: 'P1', vial: `A${seq}` });
async function createBatch(samples) {
  await as(db, U.operator);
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
const batchOf = async (bid) => (await owner('SELECT name, status, imported, archived_at FROM admin.batch WHERE id = $1', [bid]))[0];
const fileOf = async (fid) => (await owner('SELECT batch_id, batch_version_id, status FROM admin.result_file WHERE id = $1', [fid]))[0];
async function putObject(order, c = 'e', { by = U.operator, size = 1200 } = {}) {
  const [o] = await owner('SELECT client_id, code FROM admin."order" WHERE id = $1', [order]);
  const path = `${o.client_id}/${o.code}/${crypto.randomUUID()}/${crypto.randomUUID()}-${sha(c)}.txt`;
  await owner("INSERT INTO storage.objects(bucket_id, name, owner, metadata) VALUES ('admin-files', $1, $2, $3::jsonb)", [path, by, JSON.stringify({ size })]);
  return path;
}

describe('ASTR1: every accept goes through the checked path, recorded by the Admin server', () => {
  test('the six-argument accept_result_file is gone, and a person\'s session cannot record a review or declare its checks', async () => {
    expect((await owner("SELECT to_regprocedure('admin.accept_result_file(uuid, text, text, text, text, jsonb)') AS f"))[0].f).toBe(null);
    const path = await putObject(O.a);
    await as(db, U.operator);
    await expect(db.query("SELECT admin.record_result_review($1, $2, $3, $4, $5, 'run.txt', '3.4.5', 'Global v1', '{\"checks\": []}'::jsonb)",
      [U.operator, O.a, null, path, sha('e')])).rejects.toThrow(/permission denied/);
    expect((await owner("SELECT to_regprocedure('admin.record_result_review(uuid, text, text, text, text, text, jsonb, uuid)') AS f"))[0].f).toBe(null);
    // The server's record is for a lab writer only.
    await expect(recordReview(db, { user: U.aAdmin, order: O.a, path, sha: sha('e') })).rejects.toThrow(/only lab staff/);
  });

  test('an empty object is refused; a stop check still needs the override reason', async () => {
    const empty = await putObject(O.a, 'e', { size: 0 });
    await expect(recordReview(db, { order: O.a, path: empty, sha: sha('e') })).rejects.toThrow(/nonempty SCIEX OS TXT/);
    await expect(acceptResults(db, O.a, { summary: { checks: [{ id: 'sample-registry', status: 'stop' }] } })).rejects.toThrow(/stop check/);
    const { id: fid } = await acceptResults(db, O.a, { summary: { checks: [{ id: 'sample-registry', status: 'stop' }] }, reason: 'Synthetic override' });
    expect((await owner('SELECT status FROM admin.result_file WHERE id = $1', [fid]))[0].status).toBe('accepted');
  });
});

describe('ASTR4: two manual imports in a row', () => {
  test('the second TXT of an imported batch is reviewed against that batch and supersedes the first', async () => {
    const first = await acceptResults(db, O.a, { sha: sha('1') });
    const imported = (await fileOf(first.id)).batch_id;
    expect(await batchOf(imported)).toMatchObject({ imported: true, status: 'processed' });
    const second = await acceptResults(db, O.a, { sha: sha('2') });
    expect(await fileOf(second.id)).toMatchObject({ batch_id: imported, batch_version_id: null, status: 'accepted' });
    expect((await fileOf(first.id)).status).toBe('superseded');
    expect((await owner('SELECT batch_id, batch_version_id, imported FROM admin.result_review WHERE id = $1', [second.review]))[0])
      .toEqual({ batch_id: imported, batch_version_id: null, imported: false });
  });
});

describe('ASTR5: the TXT is attributed to the batch and version shown', () => {
  test('a batch whose latest version no longer holds the order is refused, at record and at accept', async () => {
    const a = await createBatch([S.a1]);
    await exportAndAcquire(a);
    // A second live version of the batch without the order (held by order b only), as a re-plan writes it.
    const [{ v2 }] = await owner('INSERT INTO admin.batch_version(batch_id, version) VALUES ($1, 2) RETURNING id AS v2', [a]);
    const [ali] = await owner('SELECT id FROM admin.aliquot WHERE sample_id = $1 AND archived_at IS NULL', [S.b1]);
    await owner("INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, status) VALUES ($1, 1, 'Unknown', 'v2-b1', $2, $3, 'acquired')", [v2, C.B, ali?.id ?? null]);
    await expect(acceptResults(db, O.a, { batch: a })).rejects.toThrow(/no sample in the latest version of batch/);
    expect(await count(db, 'SELECT 1 FROM admin.result_review WHERE batch_version_id = $1', [v2])).toBe(0);
  });

  test('the batch is always named: an order in a batch is not taken as a manual import', async () => {
    const a = await createBatch([S.a1]);
    await exportAndAcquire(a);
    await expect(acceptResults(db, O.a, { batch: null })).rejects.toThrow(/is in batch .*choose the batch/);
    const { id: fid } = await acceptResults(db, O.a, { batch: a });
    expect((await fileOf(fid)).batch_id).toBe(a);
  });
});

describe('ASTR7: a repeat in another batch does not strand the first batch', () => {
  test('order a in batches A and B: its file of A superseded by B\'s does not keep A open once order b has its file', async () => {
    const A = await createBatch([S.a1, S.b1]);
    const B = await createBatch([S.a2]);
    await exportAndAcquire(A);
    await exportAndAcquire(B);
    await acceptResults(db, O.a, { batch: A, sha: sha('1') });
    await acceptResults(db, O.a, { batch: B, sha: sha('2') }); // the repeat supersedes A's file of order a
    expect((await batchOf(A)).status).toBe('acquired');
    await acceptResults(db, O.b, { batch: A, sha: sha('3') });
    expect((await batchOf(A)).status).toBe('processed');
    expect((await batchOf(B)).status).toBe('processed');
  });
});

describe('ASTR10: the cleanup of reviews\' bytes is never blocked', () => {
  test('a lab writer removes the object of an expired review of an archived order; an accepted one stays', async () => {
    const path = await putObject(O.a);
    const rid = await recordReview(db, { order: O.a, path, sha: sha('e') });
    await owner("UPDATE admin.result_review SET created_at = now() - interval '61 minutes' WHERE id = $1", [rid]);
    await owner("UPDATE admin.\"order\" SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [O.a]);
    await as(db, U.operator);
    expect((await db.query('SELECT * FROM admin.expire_result_reviews() AS p')).rows.map((r) => r.p)).toEqual([path]);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [path])).rows).toEqual([{ name: path }]);
    const kept = await acceptResults(db, O.b);
    await as(db, U.operator);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [kept.path])).rows).toEqual([]);
  });

  test('more than 200 objects that cannot be removed do not hide the next one', async () => {
    await owner(`INSERT INTO admin.result_review(created_by, order_id, storage_path, sha256, summary, status, decided_at, created_at)
      SELECT $1, $2, 'stuck/' || n || '.txt', $3, '{"checks": []}', 'discarded', now(), now() - make_interval(mins => 300 - n)
        FROM generate_series(1, 201) n`, [U.operator, O.a, sha('e')]);
    await owner("INSERT INTO storage.objects(bucket_id, name) SELECT 'admin-files', 'stuck/' || n || '.txt' FROM generate_series(1, 201) n");
    await as(db, U.operator);
    const first = (await db.query('SELECT * FROM admin.expire_result_reviews() AS p')).rows.map((r) => r.p);
    expect(first).toHaveLength(200);
    expect(first).not.toContain('stuck/201.txt');
    const second = (await db.query('SELECT * FROM admin.expire_result_reviews() AS p')).rows.map((r) => r.p);
    expect(second[0]).toBe('stuck/201.txt');
  });

  test('applied over 0073: a review marked released while its object is still there is handed back again', async () => {
    await db.close();
    db = await freshDb({ before: '0074' });
    await seedAll(db);
    await as(db, null);
    await db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', 'left/behind.txt')");
    await db.query(`INSERT INTO admin.result_review(created_by, order_id, storage_path, sha256, summary, status, decided_at, bytes_released_at, imported)
      VALUES ($1, $2, 'left/behind.txt', $3, '{"checks": []}', 'expired', now(), now(), true)`, [U.operator, O.a, sha('e')]);
    await applyMigrations(db, '0074');
    await as(db, U.operator);
    expect((await db.query('SELECT * FROM admin.expire_result_reviews() AS p')).rows.map((r) => r.p)).toContain('left/behind.txt');
  });
});

describe('ASTR15: the orders acquiring moved are read in its transaction', () => {
  test('acquire_batch returns the codes of the orders it moved; an order whose only sample was re-queued is not among them', async () => {
    const bid = await createBatch([S.a1, S.b1]);
    await exportBatch(bid);
    await as(db, U.operator);
    await db.query('SELECT admin.record_injection_status($1, $2::jsonb)', [bid, JSON.stringify([{ sample_name: CODE[S.b1], status: 'failed' }])]);
    await db.query('SELECT admin.requeue_injection($1, $2)', [bid, CODE[S.b1]]);
    const codes = (await db.query('SELECT admin.acquire_batch($1) AS c', [bid])).rows[0].c;
    const [a] = await owner('SELECT code FROM admin."order" WHERE id = $1', [O.a]);
    expect(codes).toEqual([a.code]);
    expect((await batchOf(bid)).status).toBe('acquired');
  });
});

describe('ASTR16: a historical accepted file without accepted_at keeps its batch', () => {
  test('archive_batch and archiving its version are refused', async () => {
    const bid = await createBatch([S.a1]);
    await exportAndAcquire(bid);
    await owner("INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status) VALUES ($1, $2, $3, 'legacy/old.txt', 'accepted')", [bid, O.a, sha('1')]);
    await as(db, U.operator);
    await expect(db.query("SELECT admin.archive_batch($1, 'Column failed')", [bid])).rejects.toThrow(/results were accepted/);
    await expect(db.query("UPDATE admin.batch_version SET archived_at = now(), archived_reason = 'x' WHERE batch_id = $1", [bid])).rejects.toThrow(/results were accepted/);
    expect((await batchOf(bid)).archived_at).toBe(null);
  });
});

describe('ASTR17: 0073\'s reconciliation never keeps the file of a withdrawn or archived dataset over a later one', () => {
  test('applied over older data: the later re-run without a dataset stays accepted', async () => {
    await db.close();
    db = await freshDb({ before: '0073' });
    await seedAll(db);
    await as(db, null);
    const ins = "INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at) VALUES ($1, $2, $3, $4, 'accepted', $5) RETURNING id";
    const older = (await db.query(ins, [id(400), O.a, sha('1'), 'r/1.txt', '2026-11-01T10:00:00Z'])).rows[0].id;
    const newer = (await db.query(ins, [id(400), O.a, sha('2'), 'r/2.txt', '2026-11-02T10:00:00Z'])).rows[0].id;
    const [{ ds }] = (await db.query(`INSERT INTO admin.dataset(client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, 5, 'datasets/v5.xlsx', $4, $5, 100, $6, 50) RETURNING id AS ds`, [C.A, O.a, older, sha('4'), sha('5'), sha('6')])).rows;
    await db.query("UPDATE admin.dataset SET archived_at = now(), archived_reason = 'discarded build' WHERE id = $1", [ds]);
    await applyMigrations(db, '0073');
    await as(db, null);
    expect(Object.fromEntries((await db.query('SELECT id, status FROM admin.result_file WHERE order_id = $1', [O.a])).rows.map((r) => [r.id, r.status])))
      .toEqual({ [older]: 'superseded', [newer]: 'accepted' });
  });
});

describe('ASTR18: the migrations apply on the data a deployed database can hold', () => {
  test('no database before this branch\'s 0072 has review rows; 0072-0074 apply over orders, batches and historical files', async () => {
    await db.close();
    db = await freshDb({ before: '0072' });
    await as(db, null);
    expect((await db.query("SELECT to_regclass('admin.result_review') AS t")).rows[0].t).toBe(null);
    // Staging-like history (production has no orders): duplicate accepted files, one without accepted_at, an acquired
    // batch whose orders all have files, an archived dataset of the older file.
    await db.query("INSERT INTO auth.users(id, email) VALUES ($1, 'operator@example.test')", [U.operator]);
    await db.query("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic Lab Alpha', 'pi_lab')", [C.A]);
    await db.query("INSERT INTO admin.\"order\"(id, client_id, title, stage) VALUES ($1, $2, 'Synthetic one', 'processed'), ($3, $2, 'Synthetic two', 'acquired')", [id(901), C.A, id(902)]);
    await db.query("INSERT INTO admin.batch(id, name, status) VALUES ($1, 'B2026-901', 'acquired')", [id(910)]);
    await db.query('INSERT INTO admin.batch_version(id, batch_id, version) VALUES ($1, $2, 1)', [id(911), id(910)]);
    const ins = "INSERT INTO admin.result_file(batch_id, order_id, sha256, storage_path, status, accepted_at) VALUES ($1, $2, $3, $4, 'accepted', $5) RETURNING id";
    await db.query(ins, [id(910), id(901), sha('1'), 'r/1.txt', '2026-11-01T10:00:00Z']);
    await db.query(ins, [id(910), id(901), sha('2'), 'r/2.txt', null]);
    await db.query(ins, [id(910), id(902), sha('3'), 'r/3.txt', '2026-11-03T10:00:00Z']);
    await applyMigrations(db, '0072');
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.result_file WHERE status = 'accepted' AND order_id = $1", [id(901)])).toBe(1);
    expect((await db.query('SELECT status FROM admin.batch WHERE id = $1', [id(910)])).rows[0].status).toBe('processed');
    await applyMigrations(db, '0074'); // and replayable
  });
});

describe('ASTR20: signing and release need the attestation of the dataset\'s own results file', () => {
  test('a version built from one file and attested for another is refused; attested for its own, it is signed', async () => {
    const first = await acceptResults(db, O.a, { sha: sha('1') });
    await acceptResults(db, O.a, { sha: sha('2') }); // the live accepted file now
    await as(db, null);
    const [{ ds }] = (await db.query(`INSERT INTO admin.dataset(client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, 2, 'datasets/v2.xlsx', $4, $5, 100, $6, 50) RETURNING id AS ds`, [C.A, O.a, first.id, sha('c'), sha('d'), sha('e')])).rows;
    await markPrivacy(db, { dataset: ds, current: false });
    await recordChecked(db, { user: U.operator, order: O.a, version: 2, sha256: sha('c'), analysis: sha('d'), companion: sha('e') }); // names the live file
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds])).rejects.toThrow(/its own results file/);
    await as(db, null);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, ds, U.owner, U.admin]);
    await as(db, U.admin);
    await expect(db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [ds])).rejects.toThrow(/its own results file/);
    // Attested for the file it was built from (as a build records it, since 0080 with the order's live exclusions): signed.
    await as(db, null);
    await db.query('UPDATE admin.signature SET archived_at = now(), archived_reason = $2 WHERE dataset_id = $1', [ds, 'synthetic']);
    await db.query('INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions) VALUES ($1, $2, 2, $3, $4, $5, $6, 1, $7, $8::jsonb)',
      [C.A, O.a, sha('c'), sha('d'), sha('e'), U.operator, first.id, JSON.stringify(await liveQc(db, O.a))]);
    await as(db, U.owner);
    await db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds]);
  });
});

describe('ASTR21: the purge removes at most 100 ended counters per call', () => {
  test('150 ended counters: one call leaves 50', async () => {
    await owner(`INSERT INTO admin.public_rate_limit(scope, key_hash, window_start, hits)
      SELECT 'access_request:email', md5(n::text) || md5(n::text), now() - interval '2 days', 1 FROM generate_series(1, 150) n`);
    await db.exec('SET ROLE service_role');
    await db.query("SELECT admin.take_public_rate_limit('access_request', '192.0.2.9', 'fresh@example.test')");
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.public_rate_limit WHERE window_start < now() - interval '1 day'")).toBe(50);
  });
});
