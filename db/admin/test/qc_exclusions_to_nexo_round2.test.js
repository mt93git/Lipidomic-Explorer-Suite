// W4c fixes, round 2 (0081_qc_exclusions_to_nexo_round2.sql), round-2 review findings:
// - ASTR4: the attestation lists exactly the workbook's samples and the decisions written for them; build_dataset
//   compares them with the live exclusions of those samples under the order lock.
// - ASTR2/ASTR13/ASTR18: a version without the round-2 attestation (catalogue contract 1) is never signed, released,
//   shown to or downloaded by the client, or opened by the client in Nexo; nothing is inferred.
// - ASTR5: a review pairs each injection with a live sample of the order, and with a planned batch, an injection of
//   that sample in the version chosen; a results file accepted without the pairs is neither built nor signed.
// - ASTR3: any signer name holding "@" after normalisation reads "Lab staff".
// - ASTR14: the database's catalogue is the versioned contract qc-public-reasons.v1.json.
// - ASTR15/ASTR16/ASTR17: the staging oracle's attestation, the lab-only rollback, a pending build's files.
// Synthetic data only.
import { readFileSync } from 'node:fs';
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, as, id, U, C, recordChecked, recordReview, acceptResults, markPrivacy, setNexoAccess } from './helpers.js';

let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); });

const code = async (p) => p.then(() => 'ok', (e) => e.code);
const sha = (c) => c.repeat(64);
const add3 = (sample, note, reason) => db.query('SELECT admin.add_exclusion($1, $2, $3) AS id', [sample, note, reason]).then((r) => r.rows[0].id);
const MANIFEST = [sha('b'), sha('9'), 1234, sha('7'), 99];
const migration = readFileSync(new URL('../migrations/0081_qc_exclusions_to_nexo_round2.sql', import.meta.url), 'utf8');

async function processedOrder() {
  await as(db, U.operator);
  const order = (await db.query("INSERT INTO admin.\"order\"(client_id, title) VALUES ($1, 'QC synthetic') RETURNING id, code", [C.A])).rows[0];
  const samples = (await db.query("INSERT INTO admin.sample(client_id, order_id, full_name) VALUES ($1, $2, 'Ctrl_1'), ($1, $2, 'Trt_1') RETURNING id", [C.A, order.id])).rows.map((r) => r.id);
  const { id: rf } = await acceptResults(db, order.id, { summary: { analytes: 42, checks: [] } });
  await as(db, U.operator);
  return { order, rf, samples };
}
const buildCall = (order, rf) => db.query('SELECT admin.build_dataset($1, $2, 1, $3, $4, $5, $6, $7, $8) AS id',
  [order.id, rf, `${C.A}/${order.code}/datasets/${sha('b')}/dataset-v1.xlsx`, ...MANIFEST]).then((r) => r.rows[0].id);
const attest = (order, qc, samples) => recordChecked(db, { user: U.operator, order: order.id, version: 1, sha256: MANIFEST[0], analysis: MANIFEST[1], companion: MANIFEST[3], qc, samples });
async function asService(fn) {
  await as(db, null);
  await db.exec('SET ROLE service_role');
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}
const record12 = (order, rf, qc, samples, contract = 1) => db.query('SELECT admin.record_checked_workbook($1, $2, NULL, 1, $3, $4, $5, \'{}\'::text[], $6, $7::jsonb, $8::jsonb, $9::int)',
  [U.operator, order.id, MANIFEST[0], MANIFEST[1], MANIFEST[3], rf, qc === null ? null : JSON.stringify(qc), samples === null ? null : JSON.stringify(samples), contract]);

