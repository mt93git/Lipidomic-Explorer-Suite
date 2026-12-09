// 0056: admin.patient and admin.visit are read by lab staff only (owner decision 2026-12-04: a client-zone user does not
// read its client's patients). Their SELECT policies take the predicate of the lab-only tables (visit_comment 0054,
// visit_atlas_exclusion 0055); grants, write paths and SECURITY DEFINER functions are unchanged. Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const CLIENT_USERS = [U.aAdmin, U.aReq, U.aView, U.bReq, U.both];
const STAFF = [U.owner, U.admin, U.operator];
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const ids = async (table) => (await db.query(`SELECT id FROM admin.${table} ORDER BY id`)).rows.map((r) => r.id);
const receive = async (code, day) => (await one("SELECT admin.receive_tube($1, $2, $3, NULL, NULL, ARRAY['behaviour_atlas'], NULL, '2099-03-01') AS tube", [C.A, code, day])).tube;
const registry = async () => {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE atlas_reader');
  const r = (await one('SELECT admin.atlas_expectations() AS r')).r;
  await db.exec('RESET ROLE');
  return r;
};
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
// What each user reads of the two tables.
async function reads(users) {
  const out = {};
  for (const u of users) {
    await as(db, u);
    out[u] = { patient: await ids('patient'), visit: await ids('visit') };
  }
  await as(db, null);
  return out;
}

