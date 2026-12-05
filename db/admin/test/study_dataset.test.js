// 0048_study_dataset.sql: a study's combined workbook, published by versions from its orders' released datasets, and
// opened by Nexo like an order dataset (admin.nexo_dataset, nexo_dataset_for_caller, the nexo_reader storage policy).
// Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, markPrivacy, recordChecked, setNexoAccess, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
// A fresh study per test (the seed's STD001 and STD002 already hold a v1).
let STUDY_A;
let STUDY_B;
async function newStudy(client) {
  await as(db, U.operator);
  const study = await rpc('create_study', [client, 'Synthetic study dataset']);
  await as(db, null);
  return study;
}
const DOWNLOAD = 'storage.object.get_authenticated';

const rpc = async (fn, args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;
const studyCode = async (study) => (await as(db, null), await db.query('SELECT code FROM admin.study WHERE id = $1', [study])).rows[0].code;
const pathOf = async (client, study, digest, version) =>
  (await as(db, null), await db.query('SELECT admin.study_dataset_path($1, $2, $3, $4) AS p', [client, await studyCode(study), digest, version])).rows[0].p;

// A new order of the client in the study (as the migration owner), and a released dataset of it.
async function studyOrder(client, study) {
  await as(db, null);
  const row = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic study order', $2) RETURNING id, code", [client, study])).rows[0];
  return row;
}
async function release(client, order, version, digit) {
  await as(db, null);
  const ds = (await db.query(`INSERT INTO admin.dataset(client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
    VALUES ($1, $2, $3, $4, $5, $6, 100, $7, 50) RETURNING id`, [client, order.id, version, `${client}/${order.code}/datasets/${sha(digit)}/dataset-v1.xlsx`, sha(digit), sha('9'), sha('7')])).rows[0].id;
  await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [client, ds, U.owner, U.admin]);
  await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  await markPrivacy(db, { dataset: ds }); // 0058: built with pseudonyms, as build_dataset marks it
  return ds;
}
// Publish as `user` with the given sources; the path and counts are the ones the app would send.
async function publish(user, { study = STUDY_A, client = C.A, version, digest, sources, path }) {
  await as(db, null);
  const where = path ?? await pathOf(client, study, digest, version);
  await as(db, user);
  await recordChecked(db, { study, version, sha256: digest }); // 0058: the Admin server built and checked it
  return rpc('publish_study_dataset', [study, version, where, digest, sources, 4, 12]);
}
async function asNexo() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE nexo_reader');
}
const nexoDataset = async (ds) => { await asNexo(); const rows = (await db.query('SELECT * FROM admin.nexo_dataset($1)', [ds])).rows; await as(db, null); return rows; };
const forCaller = async (user, ds) => { await as(db, user); const rows = (await db.query('SELECT * FROM admin.nexo_dataset_for_caller($1)', [ds])).rows; await as(db, null); return rows; };
// What nexo_reader may download from admin-files in one Storage request.
async function downloadable() {
  await db.exec('RESET ROLE');
  await db.exec('BEGIN');
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', '', true), set_config('storage.operation', $1, true), set_config('role', 'nexo_reader', true)", [DOWNLOAD]);
    return (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' ORDER BY name")).rows.map((r) => r.name);
  } finally {
    await db.exec('COMMIT');
  }
}

// Client A's study STD001 with two orders: O1 released v1 (D1), O2 released v1 (D2) later.
async function twoOrders() {
  STUDY_A = await newStudy(C.A);
  STUDY_B = await newStudy(C.B);
  const o1 = await studyOrder(C.A, STUDY_A);
  const o2 = await studyOrder(C.A, STUDY_A);
  const d1 = await release(C.A, o1, 1, '1');
  return { o1, o2, d1 };
}

