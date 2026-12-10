// W4c fixes, round 1 (0080_qc_exclusions_to_nexo_fixes.sql), review findings ASTR1-4:
// - ASTR1: the reason the client sees is a catalogue code (exclusion.public_reason); the lab's note stays lab-only.
// - ASTR4: the server's attestation lists the order's live exclusions; build_dataset compares them under the order lock.
// - ASTR2: sign and release refuse a version whose QC reasons are not attested catalogue reasons.
// - ASTR3: a signer's name that looks like an email address reads "Lab staff".
// Synthetic data only.
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, as, id, U, C, recordChecked, acceptResults, markPrivacy, setNexoAccess } from './helpers.js';

let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); });

const code = async (p) => p.then(() => 'ok', (e) => e.code);
const sha = (c) => c.repeat(64);
const add3 = (sample, note, reason) => db.query('SELECT admin.add_exclusion($1, $2, $3) AS id', [sample, note, reason]).then((r) => r.rows[0].id);
const MANIFEST = [sha('b'), sha('9'), 1234, sha('7'), 99];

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
const attest = (order, qc) => recordChecked(db, { user: U.operator, order: order.id, version: 1, sha256: MANIFEST[0], analysis: MANIFEST[1], companion: MANIFEST[3], qc });

describe('0080 ASTR1: the catalogue reason', () => {
  test('add_exclusion(sample, note, reason) records the catalogue code beside the lab\'s note; a reason outside the list is refused', async () => {
    const { samples } = await processedOrder();
    const eid = await add3(samples[1], 'Pink plasma on the bench, synthetic note', 'haemolysed');
    await as(db, null);
    expect((await db.query('SELECT reason, public_reason FROM admin.exclusion WHERE id = $1', [eid])).rows[0])
      .toEqual({ reason: 'Pink plasma on the bench, synthetic note', public_reason: 'haemolysed' });
    await as(db, U.operator);
    for (const bad of ['Haemolysed sample', 'P-01 haemolysed', '', null]) {
      expect(await code(add3(samples[0], 'note', bad)), String(bad)).toBe('22023');
    }
    // Written directly, a code outside the list is refused by the table itself.
    await as(db, null);
    expect(await code(db.query("UPDATE admin.exclusion SET public_reason = 'seen on 2026-12-09' WHERE id = $1", [eid]))).toBe('23514');
  });

  test('the two-argument add_exclusion still works and publishes "other" (no catalogue reason)', async () => {
    const { order, samples } = await processedOrder();
    const eid = (await db.query('SELECT admin.add_exclusion($1, $2) AS id', [samples[0], 'old caller'])).rows[0].id;
    await as(db, null);
    expect((await db.query('SELECT public_reason FROM admin.exclusion WHERE id = $1', [eid])).rows[0].public_reason).toBeNull();
    await as(db, U.operator);
    await attest(order, [{ sample_id: samples[0], reason: 'other' }]);
    expect(await code(buildCall(order, (await db.query("SELECT id FROM admin.result_file WHERE order_id = $1 AND status = 'accepted'", [order.id])).rows[0].id))).toBe('ok');
  });

  test('the three-argument add_exclusion is SECURITY DEFINER, pins search_path and runs for authenticated only', async () => {
    const r = (await db.query(`SELECT prosecdef, proconfig, has_function_privilege('authenticated', oid, 'EXECUTE') AS app,
      has_function_privilege('anon', oid, 'EXECUTE') AS anon FROM pg_proc WHERE oid = 'admin.add_exclusion(uuid, text, text)'::regprocedure`)).rows[0];
    expect(r.prosecdef).toBe(true);
    expect(r.proconfig.join(',')).toMatch(/^search_path=pg_catalog, ?admin(, ?pg_temp)?$/); // 0087 (ASTR16): pg_temp last
    expect({ app: r.app, anon: r.anon }).toEqual({ app: true, anon: false });
  });

  test('only lab staff read exclusions: the client\'s members read none of their own (the note is the lab\'s)', async () => {
    for (const u of [U.aAdmin, U.aReq, U.aView, U.bReq]) {
      await as(db, u);
      expect((await db.query('SELECT count(*)::int AS n FROM admin.exclusion')).rows[0].n, u).toBe(0);
    }
    await as(db, U.operator);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.exclusion WHERE id = $1', [id(107)])).rows[0].n).toBe(1);
  });
});