describe('0081 ASTR14: the catalogue is the versioned contract', () => {
  test('is_qc_public_reason accepts exactly the contract\'s codes, never their labels', async () => {
    const contract = JSON.parse(readFileSync(new URL('../../../packages/admin-ingest/qc-public-reasons.v1.json', import.meta.url), 'utf8'));
    expect(contract.version).toBe(1);
    await as(db, null);
    for (const { code: c, label } of contract.reasons) {
      expect((await db.query('SELECT admin.is_qc_public_reason($1) AS ok', [c])).rows[0].ok, c).toBe(true);
      expect((await db.query('SELECT admin.is_qc_public_reason($1) AS ok', [label])).rows[0].ok, label).toBe(false);
    }
    const listed = (await db.query("SELECT pg_get_functiondef('admin.is_qc_public_reason(text)'::regprocedure) AS d")).rows[0].d.match(/IN \(([^)]*)\)/)[1];
    expect(listed.split(',').map((x) => x.trim().replace(/'/g, ''))).toEqual(contract.reasons.map((r) => r.code));
  });
});

describe('0081 ASTR4: the attestation is exactly the workbook\'s samples and decisions', () => {
  test('record_checked_workbook refuses an order\'s attestation without samples, without the contract, with an exclusion of a sample it does not hold, or a sample of another order', async () => {
    const { order, rf, samples } = await processedOrder();
    const other = (await processedOrder()).samples[0];
    await asService(async () => {
      expect(await code(record12(order, rf, [], null))).toBe('22023');
      expect(await code(record12(order, rf, [], samples, null))).toBe('22023');
      expect(await code(record12(order, rf, null, samples))).toBe('22023');
      expect(await code(record12(order, rf, [{ sample_id: samples[1], reason: 'other' }], [samples[0]]))).toBe('22023');
      expect(await code(record12(order, rf, [], [samples[0], other]))).toBe('22023');
      expect(await code(record12(order, rf, [], [samples[0], samples[0]]))).toBe('22023');
      expect(await code(record12(order, rf, [{ sample_id: samples[1], reason: 'other' }], samples))).toBe('ok');
    });
    // The old callers (nine or ten arguments) are refused for an order: their workbook predates the contract.
    await asService(async () => {
      expect(await code(db.query('SELECT admin.record_checked_workbook($1, $2, NULL, 1, $3, $4, $5, \'{}\'::text[], $6)', [U.operator, order.id, MANIFEST[0], MANIFEST[1], MANIFEST[3], rf]))).toBe('22023');
      expect(await code(db.query('SELECT admin.record_checked_workbook($1, $2, NULL, 1, $3, $4, $5, \'{}\'::text[], $6, $7::jsonb)', [U.operator, order.id, MANIFEST[0], MANIFEST[1], MANIFEST[3], rf, '[]']))).toBe('22023');
    });
    const f = (await db.query(`SELECT prosecdef, proconfig, has_function_privilege('authenticated', oid, 'EXECUTE') AS app, has_function_privilege('service_role', oid, 'EXECUTE') AS service
      FROM pg_proc WHERE oid = 'admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb, jsonb, int)'::regprocedure`)).rows[0];
    expect({ definer: f.prosecdef, app: f.app, service: f.service }).toEqual({ definer: true, app: false, service: true });
    expect(f.proconfig.join(',')).toMatch(/search_path=pg_catalog, ?admin, ?pg_temp/);
    expect((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'record_checked_workbook' AND pronamespace = 'admin'::regnamespace")).rows[0].n).toBe(1);
  });

  test('a workbook holding only A, with B excluded: attesting B is refused, attesting nothing for A builds; holding both without B\'s decision is PT409', async () => {
    const { order, rf, samples: [a, b] } = await processedOrder();
    await add3(b, 'synthetic note', 'haemolysed');
    await attest(order, [{ sample_id: b, reason: 'haemolysed' }], [a]); // B is not in the workbook: not recorded
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('55000');
    await attest(order, [], [a, b]); // both held, B's decision missing
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('PT409');
    await attest(order, [], [a]); // only A held: B's exclusion has no row to mark
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('ok');
  });

  test('a sample of the workbook archived after the attestation: refused (55000), never built', async () => {
    const { order, rf, samples: [a, b] } = await processedOrder();
    await attest(order, [], [a, b]);
    await as(db, null);
    await db.query("UPDATE admin.sample SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [b]);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('55000');
  });
});

// A version 2 of order id(101), written as the migration owner, attested as round 2 or not, released with two signatures.
async function version2({ round2 = true, pairs = true, release = false } = {}) {
  await as(db, null);
  await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
  const rf = (await acceptResults(db, id(101), { summary: pairs ? { checks: [] } : { checks: [], samplePairs: [] } })).id;
  await as(db, null);
  if (!pairs) {
    // A file accepted before the pairs were kept: written as the migration owner (record_result_review asks for them).
    await db.query("ALTER TABLE admin.result_file DISABLE TRIGGER USER");
    await db.query("UPDATE admin.result_file SET summary = summary - 'samplePairs' WHERE id = $1", [rf]);
    await db.query("ALTER TABLE admin.result_file ENABLE TRIGGER USER");
  }
  const ds = id(8001);
  await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)",
    [ds, C.A, id(101), rf, sha('c'), sha('d'), sha('e')]);
  await markPrivacy(db, { dataset: ds, pseudonymised: true, current: false });
  const held = (await db.query("SELECT coalesce(jsonb_agg(id::text), '[]'::jsonb) AS s FROM admin.sample WHERE order_id = $1 AND archived_at IS NULL", [id(101)])).rows[0].s;
  const qc = (await db.query(`SELECT coalesce(jsonb_agg(jsonb_build_object('sample_id', e.sample_id::text, 'reason', coalesce(e.public_reason, 'other'))), '[]'::jsonb) AS q
    FROM admin.exclusion e JOIN admin.sample s ON s.id = e.sample_id WHERE s.order_id = $1 AND e.archived_at IS NULL`, [id(101)])).rows[0].q;
  await db.query(`INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions, qc_samples, qc_contract)
    VALUES ($1, $2, 2, $3, $4, $5, $6, 1, $7, $8::jsonb, $9::jsonb, $10)`, [C.A, id(101), sha('c'), sha('d'), sha('e'), U.operator, rf, round2 ? qc : null, round2 ? held : null, round2 ? 1 : null]);
  if (release) {
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, ds, U.owner, U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  }
  return ds;
}

describe('0081 ASTR2/ASTR5: sign and release', () => {
  test('a round-2 version signs; one built from a file accepted without its pairs is refused, naming why', async () => {
    const ds = await version2();
    await as(db, U.owner);
    expect(await code(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds]))).toBe('ok');
  });
  test('a results file accepted without the pairs: sign and release refuse it', async () => {
    const ds = await version2({ pairs: false });
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds])).rejects.toThrow(/accepted before each injection was paired with its sample at review.*Accept the results file again/);
    await as(db, null);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, ds, U.owner, U.admin]);
    await as(db, U.admin);
    await expect(db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [ds])).rejects.toThrow(/accepted before each injection was paired/);
  });
});