describe('0048: publish_study_dataset', () => {
  test('a lab writer publishes v1 from the released order dataset, then v2 when a second order is released', async () => {
    db = await freshDb();
    const { o2, d1 } = await twoOrders();
    const v1 = await publish(U.operator, { version: 1, digest: sha('a'), sources: [d1] });
    await as(db, U.operator);
    const row = (await db.query('SELECT client_id, study_id, version, sha256, source_dataset_ids, sample_count, lipid_count, status, released_by, archived_at FROM admin.study_dataset WHERE id = $1', [v1])).rows[0];
    expect(row).toEqual({ client_id: C.A, study_id: STUDY_A, version: 1, sha256: sha('a'), source_dataset_ids: [d1], sample_count: 4, lipid_count: 12, status: 'released', released_by: U.operator, archived_at: null });
    await as(db, null);
    expect((await db.query("SELECT actor, action FROM admin.audit_event WHERE entity = 'study_dataset' AND entity_id = $1", [v1])).rows).toEqual([{ actor: U.operator, action: 'INSERT' }]);

    // Nothing new: refused. A second order released: v2 holds both.
    await expect(publish(U.operator, { version: 2, digest: sha('b'), sources: [d1] })).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(/nothing new since v1/) });
    const d2 = await release(C.A, o2, 1, '2');
    await expect(publish(U.operator, { version: 2, digest: sha('b'), sources: [d1] })).rejects.toMatchObject({ code: '22023', message: expect.stringMatching(/released, current datasets/) });
    await expect(publish(U.operator, { version: 1, digest: sha('b'), sources: [d1, d2] })).rejects.toMatchObject({ code: 'PT409' });
    await expect(publish(U.operator, { version: 2, digest: sha('b'), sources: [d1, d2, d2] })).rejects.toMatchObject({ code: '22023' });
    const v2 = await publish(U.admin, { version: 2, digest: sha('b'), sources: [d2, d1] });
    expect(v2).not.toBe(v1);
    await as(db, null);
    expect((await db.query('SELECT version, released_by FROM admin.study_dataset WHERE study_id = $1 ORDER BY version', [STUDY_A])).rows)
      .toEqual([{ version: 1, released_by: U.operator }, { version: 2, released_by: U.admin }]);
  });

  test('a superseded source comes in with its newer version; an order of the last version without a released dataset blocks the next', async () => {
    db = await freshDb();
    const { o1, o2, d1 } = await twoOrders();
    const d2 = await release(C.A, o2, 1, '2');
    await publish(U.operator, { version: 1, digest: sha('a'), sources: [d1, d2] });
    const d1v2 = await release(C.A, o1, 2, '3');
    await as(db, U.owner);
    await db.query('SELECT admin.supersede_dataset($1, $2)', [d1, d1v2]);
    await expect(publish(U.operator, { version: 2, digest: sha('b'), sources: [d1, d2] })).rejects.toMatchObject({ code: '22023' });
    await publish(U.operator, { version: 2, digest: sha('b'), sources: [d1v2, d2] });
    await as(db, U.owner);
    await db.query("SELECT admin.withdraw_dataset($1, 'synthetic: wrong metadata')", [d2]);
    await expect(publish(U.operator, { version: 3, digest: sha('c'), sources: [d1v2] })).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(new RegExp(`holds ${o2.code} with no released dataset`)) });
  });

  test('cross-client sources, paths and studies are refused; non-writers are refused', async () => {
    db = await freshDb();
    const { d1 } = await twoOrders();
    const bOrder = await studyOrder(C.B, STUDY_B);
    const dB = await release(C.B, bOrder, 1, '5');
    // B's dataset in A's study, A's dataset in B's study, A's study stored under B's folder.
    await expect(publish(U.operator, { version: 1, digest: sha('a'), sources: [d1, dB] })).rejects.toMatchObject({ code: '22023' });
    await expect(publish(U.operator, { study: STUDY_B, client: C.B, version: 1, digest: sha('a'), sources: [d1] })).rejects.toMatchObject({ code: '22023' });
    const foreignPath = `${C.B}/${await studyCode(STUDY_A)}/study-datasets/${sha('a')}/study-dataset-v1.xlsx`;
    await expect(publish(U.operator, { version: 1, digest: sha('a'), sources: [d1], path: foreignPath })).rejects.toMatchObject({ code: '22023', message: expect.stringMatching(/must be stored at/) });
    // A lab member without a writer role, a client admin and a client requester.
    for (const user of [U.member, U.aAdmin, U.aReq]) {
      await expect(publish(user, { version: 1, digest: sha('a'), sources: [d1] }), user).rejects.toMatchObject({ code: '42501' });
    }
    await as(db, null);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.study_dataset WHERE study_id IN ($1, $2)', [STUDY_A, STUDY_B])).rows[0].n).toBe(0);
  });

  test('rows are frozen, read by lab staff only, never deleted; withdrawal needs an eligible signer and a reason', async () => {
    db = await freshDb();
    const seeded = id(121);
    await as(db, null);
    await expect(db.query("UPDATE admin.study_dataset SET sha256 = $1 WHERE id = $2", [sha('f'), seeded])).rejects.toThrow(/frozen/);
    await as(db, U.operator);
    await expect(db.query("UPDATE admin.study_dataset SET status = 'withdrawn' WHERE id = $1", [seeded])).rejects.toThrow(/permission denied/);
    await expect(db.query('INSERT INTO admin.study_dataset(client_id, study_id, version, storage_path, sha256, source_dataset_ids) VALUES ($1, $2, 9, $3, $4, ARRAY[$5::uuid])', [C.A, id(115), 'x', sha('f'), id(109)])).rejects.toThrow(/permission denied/);
    await expect(rpc('withdraw_study_dataset', [seeded, 'synthetic'])).rejects.toMatchObject({ code: '42501' });
    expect((await db.query('SELECT count(*)::int AS n FROM admin.study_dataset')).rows[0].n).toBe(2);
    for (const user of [U.aAdmin, U.aReq, U.member]) {
      await as(db, user);
      expect((await db.query('SELECT count(*)::int AS n FROM admin.study_dataset')).rows[0].n, user).toBe(0);
    }
    await as(db, U.owner);
    await expect(rpc('withdraw_study_dataset', [seeded, '  '])).rejects.toMatchObject({ code: '22023' });
    await rpc('withdraw_study_dataset', [seeded, 'synthetic: wrong source']);
    await expect(rpc('withdraw_study_dataset', [seeded, 'again'])).rejects.toMatchObject({ code: '55000' });
    await as(db, null);
    expect((await db.query('SELECT status, archived_reason FROM admin.study_dataset WHERE id = $1', [seeded])).rows[0]).toEqual({ status: 'withdrawn', archived_reason: 'synthetic: wrong source' });
    await expect(db.query("UPDATE admin.study_dataset SET status = 'released', archived_at = NULL, archived_reason = NULL WHERE id = $1", [seeded])).rejects.toThrow(/frozen/);
  });
});