describe('0080 ASTR4: the attested exclusions are the live ones under the order lock', () => {
  test('record_checked_workbook refuses a list that is not {sample_id, reason} with catalogue codes, one per sample, and a study\'s list', async () => {
    const { order, rf, samples } = await processedOrder();
    await as(db, null);
    await db.exec('SET ROLE service_role');
    // Since 0081 an attestation also lists the workbook's samples and names the catalogue contract (round2: both given).
    const call = (qc, study = null, round2 = false) => db.query('SELECT admin.record_checked_workbook($1, $2, $3, 1, $4, $5, $6, \'{}\'::text[], $7, $8::jsonb, $9::jsonb, $10::int)',
      [U.operator, study ? null : order.id, study, MANIFEST[0], study ? null : MANIFEST[1], study ? null : MANIFEST[3], study ? null : rf, JSON.stringify(qc),
       round2 ? JSON.stringify(samples) : null, round2 ? 1 : null]);
    for (const bad of [
      [{ sample_id: samples[0], reason: 'Haemolysed sample' }],
      [{ sample_id: samples[0], reason: 'P-01 seen 2026-12-09' }],
      [{ sample_id: samples[0], reason: 'other' }, { sample_id: samples[0], reason: 'haemolysed' }],
      [{ sample_id: samples[0], reason: 'other', note: 'x' }],
      [{ sample_id: 'P-01', reason: 'other' }],
      { sample_id: samples[0], reason: 'other' },
    ]) expect(await code(call(bad)), JSON.stringify(bad)).toBe('22023');
    expect(await code(call([], id(115)))).toBe('22023');
    expect(await code(call([{ sample_id: samples[0], reason: 'injection_failed' }]))).toBe('22023'); // 0081: without samples and contract
    expect(await code(call([{ sample_id: samples[0], reason: 'injection_failed' }], null, true))).toBe('ok');
    await db.exec('RESET ROLE');
    const f = (await db.query(`SELECT prosecdef, has_function_privilege('authenticated', oid, 'EXECUTE') AS app, has_function_privilege('service_role', oid, 'EXECUTE') AS service
      FROM pg_proc WHERE oid = 'admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb, jsonb, int)'::regprocedure`)).rows[0];
    expect(f).toEqual({ prosecdef: true, app: false, service: true });
    expect((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'record_checked_workbook' AND pronamespace = 'admin'::regnamespace")).rows[0].n).toBe(1);
  });

  test('an exclusion recorded after the files were attested: build_dataset refuses with PT409; attested again, it builds', async () => {
    const { order, rf, samples } = await processedOrder();
    await attest(order, []);
    await as(db, U.operator);
    await add3(samples[1], 'synthetic note', 'injection_failed');
    expect(await code(buildCall(order, rf))).toBe('PT409');
    await as(db, null);
    expect((await db.query('SELECT stage FROM admin."order" WHERE id = $1', [order.id])).rows[0].stage).toBe('processed');
    await attest(order, [{ sample_id: samples[1], reason: 'injection_failed' }]);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('ok');
  });

  test('an exclusion withdrawn, or attested with another reason: PT409', async () => {
    const { order, rf, samples } = await processedOrder();
    const eid = await add3(samples[0], 'synthetic note', 'failed_qc');
    await attest(order, [{ sample_id: samples[0], reason: 'haemolysed' }]);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('PT409');
    await attest(order, [{ sample_id: samples[0], reason: 'failed_qc' }]);
    await as(db, U.operator);
    await db.query('SELECT admin.withdraw_exclusion($1, $2)', [eid, 'decision reversed']);
    expect(await code(buildCall(order, rf))).toBe('PT409');
    await attest(order, []);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('ok');
  });

  // 0081 (round 2, ASTR4): an order's attestation without the list is not recorded at all, so nothing is built from it.
  test('an attestation without the list is refused (0081), so the build is refused, exclusion or not', async () => {
    const { order, rf, samples } = await processedOrder();
    await attest(order, null);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('55000');
    await add3(samples[0], 'synthetic note', 'other');
    await attest(order, null);
    await as(db, U.operator);
    expect(await code(buildCall(order, rf))).toBe('55000');
  });
});

describe('0080 ASTR2: signing and releasing check the attested reasons', () => {
  // A version 2 of order id(101) (its Trt_1 carries the seeded live exclusion id(107)), written as the migration owner.
  async function version2(qc, round2 = qc !== null) {
    await as(db, null);
    // The seeded batches archived first, so the TXT is a manual import (as client_publication_checks.test.js).
    await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
    const rf = (await acceptResults(db, id(101))).id;
    await as(db, null);
    const ds = id(7901);
    await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)",
      [ds, C.A, id(101), rf, sha('c'), sha('d'), sha('e')]);
    await markPrivacy(db, { dataset: ds, pseudonymised: true, current: false });
    // 0081: a version attested since names the catalogue contract and its samples (round2); an older one names neither.
    const held = (await db.query("SELECT coalesce(jsonb_agg(id::text), '[]'::jsonb) AS s FROM admin.sample WHERE order_id = $1 AND archived_at IS NULL", [id(101)])).rows[0].s;
    await db.query(`INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions, qc_samples, qc_contract)
      VALUES ($1, $2, 2, $3, $4, $5, $6, 1, $7, $8::jsonb, $9::jsonb, $10)`, [C.A, id(101), sha('c'), sha('d'), sha('e'), U.operator, rf, qc === null ? null : JSON.stringify(qc),
      round2 ? JSON.stringify(held) : null, round2 ? 1 : null]);
    return ds;
  }

  test('a version attested without its QC list while an exclusion was in force is refused, sign and release', async () => {
    const legacy = await version2(null);
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [legacy])).rejects.toThrow(/built before its QC decisions were written and attested with the closed list.*Build a new version/);
    await as(db, null);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, legacy, U.owner, U.admin]);
    await as(db, U.admin);
    await expect(db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [legacy])).rejects.toThrow(/built before its QC decisions were written and attested with the closed list/);
  });

  test('a version attested with its catalogue reasons signs', async () => {
    const ds = await version2([{ sample_id: id(104), reason: 'other' }]);
    await as(db, U.owner);
    expect(await code(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds]))).toBe('ok');
  });

  // 0081 (round 2, ASTR2): nothing is inferred from timestamps any more: a version from before W4c is built again.
  test('a version attested without the list, built when no exclusion was in force, is refused too (0081: never inferred)', async () => {
    await as(db, null);
    await db.query("UPDATE admin.exclusion SET archived_at = now() - interval '1 day', archived_reason = 'synthetic' WHERE id = $1", [id(107)]);
    const ds = await version2(null);
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds])).rejects.toThrow(/built before its QC decisions were written and attested/);
  });
});

