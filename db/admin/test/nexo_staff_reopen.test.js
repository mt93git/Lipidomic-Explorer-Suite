// 0060_nexo_staff_reopen.sql: the staff read the Nexo API uses to rebuild an EXISTING collaboration project for a person
// the sidecar found to be lab staff (frontends/nexo-api/datasets.R api_dataset_admin(reopen = TRUE), Quick check 2 of
// docs/admin/nexo-client-enable-checklist.md).
// - admin.nexo_dataset_reopen(p_dataset_id, p_actor): nexo_reader only; any version that was ever released (released,
//   superseded, withdrawn; a study version, withdrawn included), only while p_actor is lab staff; 0057's row shape.
// - Every answered read writes one audit_event row (entity 'nexo_staff_reopen'); audit_event stays staff-readable only.
// - Storage: nexo_reader downloads such a retired workbook only within 5 minutes after an audited reopen of it; without
//   one, withdrawal and supersession stay immediate (0009, test/nexo_reader.test.js, untouched).
// Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
const ORDER = id(760);
const D = { superseded: id(761), current: id(762), withdrawn: id(763), built: id(764), unknown: id(799) };
const STUDY = id(121); // the seed's released study version of client A (helpers.js, k21)
const pathOf = (code, digest) => `${C.A}/${code}/datasets/${digest}/dataset-v1.xlsx`;
const DOWNLOAD = 'storage.object.get_authenticated';
let code, studyPath;

// The Nexo API's identity (PostgREST switches to the JWT's role claim, nexo_reader).
async function asNexo() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE nexo_reader');
}
const reopen = async (ds, actor) => {
  await asNexo();
  try { return (await db.query('SELECT * FROM admin.nexo_dataset_reopen($1, $2)', [ds, actor])).rows; } finally { await as(db, null); }
};
const audits = (ds) => db.query("SELECT actor, client_id, entity_id, action FROM admin.audit_event WHERE entity = 'nexo_staff_reopen' AND ($1::uuid IS NULL OR entity_id = $1) ORDER BY id", [ds])
  .then((r) => r.rows);

// One Storage request as nexo_reader (as in nexo_reader.test.js): the names of the admin-files objects it sees.
async function storageAs(operation = DOWNLOAD) {
  await db.exec('RESET ROLE');
  await db.exec('BEGIN');
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', '', true), set_config('storage.operation', $1, true), set_config('role', 'nexo_reader', true)", [operation]);
    return (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' ORDER BY name")).rows.map((r) => r.name);
  } finally {
    await db.exec('COMMIT');
  }
}
// An audited reopen recorded `minutes` ago, as the function writes it (the table is append-only, so a test plants the
// old row instead of moving the clock).
async function plantReopen(ds, actor, minutes) {
  await as(db, null);
  await db.query(`INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action)
    VALUES (now() - make_interval(mins => $3), $2, $4, 'nexo_staff_reopen', $1, 'INSERT')`, [ds, actor, minutes, C.A]);
}

