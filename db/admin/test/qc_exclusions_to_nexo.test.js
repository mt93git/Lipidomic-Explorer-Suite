// W4c (risk 25): the signers of a dataset version reach Nexo (0079_qc_exclusions_to_nexo.sql). admin.nexo_dataset_signers
// answers the live signatures (name, role, when) of a version only to a caller admin.nexo_dataset_for_caller answers for
// that version (lab staff; an active member of the version's client with Nexo on; pseudonymised versions only for a
// client); anyone else, and an unsigned version, get no row. Synthetic data only.
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { freshDb, as, id, U, C, setNexoAccess, markPrivacy } from './helpers.js';

let db;
afterEach(async () => { await db?.close(); });

const sha = (c) => c.repeat(64);
const ORDER = id(780);
const D = { signed: id(781), unsigned: id(782), built: id(783), plain: id(784) };
const signers = (ds) => db.query('SELECT * FROM admin.nexo_dataset_signers($1)', [ds]).then((r) => r.rows);
// signed_at is the signing moment (the table's trigger sets it): the names and roles in signing order, and each time read.
const shown = (rows) => rows.map((x) => ({ display_name: x.display_name, role: x.role, at: x.signed_at instanceof Date && !Number.isNaN(x.signed_at.getTime()) }));

async function scenario() {
  await as(db, null);
  const code = (await db.query("INSERT INTO admin.\"order\"(id, client_id, title) VALUES ($1, $2, 'Signers synthetic') RETURNING code", [ORDER, C.A])).rows[0].code;
  for (const [ds, version, digit, status, pseudonymised] of [[D.signed, 1, '1', 'released', true], [D.unsigned, 2, '2', 'released', true], [D.built, 3, '3', 'built', true], [D.plain, 4, '4', 'released', false]]) {
    await db.query(`INSERT INTO admin.dataset(id, client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 100, $8, 50)`, [ds, C.A, ORDER, version, `${C.A}/${code}/datasets/${sha(digit)}/dataset-v${version}.xlsx`, sha(digit), sha('9'), sha('7')]);
    await markPrivacy(db, { dataset: ds, pseudonymised });
    if (ds === D.unsigned) {
      // A version with no signature row at all (as a published study version): release_dataset would refuse it, so the
      // fixture writes the status with triggers off.
      await db.exec("SET session_replication_role = replica");
      await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
      await db.exec("SET session_replication_role = origin");
      continue;
    }
    // One signature per statement, in this order: prepared (owner), reviewed (operator), approved (admin, with a note).
    for (const [user, role, note] of [[U.owner, 'prepared', null], [U.operator, 'reviewed', null], [U.admin, 'approved', 'synthetic note']]) {
      await db.query('INSERT INTO admin.signature(client_id, dataset_id, user_id, role, note) VALUES ($1, $2, $3, $4, $5)', [C.A, ds, user, role, note]);
    }
    // The operator's signature is retracted before the release: it is no longer a signature of the version.
    await db.query("UPDATE admin.signature SET archived_at = now(), archived_reason = 'synthetic: retracted' WHERE dataset_id = $1 AND user_id = $2", [ds, U.operator]);
    if (status === 'released') await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  }
  await as(db, null);
}

const expected = [{ display_name: 'owner', role: 'prepared', at: true }, { display_name: 'admin', role: 'approved', at: true }];

describe('0079: admin.nexo_dataset_signers (definition)', () => {
  beforeEach(async () => { db = await freshDb(); });
  test('is SECURITY DEFINER, pins search_path, is stable, answers name/role/time and runs for authenticated only', async () => {
    const f = (await db.query(`SELECT prosecdef, proconfig, proacl::text AS acl, provolatile,
        has_function_privilege('authenticated', oid, 'EXECUTE') AS app, has_function_privilege('anon', oid, 'EXECUTE') AS anon,
        has_function_privilege('nexo_reader', oid, 'EXECUTE') AS nexo, has_function_privilege('service_role', oid, 'EXECUTE') AS service,
        pg_get_function_result(oid) AS result
      FROM pg_proc WHERE oid = 'admin.nexo_dataset_signers(uuid)'::regprocedure`)).rows[0];
    expect(f.prosecdef).toBe(true);
    expect(f.proconfig.join(',')).toMatch(/^search_path=pg_catalog, ?admin(, ?pg_temp)?$/); // 0087 (ASTR16): pg_temp last
    expect(f.acl).not.toMatch(/(^|[{,])=X/); // not PUBLIC
    expect({ app: f.app, anon: f.anon, nexo: f.nexo, service: f.service }).toEqual({ app: true, anon: false, nexo: false, service: false });
    expect(f.provolatile).toBe('s');
    expect(f.result).toBe('TABLE(display_name text, role text, signed_at timestamp with time zone)');
  });
});

describe('0079: admin.nexo_dataset_signers (who reads what)', () => {
  beforeEach(async () => { db = await freshDb(); await scenario(); await setNexoAccess(db, C.A, true); await setNexoAccess(db, C.B, true); });

  test('lab staff and the client\'s members read the live signatures, in signing order, without notes or ids', async () => {
    for (const u of [U.owner, U.operator, U.aAdmin, U.aReq, U.aView]) {
      await as(db, u);
      expect(shown(await signers(D.signed)), u).toEqual(expected);
    }
  });

  test('a released version without signatures answers no row (Nexo shows an empty list)', async () => {
    for (const u of [U.owner, U.aReq]) {
      await as(db, u);
      expect(await signers(D.unsigned), u).toEqual([]);
    }
  });

  test('another client\'s member, a lab member who is not staff, a stranger and a version Nexo does not open answer no row', async () => {
    await as(db, U.bReq);
    expect(await signers(D.signed)).toEqual([]);
    await as(db, U.member);
    expect(await signers(D.signed)).toEqual([]);
    for (const u of [U.owner, U.aReq]) {
      await as(db, u);
      expect(await signers(D.built), u).toEqual([]); // built, not released
      expect(await signers(id(799)), u).toEqual([]);
    }
  });

  test('a client with Nexo off, or a version without pseudonyms, answers its members no row (as nexo_dataset_for_caller)', async () => {
    await setNexoAccess(db, C.A, false);
    await as(db, U.aReq);
    expect(await signers(D.signed)).toEqual([]);
    await setNexoAccess(db, C.A, true);
    await as(db, U.aReq);
    expect(await signers(D.plain)).toEqual([]);
    await as(db, U.owner);
    expect(shown(await signers(D.plain))).toEqual(expected);
  });

  test('a signer without a display name reads as "Lab staff"', async () => {
    await as(db, null);
    await db.query("UPDATE admin.lab_staff SET display_name = '  ' WHERE user_id = $1", [U.owner]);
    await as(db, U.aReq);
    expect((await signers(D.signed))[0]).toMatchObject({ display_name: 'Lab staff', role: 'prepared' });
  });
});