describe('0081 ASTR5: each injection\'s sample at review', () => {
  async function plannedReview(pairs) {
    await as(db, null);
    await db.query("UPDATE admin.batch SET status = 'acquired' WHERE id = $1", [id(400)]);
    await db.query("UPDATE admin.\"order\" SET stage = 'registered' WHERE id = $1 AND stage IN ('request', 'received')", [id(101)]);
    const sampleCode = (await db.query('SELECT s.sample_code FROM admin.sample s JOIN admin.aliquot a ON a.sample_id = s.id WHERE a.id = $1', [id(105)])).rows[0].sample_code;
    const o = (await db.query('SELECT client_id, code FROM admin."order" WHERE id = $1', [id(101)])).rows[0];
    const path = `${o.client_id}/${o.code}/${crypto.randomUUID()}/${crypto.randomUUID()}-${sha('a')}.txt`;
    await db.query("INSERT INTO storage.objects(bucket_id, name, owner, metadata) VALUES ('admin-files', $1, $2, jsonb_build_object('size', 1200))", [path, U.operator]);
    const summary = { checks: [], samplePairs: pairs ? pairs(sampleCode) : null };
    return code(recordReview(db, { order: id(101), batch: id(400), path, sha: sha('a'), summary }));
  }
  test('the batch\'s own injection of the sample is accepted', async () => {
    expect(await plannedReview((c) => [{ sampleName: 'B2026-001_001_ORD001-S001', sampleCode: c }])).toBe('ok');
  });
  test('a repeat from another batch (an injection name the version does not hold) is refused', async () => {
    expect(await plannedReview((c) => [{ sampleName: 'B2026-009_004_ORD001-S001', sampleCode: c }])).toBe('55000');
  });
  test('the version\'s injection paired with another sample, a sample of another order, a pair twice, or no pairs: refused', async () => {
    expect(await plannedReview(() => [{ sampleName: 'B2026-001_001_ORD001-S001', sampleCode: 'ORD002-S001' }])).toBe('55000');
    expect(await plannedReview((c) => [{ sampleName: 'B2026-001_001_ORD001-S001', sampleCode: c }, { sampleName: 'B2026-001_001_ORD001-S001', sampleCode: c }])).toBe('55000');
    expect(await plannedReview(() => [{ sampleName: 'B2026-001_002_ORD002-S001', sampleCode: 'ORD002-S001' }])).toBe('55000');
    expect(await plannedReview(null)).toBe('55000');
  });
  test('build_dataset refuses a results file accepted without the pairs', async () => {
    const { order, rf } = await processedOrder();
    await as(db, null);
    await db.query("ALTER TABLE admin.result_file DISABLE TRIGGER USER");
    await db.query("UPDATE admin.result_file SET summary = summary - 'samplePairs' WHERE id = $1", [rf]);
    await db.query("ALTER TABLE admin.result_file ENABLE TRIGGER USER");
    await attest(order, []);
    await as(db, U.operator);
    await expect(buildCall(order, rf)).rejects.toThrow(/accepted before each injection was paired with its sample at review; upload and accept it again/);
  });
});