describe('0056: patients and visits are read by lab staff only', () => {
  test('before 0056 a client member read its own patients and visits; after it reads none, and staff read exactly as before', async () => {
    db = await freshDb({ seed: false, before: '0056' });
    await seedAll(db);
    await as(db, U.operator);
    await receive('P-91', 0); // a tube for the Atlas: a token the registry lists
    const before = await reads([...STAFF, ...CLIENT_USERS, U.member]);
    const registryBefore = await registry();
    // The old rule: each client member reads its own client's rows (the case 0056 removes).
    for (const u of CLIENT_USERS) {
      expect(before[u].patient.length, `patient as ${u}`).toBeGreaterThan(0);
      expect(before[u].visit.length, `visit as ${u}`).toBeGreaterThan(0);
    }
    expect(registryBefore.count).toBeGreaterThan(0);

    // Up to 0078 (0075 to 0077 add admin_exclusion; 0078 adds the key conditions, checked at the end).
    await applyMigrations(db, '0056', '0078');
    const after = await reads([...STAFF, ...CLIENT_USERS, U.member]);
    for (const u of STAFF) expect(after[u], `staff ${u}`).toEqual(before[u]);
    for (const u of CLIENT_USERS) expect(after[u], `client ${u}`).toEqual({ patient: [], visit: [] });
    // A lab "member" is not lab staff (admin.is_lab_staff: owner, admin, operator): none, before and after.
    expect(before[U.member]).toEqual({ patient: [], visit: [] });
    expect(after[U.member]).toEqual({ patient: [], visit: [] });
    // The Atlas reader reads through a SECURITY DEFINER function, not under the caller's RLS: the same registry (0075
    // adds admin_exclusion to every row, null here: no tube with a token is excluded).
    const registryAfter = await registry();
    expect(registryAfter.rows.map(row => row.admin_exclusion)).toEqual(registryBefore.rows.map(() => null));
    expect({ ...registryAfter, rows: registryAfter.rows.map(({ admin_exclusion: _, ...row }) => row) }).toEqual(registryBefore);
    // 0078 adds only the key conditions to the registry rows ([] here) and advances the revision as it installs them.
    await applyMigrations(db, '0078');
    expect(await reads([...STAFF, ...CLIENT_USERS, U.member])).toEqual(after);
    const installed = await registry();
    expect(BigInt(installed.revision)).toBeGreaterThan(BigInt(registryAfter.revision));
    expect({ ...installed, revision: registryAfter.revision }).toEqual({ ...registryAfter, rows: registryAfter.rows.map((row) => ({ ...row, conditions: [] })) });
  });

  test('a client member of the owning client reads no patient and no visit, even filtered by its own client', async () => {
    db = await freshDb();
    for (const [u, mine] of [[U.aAdmin, C.A], [U.aReq, C.A], [U.aView, C.A], [U.bReq, C.B], [U.both, C.A], [U.both, C.B]]) {
      await as(db, u);
      expect((await one('SELECT count(*)::int AS n FROM admin.patient WHERE client_id = $1', [mine])).n, `patient as ${u}`).toBe(0);
      expect((await one('SELECT count(*)::int AS n FROM admin.visit WHERE client_id = $1', [mine])).n, `visit as ${u}`).toBe(0);
      // Its own samples stay readable, with their visit link.
      expect((await one('SELECT count(*)::int AS n FROM admin.sample WHERE client_id = $1 AND visit_id IS NOT NULL', [mine])).n, `sample as ${u}`).toBeGreaterThan(0);
    }
    for (const u of STAFF) {
      await as(db, u);
      expect((await one('SELECT count(DISTINCT client_id)::int AS n FROM admin.patient')).n, `patient as ${u}`).toBe(2);
      expect((await one('SELECT count(DISTINCT client_id)::int AS n FROM admin.visit')).n, `visit as ${u}`).toBe(2);
    }
  });

  test('the two policies are the lab-only predicate; grants are unchanged', async () => {
    db = await freshDb({ seed: false });
    const policies = (await db.query(`SELECT tablename, policyname, cmd, roles::text[] AS roles, qual, with_check FROM pg_policies
      WHERE schemaname = 'admin' AND tablename IN ('patient', 'visit', 'visit_comment', 'visit_atlas_exclusion') ORDER BY tablename`)).rows;
    const labOnly = policies.find((p) => p.tablename === 'visit_comment').qual;
    expect(policies.find((p) => p.tablename === 'visit_atlas_exclusion').qual).toBe(labOnly);
    expect(policies.filter((p) => ['patient', 'visit'].includes(p.tablename))).toEqual([
      { tablename: 'patient', policyname: 'patient_read', cmd: 'SELECT', roles: ['authenticated'], qual: labOnly, with_check: null },
      { tablename: 'visit', policyname: 'visit_read', cmd: 'SELECT', roles: ['authenticated'], qual: labOnly, with_check: null },
    ]);
    const grants = (await db.query(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
      WHERE table_schema = 'admin' AND table_name IN ('patient', 'visit') AND grantee <> 'postgres' ORDER BY 1, 2, 3`)).rows;
    expect(grants).toEqual([
      { table_name: 'patient', grantee: 'authenticated', privilege_type: 'SELECT' },
      { table_name: 'visit', grantee: 'authenticated', privilege_type: 'SELECT' },
    ]);
  });

  test('receive_tube and the clinical workbook sync still write patients and visits', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await receive('P-92', 3);
    expect(tube).toMatchObject({ patient_created: true });
    expect(await one('SELECT code FROM admin.patient WHERE id = $1', [tube.patient_id])).toEqual({ code: 'P-92' });
    expect(await one('SELECT day FROM admin.visit WHERE id = $1', [tube.visit_id])).toEqual({ day: 3 });

    await asService();
    const sha = 'a'.repeat(64);
    expect((await one('SELECT admin.note_clinical_sync($1, $2) AS r', [C.A, sha])).r).toBe(true);
    expect((await one('SELECT admin.sync_clinical_workbook($1, $2, $3) AS r', [C.A, JSON.stringify([{ patient: 'SYN-001', age: 41 }]), sha])).r)
      .toMatchObject({ unchanged: false, patients_updated: 1 });

    await as(db, U.aAdmin); // the client's own admin still sees neither the new patient nor its visit
    expect((await one('SELECT count(*)::int AS n FROM admin.patient WHERE id = $1', [tube.patient_id])).n).toBe(0);
    expect((await one('SELECT count(*)::int AS n FROM admin.visit WHERE id = $1', [tube.visit_id])).n).toBe(0);
  });
});