describe('0048: Nexo opens a study dataset', () => {
  test('nexo_dataset and nexo_dataset_for_caller answer with the study code and version; withdrawn (itself or a source) gives no row', async () => {
    db = await freshDb();
    const { o2, d1 } = await twoOrders();
    const digest = sha('a');
    const v1 = await publish(U.operator, { version: 1, digest, sources: [d1] });
    const code = await studyCode(STUDY_A);
    const path = await pathOf(C.A, STUDY_A, digest, 1);
    expect(await nexoDataset(v1)).toEqual([{ dataset_id: v1, order_code: code, version: 1, storage_path: path, sha256: digest, client_id: C.A }]); // client_id: 0057
    expect(await forCaller(U.operator, v1)).toEqual([{ dataset_id: v1, order_code: code, version: 1, storage_path: path, sha256: digest, client_id: C.A, caller: U.operator, caller_view: 'staff', members_prepare: false }]);
    expect(await forCaller(U.aReq, v1)).toEqual([]); // client A's Nexo access is off
    expect(await forCaller(U.bReq, v1)).toEqual([]);
    await setNexoAccess(db, C.A, true);
    expect(await forCaller(U.aReq, v1)).toMatchObject([{ dataset_id: v1, caller_view: 'client' }]);
    expect(await forCaller(U.bReq, v1)).toEqual([]);

    // v2 adds O2; withdrawing O2's dataset closes v2 (not v1); withdrawing v1 closes v1.
    const d2 = await release(C.A, o2, 1, '2');
    const v2 = await publish(U.operator, { version: 2, digest: sha('b'), sources: [d1, d2] });
    expect(await nexoDataset(v2)).toHaveLength(1);
    await as(db, U.owner);
    await db.query("SELECT admin.withdraw_dataset($1, 'synthetic: wrong metadata')", [d2]);
    expect(await nexoDataset(v2)).toEqual([]);
    expect(await forCaller(U.operator, v2)).toEqual([]);
    expect(await nexoDataset(v1)).toHaveLength(1);
    await as(db, U.owner);
    await rpc('withdraw_study_dataset', [v1, 'synthetic: pulled']);
    expect(await nexoDataset(v1)).toEqual([]);
    expect(await forCaller(U.operator, v1)).toEqual([]);
  });

  test('order datasets get exactly the rows they got before 0048 (nexo_dataset, nexo_dataset_for_caller, is_nexo_object); grants unchanged', async () => {
    db = await freshDb({ before: '0048' });
    // A minimal world on 0001-0047: client A with staff, a member, an order with released, superseded, withdrawn and built versions.
    await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2), ($3, $4), ($5, $6)', [U.owner, 'owner@example.test', U.admin, 'admin@example.test', U.aReq, 'areq@example.test']);
    await db.query("INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ($1, 'owner', 'owner'), ($2, 'admin', 'admin')", [U.owner, U.admin]);
    await db.query("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic Lab Alpha', 'pi_lab')", [C.A]);
    await db.query("INSERT INTO admin.client_member(client_id, user_id, role) VALUES ($1, $2, 'requester')", [C.A, U.aReq]);
    await db.query("INSERT INTO admin.release_policy(eligible_signers, required_signatures) VALUES ('{}', 2)");
    const order = (await db.query("INSERT INTO admin.\"order\"(client_id, title) VALUES ($1, 'Nexo synthetic') RETURNING id, code", [C.A])).rows[0];
    const ids = [];
    for (const [version, digit, released] of [[1, '1', true], [2, '2', true], [3, '3', true], [4, '4', false]]) {
      const ds = released ? await release(C.A, order, version, digit) : (await db.query(`INSERT INTO admin.dataset(client_id, order_id, version, storage_path, sha256)
        VALUES ($1, $2, $3, $4, $5) RETURNING id`, [C.A, order.id, version, `${C.A}/${order.code}/datasets/${sha(digit)}/dataset-v1.xlsx`, sha(digit)])).rows[0].id;
      ids.push(ds);
    }
    await as(db, U.owner);
    await db.query('SELECT admin.supersede_dataset($1, $2)', [ids[0], ids[1]]);
    await db.query("SELECT admin.withdraw_dataset($1, 'synthetic')", [ids[2]]);
    await as(db, null);
    await db.query('UPDATE admin.client SET nexo_access = true WHERE id = $1', [C.A]);
    const probe = [...ids, id(799), null];
    const answers = async () => {
      const out = {};
      for (const ds of probe) {
        out[`nexo ${ds}`] = await nexoDataset(ds);
        for (const user of [U.owner, U.aReq]) out[`caller ${user} ${ds}`] = await forCaller(user, ds);
      }
      for (const digit of ['1', '2', '3', '4']) {
        const name = `${C.A}/${order.code}/datasets/${sha(digit)}/dataset-v1.xlsx`;
        out[`object ${digit}`] = (await db.query('SELECT admin.is_nexo_object($1) AS ok', [name])).rows[0].ok;
      }
      out.grants = (await db.query(`SELECT p.oid::regprocedure::text AS f, has_function_privilege('nexo_reader', p.oid, 'EXECUTE') AS nexo,
          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
          pg_get_function_result(p.oid) AS result, p.prosecdef, p.proconfig
        FROM pg_proc p WHERE p.oid IN ('admin.nexo_dataset(uuid)'::regprocedure, 'admin.nexo_dataset_for_caller(uuid)'::regprocedure, 'admin.is_nexo_object(text)'::regprocedure) ORDER BY 1`)).rows;
      return out;
    };
    const before = await answers();
    expect(before[`nexo ${ids[1]}`]).toHaveLength(1); // the scenario is not empty
    expect(before[`caller ${U.aReq} ${ids[1]}`]).toHaveLength(1);
    await applyMigrations(db, '0048', '0049'); // 0048 alone: 0057 adds client_id to nexo_dataset
    expect(await answers()).toEqual(before);
  });

  test('storage: nexo_reader downloads an open study dataset path only; lab writers upload study paths of their client and remove only unrecorded ones', async () => {
    db = await freshDb();
    const { d1 } = await twoOrders();
    const code = await studyCode(STUDY_A);
    const recorded = await pathOf(C.A, STUDY_A, sha('a'), 1);
    const orphan = await pathOf(C.A, STUDY_A, sha('e'), 1);
    // The operator uploads the workbook (and a stray copy), then publishes.
    await as(db, U.operator);
    for (const name of [recorded, orphan]) await db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [name]);
    for (const name of [`${C.A}/STD999/study-datasets/${sha('a')}/study-dataset-v1.xlsx`, `${C.B}/${code}/study-datasets/${sha('a')}/study-dataset-v1.xlsx`, `${C.A}/${code}/study-datasets/${sha('a')}/other.xlsx`]) {
      await expect(db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [name]), name).rejects.toThrow(/row-level security/);
    }
    for (const user of [U.aAdmin, U.member]) {
      await as(db, user);
      await expect(db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [await (async () => { await as(db, null); const p = await pathOf(C.A, STUDY_A, sha('d'), 1); await as(db, user); return p; })()]), user).rejects.toThrow(/row-level security/);
    }
    const v1 = await publish(U.operator, { version: 1, digest: sha('a'), sources: [d1] });

    expect(await downloadable()).toEqual([recorded]);
    // Signing, listing or any other operation sees nothing (0009's rule holds for study datasets too).
    await db.exec('RESET ROLE');
    await db.exec('BEGIN');
    await db.query("SELECT set_config('storage.operation', 'storage.object.list', true), set_config('role', 'nexo_reader', true)");
    expect((await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files'")).rows).toEqual([]);
    await db.exec('COMMIT');

    await as(db, U.operator);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [recorded])).rows).toEqual([]);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [orphan])).rows).toEqual([{ name: orphan }]);
    await as(db, U.aAdmin);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [recorded])).rows).toEqual([]);

    await as(db, U.owner);
    await rpc('withdraw_study_dataset', [v1, 'synthetic: pulled']);
    expect(await downloadable()).toEqual([]);
  });
});
