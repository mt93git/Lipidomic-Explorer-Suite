// 0058_client_pseudonym.sql, after the independent review of 2026-12-05: no patient code or patient term reaches a
// client through a published dataset.
// - The privacy check cannot be skipped: admin.build_dataset and admin.publish_study_dataset accept only a workbook the
//   Admin server recorded (admin.checked_workbook, through admin.record_checked_workbook, service_role only) for the same
//   order or study, version, digest(s) and person.
// - Versions stored before 0058 were built without pseudonyms (admin.dataset_privacy false): a client caller gets
//   nothing for them from admin.nexo_dataset_for_caller / nexo_datasets_for_caller, lab staff get every version, and the
//   lab republishes the same sources to give the client a pseudonymised version.
// - 0058 is replay-safe: applied twice, it changes nothing and loses no assignment.
// Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, markPrivacy, recordChecked, seedAll, setNexoAccess, sha256Of, storeObject, U, acceptResults } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
// 0059: one more argument, the pseudonyms the workbook carries (none here); 0073: the results file it was built from.
// 0081: the current form, an order's with its (here empty) samples and decisions and the catalogue contract.
const RECORD = "SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, '{}'::text[], $8, CASE WHEN $2::uuid IS NULL THEN NULL ELSE '[]'::jsonb END, CASE WHEN $2::uuid IS NULL THEN NULL ELSE '[]'::jsonb END, 1) AS id";
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
const forCaller = async (user, ds) => { await as(db, user); const rows = (await db.query('SELECT dataset_id, caller_view FROM admin.nexo_dataset_for_caller($1)', [ds])).rows; await as(db, null); return rows; };
const listed = async (user) => { await as(db, user); const rows = (await db.query('SELECT dataset_id FROM admin.nexo_datasets_for_caller()')).rows; await as(db, null); return rows.map((r) => r.dataset_id); };
const privacy = async () => (await as(db, null), (await db.query('SELECT coalesce(dataset_id, study_dataset_id) AS v, pseudonymised FROM admin.dataset_privacy ORDER BY 1')).rows);

// An order of client A with an accepted results file (as the operator), ready to build.
async function acceptedOrder(order = null) {
  await as(db, U.operator);
  const o = order ?? (await db.query("INSERT INTO admin.\"order\"(client_id, title) VALUES ($1, 'Synthetic privacy order') RETURNING id, code", [C.A])).rows[0];
  if (order) { // 0074: the checked path takes a TXT of an acquired batch only; the seeded planned batches are set aside
    await as(db, null);
    await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
  }
  const { id: rf } = await acceptResults(db, o.id); // 0074: the checked path
  return { ...o, rf };
}
// Real bytes for every digest: the three files of an order dataset as the server builds and stores them (the digest is
// the SHA-256 of the bytes stored at the canonical path, <client>/<order>/datasets/<digest>/<name>; the app's server
// reads them back and compares before it records its check, frontends/admin src/lib/data/release.ts).
const filesOf = (label) => {
  const bytes = { full: Buffer.from(`synthetic ${label} combined workbook`), analysis: Buffer.from(`synthetic ${label} analysis file`), companion: Buffer.from(`synthetic ${label} companion file`) };
  return { bytes, sha256: sha256Of(bytes.full), analysis: sha256Of(bytes.analysis), companion: sha256Of(bytes.companion) };
};
const M = filesOf('v1');
// A study version's one workbook, by label: its bytes and their digest.
const W = (label) => Buffer.from(`synthetic study workbook ${label}`);
const wd = (label) => sha256Of(W(label));
const pathsOf = (o, m) => ({ full: `${C.A}/${o.code}/datasets/${m.sha256}/dataset-v1.xlsx`, analysis: `${C.A}/${o.code}/datasets/${m.analysis}/analysis.xlsx`,
  companion: `${C.A}/${o.code}/datasets/${m.companion}/companion.xlsx` });