describe('0080 ASTR3: a signer named by an email address', () => {
  test('nexo_dataset_signers answers "Lab staff" for it, as for a blank name', async () => {
    await as(db, null);
    const order = id(101);
    const code101 = (await db.query('SELECT code FROM admin."order" WHERE id = $1', [order])).rows[0].code;
    const ds = id(7902);
    await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, 3, $4, $5, $6, 100, $7, 50)`, [ds, C.A, order, `${C.A}/${code101}/datasets/${sha('1')}/dataset-v3.xlsx`, sha('1'), sha('9'), sha('7')]);
    await markPrivacy(db, { dataset: ds, pseudonymised: true });
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared')", [C.A, ds, U.owner]);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'approved')", [C.A, ds, U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
    await db.query("UPDATE admin.lab_staff SET display_name = 'signer.synthetic@example.test' WHERE user_id = $1", [U.owner]);
    await db.query("UPDATE admin.lab_staff SET display_name = 'Synthetic Approver' WHERE user_id = $1", [U.admin]);
    await setNexoAccess(db, C.A, true);
    await as(db, U.aReq);
    const rows = (await db.query('SELECT display_name, role FROM admin.nexo_dataset_signers($1)', [ds])).rows;
    expect(rows.sort((a, b) => a.role.localeCompare(b.role)))
      .toEqual([{ display_name: 'Synthetic Approver', role: 'approved' }, { display_name: 'Lab staff', role: 'prepared' }]);
  });
});