// One order of client A with v1 superseded by v2, v2 released and current, v3 withdrawn, v4 only built, each workbook
// in admin-files; the seed's study version of client A (k21) withdrawn, its workbook in admin-files too.
async function scenario() {
  await as(db, null);
  code = (await db.query("INSERT INTO admin.\"order\"(id, client_id, title) VALUES ($1, $2, 'Nexo reopen synthetic') RETURNING code", [ORDER, C.A])).rows[0].code;
  for (const [ds, version, digit, release] of [[D.superseded, 1, '1', true], [D.current, 2, '2', true], [D.withdrawn, 3, '3', true], [D.built, 4, '4', false]]) {
    await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 100, $8, 50)`, [ds, C.A, ORDER, version, pathOf(code, sha(digit)), sha(digit), sha('9'), sha('7')]);
    await db.query('INSERT INTO storage.objects(bucket_id, name) VALUES ($1, $2)', ['admin-files', pathOf(code, sha(digit))]);
    if (!release) continue;
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, ds, U.owner, U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  }
  studyPath = (await db.query('SELECT storage_path FROM admin.study_dataset WHERE id = $1', [STUDY])).rows[0].storage_path;
  await db.query('INSERT INTO storage.objects(bucket_id, name) VALUES ($1, $2)', ['admin-files', studyPath]);
  await as(db, U.owner);
  await db.query('SELECT admin.supersede_dataset($1, $2)', [D.superseded, D.current]);
  await db.query("SELECT admin.withdraw_dataset($1, 'synthetic: wrong metadata')", [D.withdrawn]);
  await db.query("SELECT admin.withdraw_study_dataset($1, 'synthetic: wrong source')", [STUDY]);
  await as(db, null);
}

describe('0060: admin.nexo_dataset_reopen, the function', () => {
  beforeEach(async () => { db = await freshDb(); });

  test('SECURITY DEFINER, pinned search_path, executable by nexo_reader only, 0057\'s row shape, no UPDATE or DELETE', async () => {
    const f = (await db.query(`SELECT prosecdef, proconfig, proacl::text AS acl, provolatile, prosrc, pg_get_function_result(oid) AS result,
        pg_get_function_identity_arguments(oid) AS args,
        has_function_privilege('nexo_reader', oid, 'EXECUTE') AS nexo, has_function_privilege('authenticated', oid, 'EXECUTE') AS app,
        has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('service_role', oid, 'EXECUTE') AS service
      FROM pg_proc WHERE oid = 'admin.nexo_dataset_reopen(uuid, uuid)'::regprocedure`)).rows[0];
    expect(f.prosecdef).toBe(true);
    expect(f.proconfig.join(',')).toMatch(/^search_path=pg_catalog, ?admin, pg_temp$/);
    expect(f.acl).not.toMatch(/(^|[{,])=X/); // not PUBLIC
    expect({ nexo: f.nexo, app: f.app, anon: f.anon, service: f.service }).toEqual({ nexo: true, app: false, anon: false, service: false });
    expect(f.args).toBe('p_dataset_id uuid, p_actor uuid'); // the names datasets.R posts
    const released = (await db.query("SELECT pg_get_function_result('admin.nexo_dataset(uuid)'::regprocedure) AS r")).rows[0].r;
    expect(f.result).toBe(released);
    expect(f.provolatile).toBe('v'); // it writes its audit row
    expect(f.prosrc).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE)\b/i);
  });

  test('the app role (lab staff and client members alike) and anon cannot call it', async () => {
    for (const u of [U.owner, U.operator, U.aAdmin]) {
      await as(db, u);
      await expect(db.query('SELECT * FROM admin.nexo_dataset_reopen($1, $2)', [id(121), u]), u).rejects.toThrow(/permission denied for function nexo_dataset_reopen/);
    }
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE anon');
    await expect(db.query('SELECT * FROM admin.nexo_dataset_reopen($1, $2)', [id(121), U.owner])).rejects.toThrow(/permission denied/);
    await as(db, null);
    expect(await audits(null)).toEqual([]);
  });

  test('replay-safe: applied twice, the function and the policy are there once, with the same grants', async () => {
    await applyMigrations(db, '0060');
    await applyMigrations(db, '0060');
    expect(await count(db, "SELECT 1 FROM pg_proc WHERE proname = 'nexo_dataset_reopen'")).toBe(1);
    expect(await count(db, "SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND policyname = 'admin_files_nexo_reopen_read'")).toBe(1);
    expect((await db.query("SELECT has_function_privilege('authenticated', 'admin.nexo_dataset_reopen(uuid, uuid)', 'EXECUTE') AS app")).rows[0].app).toBe(false);
  });
});

describe('0060: who gets a row', () => {
  beforeEach(async () => { db = await freshDb(); await scenario(); });

  test('a lab staff actor gets a superseded, a withdrawn, a current and a withdrawn study version, each with one audit row', async () => {
    expect(await reopen(D.superseded, U.owner)).toEqual([{ dataset_id: D.superseded, order_code: code, version: 1,
      storage_path: pathOf(code, sha('1')), sha256: sha('1'), client_id: C.A }]);
    expect(await reopen(D.withdrawn, U.operator)).toEqual([{ dataset_id: D.withdrawn, order_code: code, version: 3,
      storage_path: pathOf(code, sha('3')), sha256: sha('3'), client_id: C.A }]);
    expect(await reopen(D.current, U.admin)).toMatchObject([{ dataset_id: D.current, version: 2, client_id: C.A }]);
    const study = (await db.query('SELECT s.code, sd.version, sd.sha256 FROM admin.study_dataset sd JOIN admin.study s ON s.id = sd.study_id WHERE sd.id = $1', [STUDY])).rows[0];
    expect(await reopen(STUDY, U.operator)).toEqual([{ dataset_id: STUDY, order_code: study.code, version: study.version,
      storage_path: studyPath, sha256: study.sha256, client_id: C.A }]);
    expect(await audits(null)).toEqual([
      { actor: U.owner, client_id: C.A, entity_id: D.superseded, action: 'INSERT' },
      { actor: U.operator, client_id: C.A, entity_id: D.withdrawn, action: 'INSERT' },
      { actor: U.admin, client_id: C.A, entity_id: D.current, action: 'INSERT' },
      { actor: U.operator, client_id: C.A, entity_id: STUDY, action: 'INSERT' },
    ]);
  });

  test('a client member, a lab "member", a lab staff member archived since, an unknown or null actor get nothing and leave no audit row', async () => {
    await db.query("UPDATE admin.lab_staff SET archived_at = now(), archived_reason = 'synthetic: left the lab' WHERE user_id = $1", [U.operator]);
    for (const actor of [U.aAdmin, U.aReq, U.both, U.member, U.operator, id(899), null]) {
      for (const ds of [D.superseded, D.withdrawn, D.current, STUDY]) expect(await reopen(ds, actor), `${actor} ${ds}`).toEqual([]);
    }
    expect(await audits(null)).toEqual([]);
  });

  test('a staff actor gets nothing for a version never released, an unknown or a null id, and no audit row', async () => {
    for (const ds of [D.built, D.unknown, null]) expect(await reopen(ds, U.owner), String(ds)).toEqual([]);
    expect(await audits(null)).toEqual([]);
  });

  test('the audit rows stay staff-readable only: client members see none, nexo_reader cannot read the table', async () => {
    await reopen(D.withdrawn, U.owner);
    await as(db, U.aAdmin);
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'nexo_staff_reopen'")).toBe(0);
    await as(db, U.operator);
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'nexo_staff_reopen'")).toBe(1);
    await asNexo();
    await expect(db.query('SELECT 1 FROM admin.audit_event')).rejects.toThrow(/permission denied/);
    await as(db, null);
  });
});

describe('0060: the retired workbook in Storage', () => {
  beforeEach(async () => { db = await freshDb(); await scenario(); });
  const retired = () => [pathOf(code, sha('1')), pathOf(code, sha('3')), studyPath];

  test('without an audited reopen nexo_reader downloads only the current workbook (0009 unchanged)', async () => {
    expect(await storageAs()).toEqual([pathOf(code, sha('2'))]);
  });

  test('after a staff reopen nexo_reader downloads that retired workbook, and only that one, for the authenticated download only', async () => {
    await reopen(D.withdrawn, U.owner);
    expect(await storageAs()).toEqual([pathOf(code, sha('2')), pathOf(code, sha('3'))].sort());
    for (const op of ['storage.object.sign', 'storage.object.sign_many', 'storage.object.list', 'storage.object.info', '']) expect(await storageAs(op), op).toEqual([]);
    await reopen(STUDY, U.operator);
    expect(await storageAs()).toEqual([pathOf(code, sha('2')), pathOf(code, sha('3')), studyPath].sort());
  });

  test('a refused reopen (client member, unknown actor) opens nothing', async () => {
    await reopen(D.withdrawn, U.aAdmin);
    await reopen(D.superseded, id(899));
    const seen = await storageAs();
    for (const p of retired()) expect(seen, p).not.toContain(p);
  });

  test('the window is 5 minutes: a reopen 4 minutes ago opens the workbook, 6 minutes ago does not', async () => {
    await plantReopen(D.superseded, U.owner, 4);
    await plantReopen(D.withdrawn, U.owner, 6);
    const seen = await storageAs();
    expect(seen).toContain(pathOf(code, sha('1')));
    expect(seen).not.toContain(pathOf(code, sha('3')));
  });

  test('a reopen whose actor is no longer lab staff opens nothing', async () => {
    await reopen(D.withdrawn, U.operator);
    await as(db, null);
    await db.query("UPDATE admin.lab_staff SET archived_at = now(), archived_reason = 'synthetic: left the lab' WHERE user_id = $1", [U.operator]);
    expect(await storageAs()).not.toContain(pathOf(code, sha('3')));
  });

  test('the app role still reads no retired workbook through the reopen (the policy is nexo_reader\'s only)', async () => {
    await reopen(D.withdrawn, U.owner);
    await as(db, U.aAdmin);
    await db.exec('BEGIN');
    try {
      await db.query("SELECT set_config('storage.operation', $1, true)", [DOWNLOAD]);
      expect(await count(db, 'SELECT 1 FROM storage.objects WHERE name = $1', [pathOf(code, sha('3'))])).toBe(0);
    } finally { await db.exec('COMMIT'); }
    await as(db, null);
  });
});