async function store(o, m) { const p = pathsOf(o, m); for (const k of ['full', 'analysis', 'companion']) await storeObject(db, p[k], m.bytes[k]); return p; }
const build = async (o, version = 1, m = M, path = null) => {
  const p = await store(o, m);
  return db.query('SELECT admin.build_dataset($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id',
    [o.id, o.rf, version, path ?? p.full, m.sha256, m.analysis, m.bytes.analysis.length, m.companion, m.bytes.companion.length]).then((r) => r.rows[0].id);
};

describe('0058: the privacy check cannot be skipped', () => {
  test('record_checked_workbook: executable by service_role only, for a lab writer, one order or one study, well formed', async () => {
    db = await freshDb();
    const o = await acceptedOrder();
    for (const u of [U.owner, U.operator, U.aAdmin]) {
      await as(db, u);
      await expect(db.query(RECORD, [u, o.id, null, 1, M.sha256, M.analysis, M.companion, o.rf]), u).rejects.toThrow(/permission denied/);
    }
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE anon');
    await expect(db.query(RECORD, [U.operator, o.id, null, 1, M.sha256, M.analysis, M.companion, o.rf])).rejects.toThrow(/permission denied/);
    await asService();
    for (const u of [U.aAdmin, U.member, null]) {
      await expect(db.query(RECORD, [u, o.id, null, 1, M.sha256, M.analysis, M.companion, o.rf]), String(u)).rejects.toThrow(/lab writer only/);
    }
    await expect(db.query(RECORD, [U.operator, o.id, id(115), 1, M.sha256, M.analysis, M.companion, null])).rejects.toThrow(/exactly one order or one study/);
    await expect(db.query(RECORD, [U.operator, id(9999), null, 1, M.sha256, M.analysis, M.companion, null])).rejects.toThrow(/not found/);
    await expect(db.query(RECORD, [U.operator, o.id, null, 1, 'E'.repeat(64), M.analysis, M.companion, o.rf])).rejects.toThrow(/check constraint/);
    await expect(db.query(RECORD, [U.operator, o.id, null, 1, M.sha256, null, M.companion, o.rf])).rejects.toThrow(/check constraint/); // an order's three files
    await expect(db.query(RECORD, [U.operator, null, id(115), 1, sha('c'), M.analysis, null, null])).rejects.toThrow(/check constraint/); // a study's one workbook
    await expect(db.query(RECORD, [U.operator, o.id, null, 1, M.sha256, M.analysis, M.companion, o.rf])).resolves.toBeTruthy();
    await db.exec('RESET ROLE');
    const fn = (await db.query(`SELECT prosecdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS service FROM pg_proc p WHERE proname = 'record_checked_workbook' AND pronamespace = 'admin'::regnamespace`)).rows;
    expect(fn).toEqual([{ prosecdef: true, auth: false, anon: false, service: true }]);
    // Lab staff read the record; a client member reads nothing; nobody changes or removes it.
    await as(db, U.admin);
    expect((await db.query('SELECT checked_for FROM admin.checked_workbook WHERE order_id = $1', [o.id])).rows).toEqual([{ checked_for: U.operator }]);
    await as(db, U.aAdmin);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.checked_workbook')).rows[0].n).toBe(0);
    await as(db, null);
    await expect(db.query('UPDATE admin.checked_workbook SET version = 2 WHERE order_id = $1', [o.id])).rejects.toThrow(/never changes/);
    await expect(db.query('DELETE FROM admin.checked_workbook WHERE order_id = $1', [o.id])).rejects.toThrow(/not allowed/);
  });

  test('build_dataset refuses files the server did not record for that order, version, digests and person; then marks the version pseudonymised', async () => {
    db = await freshDb();
    const o = await acceptedOrder();
    // Bytes uploaded by hand: nothing recorded.
    await expect(build(o)).rejects.toThrow(/not built and checked by the Admin server/);
    // Recorded for someone else, another version, or other files of the split: still refused.
    await recordChecked(db, { user: U.admin, order: o.id, version: 1, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    await recordChecked(db, { order: o.id, version: 2, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    await recordChecked(db, { order: o.id, version: 1, sha256: M.sha256, analysis: sha('8'), companion: M.companion });
    await expect(build(o)).rejects.toThrow(/not built and checked by the Admin server/);
    await recordChecked(db, { order: o.id, version: 1, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    const ds = await build(o);
    expect((await privacy()).filter((r) => r.v === ds)).toEqual([{ v: ds, pseudonymised: true }]);
  });

  test('build_dataset accepts only the exact file name the server stores, dataset-v1.xlsx under the digest folder', async () => {
    db = await freshDb();
    const o = await acceptedOrder();
    await recordChecked(db, { order: o.id, version: 1, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    const folder = `${C.A}/${o.code}/datasets/${M.sha256}/`;
    for (const name of ['other.xlsx', 'dataset-v2.xlsx', 'Dataset-v1.xlsx', 'dataset-v1.xlsx.xlsx', 'x/dataset-v1.xlsx']) {
      await storeObject(db, folder + name, M.bytes.full);
      await expect(build(o, 1, M, folder + name), name).rejects.toThrow(/storage_path must be .*dataset-v1\.xlsx/);
    }
    expect(await build(o, 1, M, folder + 'dataset-v1.xlsx')).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('publish_study_dataset refuses a workbook the server did not record for that study, version, digest and person', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const study = (await db.query("SELECT admin.create_study($1, 'Synthetic privacy study') AS id", [C.A])).rows[0].id;
    await as(db, null);
    const order = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic study order', $2) RETURNING id, code", [C.A, study])).rows[0];
    const ds = (await db.query(`INSERT INTO admin.dataset(client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes, status)
      VALUES ($1, $2, 1, 'datasets/p.xlsx', $3, $4, 100, $5, 50, 'built') RETURNING id`, [C.A, order.id, sha('b'), sha('9'), sha('7')])).rows[0].id;
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, ds, U.owner, U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
    await markPrivacy(db, { dataset: ds });
    const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [study])).rows[0].code;
    const path = (digest, v = 1) => `${C.A}/${code}/study-datasets/${digest}/study-dataset-v${v}.xlsx`;
    const publish = async (digest, v = 1) => { await storeObject(db, path(digest, v), W(digest === wd('c') ? 'c' : 'd'));
      return db.query('SELECT admin.publish_study_dataset($1, $2, $3, $4, $5, 4, 12) AS id', [study, v, path(digest, v), digest, [ds]]).then((r) => r.rows[0].id); };
    await as(db, U.operator);
    await expect(publish(wd('c'))).rejects.toThrow(/not built and checked by the Admin server/);
    await recordChecked(db, { study, version: 1, sha256: wd('d') }); // other bytes
    await recordChecked(db, { user: U.admin, study, version: 1, sha256: wd('c') }); // for someone else
    await recordChecked(db, { study, version: 2, sha256: wd('c') }); // for another version
    await expect(publish(wd('c'))).rejects.toThrow(/not built and checked by the Admin server/);
    await recordChecked(db, { study, version: 1, sha256: wd('c') });
    const v1 = await publish(wd('c'));
    expect((await privacy()).filter((r) => r.v === v1)).toEqual([{ v: v1, pseudonymised: true }]);
  });
});

describe('0058: versions stored before it carry real terms; a client opens pseudonymised versions only', () => {
  test('existing versions are marked false; a client caller gets the not-found answer, lab staff open them; republishing the same sources gives a pseudonymised version', async () => {
    // A database as it was before 0058, with its released order datasets (k09) and study versions (k21), then 0058.
    db = await freshDb({ before: '0058' });
    await seedAll(db);
    await applyMigrations(db, '0058');
    expect(await privacy()).toEqual([
      { v: id(109), pseudonymised: false }, { v: id(121), pseudonymised: false }, { v: id(209), pseudonymised: false }, { v: id(221), pseudonymised: false },
    ]);
    await setNexoAccess(db, C.A, true);
    // The client: exactly the answer of a dataset that does not exist; not offered in the list either.
    for (const ds of [id(109), id(121), id(9999)]) expect(await forCaller(U.aAdmin, ds), ds).toEqual([]);
    expect(await listed(U.aAdmin)).toEqual([]);
    // Lab staff open every version.
    expect(await forCaller(U.owner, id(109))).toEqual([{ dataset_id: id(109), caller_view: 'staff' }]);
    expect(await forCaller(U.operator, id(121))).toEqual([{ dataset_id: id(121), caller_view: 'staff' }]);
    expect(await listed(U.owner)).toEqual(expect.arrayContaining([id(109), id(209)]));

    // Study: the same sources (ORD001's v1) again, built now with pseudonyms, is allowed as v2; v3 from them is not.
    await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
    const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [id(115)])).rows[0].code;
    const publish = async (v, label) => { const digest = wd(label), where = `${C.A}/${code}/study-datasets/${digest}/study-dataset-v${v}.xlsx`;
      await storeObject(db, where, W(label));
      return db.query('SELECT admin.publish_study_dataset($1, $2, $3, $4, $5, 2, 10) AS id', [id(115), v, where, digest, [id(109)]]).then((r) => r.rows[0].id); };
    await as(db, U.operator);
    await recordChecked(db, { study: id(115), version: 2, sha256: wd('d') });
    const v2 = await publish(2, 'd');
    expect(await forCaller(U.aAdmin, v2)).toEqual([{ dataset_id: v2, caller_view: 'client' }]);
    expect(await forCaller(U.aAdmin, id(121))).toEqual([]);
    await as(db, U.operator);
    await recordChecked(db, { study: id(115), version: 3, sha256: wd('f') });
    await expect(publish(3, 'f')).rejects.toThrow(/nothing new since v2/);

    // Order: ORD001 built again (v2) with pseudonyms, signed and released; the client opens v2, still not v1.
    await as(db, null);
    const o = await acceptedOrder((await db.query('SELECT id, code FROM admin."order" WHERE id = $1', [id(101)])).rows[0]);
    await recordChecked(db, { order: o.id, version: 2, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    const ds2 = await build(o, 2);
    await as(db, U.owner); await db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds2]);
    await as(db, U.admin); await db.query("SELECT admin.sign_dataset($1, 'approved', null)", [ds2]);
    await db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [ds2]);
    expect(await forCaller(U.aAdmin, ds2)).toEqual([{ dataset_id: ds2, caller_view: 'client' }]);
    expect(await forCaller(U.aAdmin, id(109))).toEqual([]);
    expect(await listed(U.aAdmin)).toEqual([ds2]);
    // The markers never change.
    await expect(db.query('UPDATE admin.dataset_privacy SET pseudonymised = true WHERE dataset_id = $1', [id(109)])).rejects.toThrow(/permission denied|never changes/);
    await as(db, null);
    await expect(db.query('UPDATE admin.dataset_privacy SET pseudonymised = true WHERE dataset_id = $1', [id(109)])).rejects.toThrow(/never changes/);
    await expect(db.query('DELETE FROM admin.dataset_privacy WHERE dataset_id = $1', [id(109)])).rejects.toThrow(/not allowed/);
  });
});

describe('0058: a version without pseudonyms is closed to clients on every read path; lab staff keep it', () => {
  // What a person reads of a version and of what hangs from it, with their own token, as the app and Storage do: the
  // dataset row and its manifest (admin.dataset), the deliverables linked to it (admin.deliverable, so the deliverable
  // download route, which reads row and object with the user's token), and the objects in admin-files (Storage).
  async function reads(user, ds, deliverable, names) {
    await as(db, user);
    const out = {
      dataset: (await db.query('SELECT id FROM admin.dataset WHERE id = $1', [ds])).rows.length,
      manifest: (await db.query('SELECT sha256, analysis_sha256, companion_sha256, storage_path FROM admin.dataset WHERE order_id = (SELECT order_id FROM admin.deliverable WHERE id = $1) AND id = $2', [deliverable, ds])).rows.length,
      listed: (await db.query('SELECT id FROM admin.dataset WHERE id = $1 AND status = ANY($2)', [ds, ['released', 'superseded', 'withdrawn']])).rows.length,
      deliverable: (await db.query('SELECT id FROM admin.deliverable WHERE id = $1', [deliverable])).rows.length,
      objects: (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' AND name = ANY($1) ORDER BY name", [names])).rows.length,
    };
    await as(db, null);
    return out;
  }
  const deliverablePath = async (dv) => (await as(db, null), (await db.query('SELECT storage_path FROM admin.deliverable WHERE id = $1', [dv])).rows[0].storage_path);

  test('a database seeded before 0058, then migrated: clients read nothing of the legacy dataset, its manifest, its deliverable or their objects; staff read all', async () => {
    db = await freshDb({ before: '0058' });
    await seedAll(db);
    // The stored objects of each client's legacy order dataset and of its visible deliverable (k13), real bytes.
    const legacy = {};
    for (const [k, c] of [[1, C.A], [2, C.B]]) {
      const ds = id(k * 100 + 9), dv = id(k * 100 + 13);
      const names = [`${c}/ORD00${k}/datasets/${'b'.repeat(64)}/dataset-v1.xlsx`, await deliverablePath(dv)];
      for (const name of names) await storeObject(db, name, Buffer.from(`synthetic legacy object ${name}`));
      legacy[k] = { ds, dv, names };
    }
    // Before 0058, the client read them (the leak 0058 closes).
    expect(await reads(U.aAdmin, legacy[1].ds, legacy[1].dv, legacy[1].names)).toMatchObject({ dataset: 1, deliverable: 1, objects: 1 });
    await applyMigrations(db, '0058');
    const none = { dataset: 0, manifest: 0, listed: 0, deliverable: 0, objects: 0 };
    for (const u of [U.aAdmin, U.aReq, U.aView, U.both]) expect(await reads(u, legacy[1].ds, legacy[1].dv, legacy[1].names), u).toEqual(none);
    for (const u of [U.bReq, U.both]) expect(await reads(u, legacy[2].ds, legacy[2].dv, legacy[2].names), u).toEqual(none);
    for (const u of [U.owner, U.admin, U.operator]) {
      for (const k of [1, 2]) expect(await reads(u, legacy[k].ds, legacy[k].dv, legacy[k].names), `${u} ${k}`).toEqual({ dataset: 1, manifest: 1, listed: 1, deliverable: 1, objects: 2 });
    }

    // A pseudonymised version of the same order (v2, released) and a deliverable linked to it: the client reads both and
    // its object; still nothing of v1. A deliverable linked to no version (a report) stays as the lab shared it.
    await as(db, null);
    const o = await acceptedOrder((await db.query('SELECT id, code FROM admin."order" WHERE id = $1', [id(101)])).rows[0]);
    await recordChecked(db, { order: o.id, version: 2, sha256: M.sha256, analysis: M.analysis, companion: M.companion });
    const ds2 = await build(o, 2);
    await as(db, U.owner); await db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [ds2]);
    await as(db, U.admin); await db.query("SELECT admin.sign_dataset($1, 'approved', null)", [ds2]);
    await db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [ds2]);
    await as(db, null);
    const add = async (n, dataset) => {
      const name = `${C.A}/ORD001/deliverables/${sha256Of(Buffer.from(`deliverable ${n}`))}/report-${n}.pdf`;
      // 0059: a file on a version is confirmed by a lab writer (no patient codes) before the client reads it.
      await db.query(`INSERT INTO admin.deliverable(id, client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by, confirmed_by, confirmed_at)
        VALUES ($1, $2, $3, $4, 'Synthetic report', 'report', $5, 'application/pdf', 10, $6, $7, true, $8, CASE WHEN $4::uuid IS NULL THEN NULL ELSE $8::uuid END, CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END)`, [id(n), C.A, id(101), dataset, `report-${n}.pdf`, sha256Of(Buffer.from(`deliverable ${n}`)), name, U.operator]);
      await storeObject(db, name, Buffer.from(`deliverable ${n}`));
      return name;
    };
    const linked = await add(7001, ds2), unlinked = await add(7002, null);
    expect(await reads(U.aAdmin, ds2, id(7001), [linked, pathsOf(o, M).full])).toEqual({ dataset: 1, manifest: 1, listed: 1, deliverable: 1, objects: 0 }); // 0063: rows only; the route serves bytes
    expect(await reads(U.aAdmin, legacy[1].ds, id(7002), [unlinked])).toEqual({ dataset: 0, manifest: 0, listed: 0, deliverable: 1, objects: 0 });
    expect(await reads(U.aAdmin, legacy[1].ds, legacy[1].dv, legacy[1].names)).toEqual(none);
    // Client B learns nothing of client A's new version.
    expect(await reads(U.bReq, ds2, id(7001), [linked])).toEqual(none);
  });
});

describe('0058: replay-safe', () => {
  test('applied twice more, it changes no row, no policy, no trigger, and every assignment and marker stays', async () => {
    db = await freshDb();
    await as(db, U.operator);
    await db.query("SELECT admin.assign_client_pseudonyms($1, '{}'::uuid[], '{}'::text[], ARRAY['syn-replay-1', 'syn-replay-2'])", [C.A]);
    await as(db, null);
    const snapshot = async () => ({
      pseudonyms: (await db.query('SELECT id, client_id, patient_id, term_key, number, pseudonym FROM admin.client_pseudonym ORDER BY id')).rows,
      checked: (await db.query('SELECT id, sha256 FROM admin.checked_workbook ORDER BY id')).rows,
      privacy: (await db.query('SELECT id, dataset_id, study_dataset_id, pseudonymised FROM admin.dataset_privacy ORDER BY id')).rows,
      policies: (await db.query("SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'admin' AND tablename IN ('client_pseudonym', 'checked_workbook', 'dataset_privacy') ORDER BY 1, 2")).rows,
      triggers: (await db.query("SELECT tgrelid::regclass::text AS t, tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('admin.client_pseudonym'::regclass, 'admin.checked_workbook'::regclass, 'admin.dataset_privacy'::regclass) ORDER BY 1, 2")).rows,
    });
    const before = await snapshot();
    expect(before.pseudonyms).toHaveLength(6);
    expect(before.privacy.every((r) => r.pseudonymised)).toBe(true);
    await applyMigrations(db, '0058');
    await applyMigrations(db, '0058');
    expect(await snapshot()).toEqual(before);
    // Still working: the same people keep theirs, a new one continues the numbering; the guards still refuse.
    await as(db, U.operator);
    const map = (await db.query("SELECT admin.assign_client_pseudonyms($1, '{}'::uuid[], '{}'::text[], ARRAY['syn-replay-2', 'syn-replay-3']) AS m", [C.A])).rows[0].m;
    expect(map).toEqual({ 'term:syn-replay-2': 'PX-04', 'term:syn-replay-3': 'PX-05' });
    await as(db, null);
    await expect(db.query('UPDATE admin.client_pseudonym SET number = 50 WHERE client_id = $1 AND number = 3', [C.A])).rejects.toThrow(/never changes/);
    await expect(db.query('DELETE FROM admin.client_pseudonym WHERE client_id = $1', [C.A])).rejects.toThrow(/not allowed/);
  });
});