describe('0081 ASTR18: an older published version leaves the client until it is rebuilt', () => {
  async function fileOf(ds) {
    await as(db, null);
    const did = id(8002);
    const code101 = (await db.query('SELECT code FROM admin."order" WHERE id = $1', [id(101)])).rows[0].code;
    await db.query(`INSERT INTO admin.deliverable(id, client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256,
        storage_path, visible_to_client, added_by, confirmed_by, confirmed_at)
      VALUES ($1, $2, $3, $4, 'Analysis workbook', 'table', 'analysis.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 10, $5, $6, true, $7, $7, now())`,
    [did, C.A, id(101), ds, sha('f'), `${C.A}/${code101}/deliverables/${sha('f')}/analysis.xlsx`, U.operator]);
    return did;
  }
  const clientRows = async (did) => { await as(db, U.aReq); try { return (await db.query('SELECT id FROM admin.deliverable WHERE id = $1', [did])).rows.length; } finally { await as(db, null); } };
  test('a released version without the round-2 attestation: its file is not read by the client, nor listed or opened in Nexo; with it, it is', async () => {
    const old = await version2({ round2: false, release: true });
    const did = await fileOf(old);
    await setNexoAccess(db, C.A, true);
    expect(await clientRows(did)).toBe(0);
    await as(db, U.aReq);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.nexo_dataset_for_caller($1)', [old])).rows[0].n).toBe(0);
    expect((await db.query('SELECT dataset_id FROM admin.nexo_datasets_for_caller()')).rows.map((r) => r.dataset_id)).not.toContain(old);
    await as(db, U.operator); // lab staff still read it
    expect((await db.query('SELECT count(*)::int AS n FROM admin.nexo_dataset_for_caller($1)', [old])).rows[0].n).toBe(1);
    await as(db, null);
    // Built again with W4c (here: its attestation as a round-2 build records it).
    await db.query(`INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions, qc_samples, qc_contract)
      SELECT client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, 1, result_file_id, '[]', '[]', 1 FROM admin.checked_workbook WHERE order_id = $1 AND version = 2`, [id(101)]);
    expect(await clientRows(did)).toBe(1);
    await as(db, U.aReq);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.nexo_dataset_for_caller($1)', [old])).rows[0].n).toBe(1);
    expect((await db.query('SELECT dataset_id FROM admin.nexo_datasets_for_caller()')).rows.map((r) => r.dataset_id)).toContain(old);
  });
});

describe('0081 ASTR3: a signer\'s name with "@"', () => {
  test('any display name holding "@" once normalised reads "Lab staff"', async () => {
    const ds = await version2({ release: true });
    await setNexoAccess(db, C.A, true);
    for (const name of ['firma@[192.0.2.1]', 'signer＠example', 'Synthetic @ Lab']) {
      await as(db, null);
      await db.query('UPDATE admin.lab_staff SET display_name = $2 WHERE user_id = $1', [U.owner, name]);
      await as(db, U.aReq);
      const rows = (await db.query('SELECT display_name, role FROM admin.nexo_dataset_signers($1)', [ds])).rows;
      expect(rows.find((r) => r.role === 'prepared')?.display_name, name).toBe('Lab staff');
    }
  });
});

describe('0081 ASTR17: a build\'s attested files are not removed by another attempt', () => {
  test('is_referenced_admin_file protects a digest attested in the last hour, not an older one', async () => {
    const { order, rf, samples } = await processedOrder();
    // Digests no dataset row holds (the seeded datasets use b, 9 and 7).
    await recordChecked(db, { user: U.operator, order: order.id, version: 1, sha256: sha('2'), analysis: sha('3'), companion: sha('4'), qc: [], samples });
    const path = (digest) => `${C.A}/${order.code}/datasets/${digest}/companion.xlsx`;
    await as(db, U.operator);
    const ref = async (p) => (await db.query('SELECT admin.is_referenced_admin_file($1) AS r', [p])).rows[0].r;
    expect(await ref(path(sha('4')))).toBe(true);
    expect(await ref(path(sha('2')))).toBe(true);
    expect(await ref(path(sha('5')))).toBe(false);
    await as(db, null);
    await db.query('ALTER TABLE admin.checked_workbook DISABLE TRIGGER USER'); // a row never changes; aged here as the owner
    await db.query("UPDATE admin.checked_workbook SET created_at = now() - interval '2 hours' WHERE order_id = $1", [order.id]);
    await db.query('ALTER TABLE admin.checked_workbook ENABLE TRIGGER USER');
    await as(db, U.operator);
    expect(await ref(path(sha('4')))).toBe(false);
    void rf;
  });
});

describe('0081 ASTR15/ASTR16: the staging oracle and the rollback', () => {
  test('the staging oracle attests the samples, the decisions and the contract, and keeps explicit old-caller cases', () => {
    const staging = readFileSync(new URL('./staging.integration.mjs', import.meta.url), 'utf8');
    expect(staging).toMatch(/p_qc_samples/);
    expect(staging).toMatch(/p_qc_contract: 1/);
    expect(staging).toMatch(/0081 \(ASTR15\): an older caller/);
  });
  test('exclusions stay lab-only, and no documented rollback gives the client\'s members their read back', async () => {
    await as(db, null);
    const qual = (await db.query("SELECT qual FROM pg_policies WHERE schemaname = 'admin' AND tablename = 'exclusion' AND policyname = 'exclusion_read'")).rows[0].qual;
    expect(qual).toMatch(/is_lab_staff/);
    expect(qual).not.toMatch(/can_read_client/);
    const rollback = migration.slice(migration.indexOf('-- Rollback'), migration.indexOf('-- ----'));
    expect(rollback).not.toMatch(/can_read_client/);
    expect(rollback).toMatch(/do NOT recreate 0004's policy/);
  });
});
