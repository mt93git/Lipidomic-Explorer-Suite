// 0075: the bridge and privacy (campaign "sample sync risks", batch W3). Risk 5: an exclusion made in the Admin reaches
// the Atlas as a warning (admin_exclusion, bridge contract v1.8) and bumps the registry revision. Risk 31: the audit
// trail keeps which clinical fields of a patient changed, never their values. Risk 32: notification addresses older
// than 12 months are pseudonymised, through one narrow exception in the append-only rule. Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const date = '2099-03-01';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const receive = async (code, day, client = C.A) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS tube', [client, code, day, ['behaviour_atlas'], date])).tube;
const exclude = (visit, reason, note) => one('SELECT admin.set_visit_atlas_exclusion($1, true, $2, $3) AS saved', [visit, reason, note]).then(r => r.saved);
// 0077 (ASTR1): showing the note to the Atlas is the five-argument call's explicit choice.
const excludeForAtlas = (visit, reason, note) => one('SELECT admin.set_visit_atlas_exclusion($1, true, $2, $3, true) AS saved', [visit, reason, note]).then(r => r.saved);
const include = (visit, note) => one('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2) AS saved', [visit, note]).then(r => r.saved);
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS registry')).registry; };
const rowOf = (answer, token) => answer.rows.find(row => row.token === token);
const ROW_KEYS = ['admin_exclusion', 'issue', 'label', 'reason', 'received_on', 'state', 'token'];
// Every migration applied: 0078 (behaviour datasets, contract 1.7) adds the key conditions on top of W3's rows.
const FULL_ROW_KEYS = [...ROW_KEYS, 'conditions'].sort();
// The Atlas's own check of excluded_at (readAdminExclusion in its app/lib/core/registry.ts).
const ATLAS_ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const markTime = async (visit, seq) => { await as(db, null); return (await one('SELECT created_at FROM admin.visit_atlas_exclusion WHERE visit_id = $1 AND seq = $2', [visit, seq])).created_at; };
const tx = async (fn) => { await db.exec('BEGIN'); try { await fn(); await db.exec('COMMIT'); } catch (e) { await db.exec('ROLLBACK'); throw e; } };

// ---------------------------------------------------------------- risk 5

describe('risk 5: the exclusion reaches the Atlas as a warning', () => {
  test('admin_exclusion is null without an active exclusion and {reason, note, excluded_at} with one; the state stays expected', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await receive('P-61', 2);
    const plain = await receive('P-62', 1);
    let answer = await registry();
    for (const row of answer.rows) expect(Object.keys(row).sort()).toEqual(FULL_ROW_KEYS);
    expect(rowOf(answer, tube.tube_token)).toMatchObject({ state: 'expected', reason: null, admin_exclusion: null });

    await as(db, U.operator);
    await excludeForAtlas(tube.visit_id, 'sample_not_usable', 'Clotted on arrival, no cells');
    answer = await registry();
    const row = rowOf(answer, tube.tube_token);
    expect(Object.keys(row).sort()).toEqual(FULL_ROW_KEYS);
    expect(row).toMatchObject({ state: 'expected', reason: null });
    expect(Object.keys(row.admin_exclusion).sort()).toEqual(['excluded_at', 'note', 'reason']);
    expect(row.admin_exclusion).toMatchObject({ reason: 'sample_not_usable', note: 'Clotted on arrival, no cells' });
    expect(row.admin_exclusion.excluded_at).toMatch(ATLAS_ISO_TIME);
    expect(row.admin_exclusion.excluded_at).toMatch(/Z$/);
    expect(Date.parse(row.admin_exclusion.excluded_at)).toBe((await markTime(tube.visit_id, 1)).getTime());
    // The other tube is untouched.
    expect(rowOf(answer, plain.tube_token).admin_exclusion).toBeNull();

    // Included again: null; excluded again later: the new mark's reason, note and time.
    await as(db, U.admin);
    await include(tube.visit_id, 'Second look: the cells are fine');
    expect(rowOf(await registry(), tube.tube_token)).toMatchObject({ state: 'expected', reason: null, admin_exclusion: null });
    await as(db, U.operator);
    await excludeForAtlas(tube.visit_id, 'other', 'Synthetic other reason');
    const again = rowOf(await registry(), tube.tube_token).admin_exclusion;
    expect(again).toMatchObject({ reason: 'other', note: 'Synthetic other reason' });
    expect(Date.parse(again.excluded_at)).toBe((await markTime(tube.visit_id, 3)).getTime());
  });

  test('a withdrawn tube keeps its state and reason and still carries its exclusion', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await receive('P-63', 2);
    await exclude(tube.visit_id, 'withdrawn', 'Participant withdrew consent');
    await as(db, null);
    await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = (SELECT patient_id FROM admin.visit WHERE id = $1)", [tube.visit_id]);
    expect(rowOf(await registry(), tube.tube_token)).toMatchObject({ state: 'withdrawn', reason: 'archived', admin_exclusion: { reason: 'withdrawn' } });
  });

  test('every new mark bumps the revision at commit; a refused mark does not', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await receive('P-64', 2);
    const r0 = (await registry()).revision;
    await as(db, U.operator);
    await exclude(tube.visit_id, 'other', 'Synthetic exclusion note');
    const r1 = (await registry()).revision;
    expect(r1).toBeGreaterThan(r0);
    await as(db, U.operator);
    await expect(exclude(tube.visit_id, 'other', 'Synthetic exclusion note')).rejects.toMatchObject({ code: '55000' });
    expect((await registry()).revision).toBe(r1);
    await as(db, U.operator);
    await include(tube.visit_id, 'Synthetic inclusion note');
    const r2 = (await registry()).revision;
    expect(r2).toBeGreaterThan(r1);
    // At commit, as every other input of the answer: inside the transaction the revision has not moved yet.
    await as(db, U.operator);
    await tx(async () => {
      await exclude(tube.visit_id, 'other', 'Synthetic exclusion note');
      expect(Number((await one('SELECT admin.atlas_registry_revision_now() AS r')).r)).toBe(r2);
    });
    expect((await registry()).revision).toBeGreaterThan(r2);
    // The trigger is deferred and fires on INSERT only (the table is append-only).
    const trigger = await one(`SELECT tgdeferrable, tginitdeferred, tgtype FROM pg_trigger
                                WHERE tgrelid = 'admin.visit_atlas_exclusion'::regclass AND tgname = 'bump_atlas_registry_revision'`);
    expect(trigger).toMatchObject({ tgdeferrable: true, tginitdeferred: true });
  });

  test('0075 on existing data: the same rows key for key plus admin_exclusion, and the revision moves once for the existing exclusion', async () => {
    db = await freshDb({ before: '0075' });
    await seedAll(db);
    await as(db, U.operator);
    const excluded = await receive('P-65', 2);
    const plain = await receive('P-66', 3);
    await exclude(excluded.visit_id, 'wrong_tube_or_label', 'Label of another draw');
    const before = await registry();
    expect(before.count).toBeGreaterThanOrEqual(2);
    await as(db, null);
    await applyMigrations(db, '0075', '0078'); // W3's files only (0078 adds conditions and moves the revision on its own)
    const after = await registry();
    expect(after.count).toBe(before.count);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.rows.map(({ admin_exclusion: _, ...rest }) => rest)).toEqual(before.rows);
    for (const row of after.rows) expect(Object.keys(row).sort()).toEqual(ROW_KEYS);
    // 0076 (ASTR1): a note written before the fix was the lab's own; the Atlas gets the reason and the time, not the note.
    expect(rowOf(after, excluded.tube_token).admin_exclusion).toMatchObject({ reason: 'wrong_tube_or_label', note: null });
    expect(rowOf(after, plain.tube_token).admin_exclusion).toBeNull();
    // Running it twice is harmless.
    await applyMigrations(db, '0075', '0078');
    expect((await registry()).rows).toEqual(after.rows);
  });

  test('0075 without an excluded tube does not move the revision', async () => {
    db = await freshDb({ before: '0075' });
    await seedAll(db);
    await as(db, U.operator);
    await receive('P-67', 2);
    const before = await registry();
    await applyMigrations(db, '0075', '0078'); // W3's files only (0078 adds conditions and moves the revision on its own)
    expect((await registry()).revision).toBe(before.revision);
  });

  test('the function keeps its definer, search_path and grants; the current revision is for lab staff only', async () => {
    db = await freshDb();
    const fn = await one(`SELECT p.prosecdef, p.proconfig, p.provolatile,
        has_function_privilege('atlas_reader', p.oid, 'EXECUTE') AS reader, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
      FROM pg_proc p WHERE p.oid = 'admin.atlas_expectations()'::regprocedure`);
    expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'], provolatile: 's', reader: true, app: false, anon: false, service: false });
    const now = await one(`SELECT p.prosecdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('atlas_reader', p.oid, 'EXECUTE') AS reader
      FROM pg_proc p WHERE p.oid = 'admin.atlas_registry_revision_now()'::regprocedure`);
    expect(now).toEqual({ prosecdef: true, app: true, anon: false, reader: false });
    const current = (await registry()).revision;
    for (const user of [U.owner, U.admin, U.operator]) {
      await as(db, user);
      expect(Number((await one('SELECT admin.atlas_registry_revision_now() AS r')).r), user).toBe(current);
    }
    for (const user of [U.member, U.aAdmin, U.aReq, U.bReq]) {
      await as(db, user);
      await expect(one('SELECT admin.atlas_registry_revision_now()'), user).rejects.toMatchObject({ code: '42501' });
    }
  });
});

// ---------------------------------------------------------------- risk 31

const CLINICAL = ['age', 'care_level', 'days_to_discharge', 'diagnosis', 'died_in_hospital', 'disease_category', 'hospitalized', 'sex'];
const patientAudits = async (patient) => {
  await as(db, null);
  return (await db.query("SELECT id, action, before, after FROM admin.audit_event WHERE entity = 'patient' AND entity_id = $1 ORDER BY id", [patient])).rows;
};

describe('risk 31: the audit keeps which clinical fields changed, never their values', () => {
  test('a clinical fill is audited with the field names only, before and after; non-clinical columns as before', async () => {
    db = await freshDb();
    const patient = id(116);
    await as(db, null);
    const [first] = await patientAudits(patient);
    // The seeded INSERT (after 0075): no clinical key, and the names of the clinical fields set (none).
    for (const key of CLINICAL) expect(first.after, key).not.toHaveProperty(key);
    expect(first.after.redacted_fields_changed).toEqual([]);

    await db.query(`UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Zeta', age = 47, sex = 'female', hospitalized = true,
                    care_level = 'Synthetic ward Omega' WHERE id = $1`, [patient]);
    let rows = await patientAudits(patient);
    let last = rows.at(-1);
    expect(last.action).toBe('UPDATE');
    for (const key of CLINICAL) {
      expect(last.before, key).not.toHaveProperty(key);
      expect(last.after, key).not.toHaveProperty(key);
    }
    expect(last.after.redacted_fields_changed).toEqual(['age', 'care_level', 'diagnosis', 'hospitalized', 'sex']);
    expect(last.before).not.toHaveProperty('redacted_fields_changed');
    // Every other column is there, with its value, before and after.
    const row = (await one('SELECT to_jsonb(p) AS j FROM admin.patient p WHERE id = $1', [patient])).j;
    const expected = Object.fromEntries(Object.entries(row).filter(([key]) => !CLINICAL.includes(key)));
    expect({ ...last.after, redacted_fields_changed: undefined }).toEqual({ ...expected, redacted_fields_changed: undefined });
    expect(Object.keys(last.before).sort()).toEqual(Object.keys(expected).sort());

    // A change of a non-clinical column only: no clinical name, the change itself as before.
    await db.query("UPDATE admin.patient SET code = 'SYN-091' WHERE id = $1", [patient]);
    last = (await patientAudits(patient)).at(-1);
    expect(last.after.redacted_fields_changed).toEqual([]);
    expect([last.before.code, last.after.code]).toEqual(['SYN-001', 'SYN-091']);

    // A clinical value cleared counts as a change; a new patient lists the fields it was created with.
    await db.query('UPDATE admin.patient SET age = NULL WHERE id = $1', [patient]);
    expect((await patientAudits(patient)).at(-1).after.redacted_fields_changed).toEqual(['age']);
    const created = (await one(`INSERT INTO admin.patient (client_id, code, diagnosis, days_to_discharge) VALUES ($1, 'SYN-092', 'Synthetic diagnosis Eta', 12) RETURNING id`, [C.A])).id;
    rows = await patientAudits(created);
    expect(rows).toHaveLength(1);
    expect(rows[0].after.redacted_fields_changed).toEqual(['days_to_discharge', 'diagnosis']);

    // No audit row holds a clinical value written after 0075.
    const leaks = await one(`SELECT count(*)::int AS n FROM admin.audit_event
                              WHERE after::text ~ '(Zeta|Omega|Eta)' OR before::text ~ '(Zeta|Omega|Eta)'`);
    expect(leaks.n).toBe(0);
  });

  test('other tables keep the whole row in their audit', async () => {
    db = await freshDb();
    await as(db, U.operator);
    await db.query("UPDATE admin.\"order\" SET title = 'Renamed synthetic order' WHERE id = $1", [id(101)]);
    await as(db, null);
    const audit = await one("SELECT before, after FROM admin.audit_event WHERE entity = 'order' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [id(101)]);
    const row = (await one('SELECT to_jsonb(o) AS j FROM admin."order" o WHERE id = $1', [id(101)])).j;
    expect(audit.after).toEqual(row);
    expect(audit.before).toEqual({ ...row, title: 'Synthetic order' });
    // No audited table but patient has a redaction today.
    const named = (await db.query('SELECT DISTINCT table_name FROM admin.audit_redaction')).rows.map(r => r.table_name);
    expect(named).toEqual(['patient']);
    expect((await db.query("SELECT column_name FROM admin.audit_redaction WHERE table_name = 'patient' ORDER BY 1")).rows.map(r => r.column_name)).toEqual(CLINICAL);
  });

  test('existing audit rows are left as they are; how many held clinical values is counted', async () => {
    db = await freshDb({ before: '0075' });
    await seedAll(db);
    await as(db, null);
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Kappa', age = 52 WHERE id = $1", [id(116)]);
    await db.query("UPDATE admin.patient SET sex = 'male' WHERE id = $1", [id(216)]);
    const snapshot = async () => (await db.query('SELECT id, before, after FROM admin.audit_event ORDER BY id')).rows;
    // ASTR11: a row holds a clinical value when one of the clinical keys is there with a value other than JSON null.
    const clinicalRows = `SELECT count(*)::int AS n FROM admin.audit_event e WHERE e.entity = 'patient'
                           AND EXISTS (SELECT FROM unnest($1::text[]) AS k
                                        WHERE coalesce(e.after -> k, 'null'::jsonb) <> 'null'::jsonb
                                           OR coalesce(e.before -> k, 'null'::jsonb) <> 'null'::jsonb)`;
    const before = await snapshot();
    const held = (await one(clinicalRows, [CLINICAL])).n;
    // The seed's two patients (INSERT) carry the clinical keys with null values only; the two updates above hold values.
    expect(held).toBe(2);
    await applyMigrations(db, '0075');
    const after = await snapshot();
    expect(after.slice(0, before.length)).toEqual(before);
    expect((await one(clinicalRows, [CLINICAL])).n).toBe(held + 0);
    console.info(`[0075] patient audit rows holding clinical values before the migration (synthetic test database): ${held}`);
  });

  test('admin.audit_redaction: lab-only, names only real columns, never changed; a new row redacts without a new record_audit', async () => {
    db = await freshDb();
    await as(db, null);
    await expect(db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('patient', 'no_such_column')")).rejects.toMatchObject({ code: '42703' });
    await expect(db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('no_such_table', 'code')")).rejects.toMatchObject({ code: '42703' });
    await expect(db.query("UPDATE admin.audit_redaction SET column_name = 'code' WHERE column_name = 'age'")).rejects.toThrow(/never changed/);
    await expect(db.query("DELETE FROM admin.audit_redaction WHERE column_name = 'age'")).rejects.toThrow(/not allowed/);
    // Another change names a private column of another table: its audit leaves the value out from then on.
    const body = (await one("SELECT md5(prosrc) AS h FROM pg_proc WHERE oid = 'admin.record_audit()'::regprocedure")).h;
    // 0077 (ASTR6): that change also names the pair in admin.audit_redaction_allowed (only private values are hidden).
    const { src } = await one("SELECT prosrc AS src FROM pg_proc WHERE oid = 'admin.audit_redaction_allowed(text, text)'::regprocedure");
    await db.exec(`CREATE OR REPLACE FUNCTION admin.audit_redaction_allowed(p_table text, p_column text) RETURNS boolean LANGUAGE sql IMMUTABLE
      SET search_path = pg_catalog, admin, pg_temp AS $f$ SELECT (p_table = 'visit' AND p_column = 'label') OR (${src.trim()}) $f$`);
    await db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('visit', 'label')");
    await db.query("UPDATE admin.visit SET label = 'Synthetic private label' WHERE id = $1", [id(117)]);
    const audit = await one("SELECT before, after FROM admin.audit_event WHERE entity = 'visit' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [id(117)]);
    expect(audit.after).not.toHaveProperty('label');
    expect(audit.before).not.toHaveProperty('label');
    expect(audit.after.redacted_fields_changed).toEqual(['label']);
    expect((await one("SELECT md5(prosrc) AS h FROM pg_proc WHERE oid = 'admin.record_audit()'::regprocedure")).h).toBe(body);
    // Its own changes are audited (who named which column).
    expect((await one("SELECT count(*)::int AS n FROM admin.audit_event WHERE entity = 'audit_redaction' AND after ->> 'column_name' = 'label'")).n).toBe(1);
    // Lab staff read it; a client member reads nothing; nobody writes it through the API.
    await as(db, U.operator);
    expect((await db.query('SELECT 1 FROM admin.audit_redaction')).rows.length).toBe(9);
    await expect(db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('patient', 'code')")).rejects.toThrow(/permission denied/);
    for (const user of [U.aAdmin, U.aReq, U.member]) {
      await as(db, user);
      expect((await db.query('SELECT 1 FROM admin.audit_redaction')).rows, user).toEqual([]);
    }
    await as(db, null);
    const grants = (await db.query(`SELECT grantee, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'admin' AND table_name = 'audit_redaction' AND grantee IN ('authenticated', 'anon', 'service_role', 'PUBLIC') ORDER BY 1, 2`)).rows;
    expect(grants).toEqual([{ grantee: 'authenticated', privilege_type: 'SELECT' }]);
    const fn = await one(`SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'admin.record_audit()'::regprocedure`);
    expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'] });
    // 0003's search_path has no pg_temp, so a caller's temporary type named like a built-in one would come first: every
    // type of the new body is written with its schema, and the audit still works under such a shadow (the two types of
    // atlas_bridge.test.js R5; a temporary uuid would break the test stub's auth.uid() itself).
    await db.exec("CREATE TYPE pg_temp.jsonb AS ENUM ('shadow'); CREATE TYPE pg_temp.text AS ENUM ('shadow')");
    await db.query("UPDATE admin.patient SET age = 33 WHERE id = $1", [id(216)]);
    // An instrument (audited by record_audit): since 0072 an order's BEFORE UPDATE trigger recomputes its generated code
    // through admin.pad3 (0001), whose own search_path a temporary text type shadows; that is pad3's, not the audit's.
    await db.query("UPDATE admin.instrument SET model = 'Shadowed synthetic model' WHERE id = $1", [id(500)]);
    await db.exec('DROP TYPE pg_temp.jsonb; DROP TYPE pg_temp.text');
    expect((await one("SELECT after -> 'redacted_fields_changed' AS f FROM admin.audit_event WHERE entity = 'patient' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [id(216)])).f).toEqual(['age']);
    expect((await one("SELECT after ->> 'model' AS t FROM admin.audit_event WHERE entity = 'instrument' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [id(500)])).t).toBe('Shadowed synthetic model');
  });
});

// ---------------------------------------------------------------- risk 32

const PSEUDONYM = /^pseudonym:[0-9a-f]{16}$/;
async function asRole(role) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec(`SET ROLE ${role}`);
}
const logs = async () => { await as(db, null); return (await db.query('SELECT to_jsonb(l) AS j FROM admin.notification_log l ORDER BY id')).rows.map(r => r.j); };
const pseudonymise = async () => { await asRole('service_role'); const n = (await one('SELECT admin.pseudonymise_notification_addresses() AS n')).n; await as(db, null); return n; };

describe('risk 32: notification addresses older than 12 months are pseudonymised', () => {
  async function seedLog() {
    db = await freshDb();
    await as(db, null);
    const rows = [
      [id(1001), "now() - interval '13 months'", 'Old.Person@Example.test'],
      [id(1002), "now() - interval '2 years'", '  old.person@example.test '],
      [id(1003), "now() - interval '400 days'", 'another@example.test'],
      [id(1004), "now() - interval '11 months'", 'recent@example.test'],
      [id(1005), 'now()', 'today@example.test'],
    ];
    for (const [rowId, at, email] of rows) {
      await db.query(`INSERT INTO admin.notification_log (id, created_at, kind, user_id, email, subject, status, reference)
                      VALUES ($1, ${at}, 'request_answered', $2, $3, 'Your order request ORD001 was accepted', 'sent', 'ORD001')`, [rowId, U.aReq, email]);
    }
  }

  test('only old rows change, only their address, to a stable pseudonym; a second run changes nothing', async () => {
    await seedLog();
    const before = await logs();
    expect(await pseudonymise()).toBe(3);
    const after = await logs();
    const byId = (list) => Object.fromEntries(list.map(row => [row.id, row]));
    const b = byId(before), a = byId(after);
    for (const key of Object.keys(b)) {
      const { email: oldEmail, ...rest } = b[key];
      const { email: newEmail, ...restAfter } = a[key];
      expect(restAfter, key).toEqual(rest);
      if ([id(1001), id(1002), id(1003)].includes(key)) expect(newEmail, key).toMatch(PSEUDONYM);
      else expect(newEmail, key).toBe(oldEmail);
    }
    // The same address (any case, any surrounding space) gives the same pseudonym; another address another one.
    expect(a[id(1001)].email).toBe(a[id(1002)].email);
    expect(a[id(1003)].email).not.toBe(a[id(1001)].email);
    // No old address is left anywhere in the log.
    expect(JSON.stringify(after)).not.toMatch(/old\.person|another@/i);
    expect(await pseudonymise()).toBe(0);
    expect(await logs()).toEqual(after);
  });

  test('the append-only rule still refuses every other change, from anyone, even of an old row', async () => {
    await seedLog();
    await pseudonymise();
    const before = await logs();
    await as(db, null);
    const refused = { code: '42501', message: expect.stringMatching(/append-only/) };
    // By hand, as the owner: the address of an old row (even to a pseudonym), any other column, a recent row.
    await expect(db.query("UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = $1", [id(1004)])).rejects.toMatchObject(refused);
    await expect(db.query("UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = $1", [id(1003)])).rejects.toMatchObject(refused);
    await expect(db.query("UPDATE admin.notification_log SET subject = 'Changed' WHERE id = $1", [id(1001)])).rejects.toMatchObject(refused);
    await expect(db.query('DELETE FROM admin.notification_log WHERE id = $1', [id(1001)])).rejects.toMatchObject(refused);
    await expect(db.query('TRUNCATE admin.notification_log')).rejects.toMatchObject(refused);
    // Another function doing the same update is refused, even one of the same name in another schema: only
    // admin.pseudonymise_notification_addresses may. And the mark alone, set by hand, is not enough either.
    await db.query(`INSERT INTO admin.notification_log (id, created_at, kind, user_id, email, subject, status, reference)
                    VALUES ($1, now() - interval '13 months', 'request_answered', $2, 'later@example.test', 'Synthetic subject', 'sent', 'ORD001')`, [id(1006), U.aReq]);
    for (const name of ['admin.other_pseudonymiser', 'public.pseudonymise_notification_addresses']) {
      await db.exec(`CREATE FUNCTION ${name}() RETURNS void LANGUAGE plpgsql AS $f$
        BEGIN UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = '${id(1006)}'; END $f$`);
      await expect(db.query(`SELECT ${name}()`), name).rejects.toMatchObject(refused);
    }
    await db.query("SELECT set_config('admin.notification_log_pseudonymise', 'on', false)");
    await expect(db.query("UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = $1", [id(1006)])).rejects.toMatchObject(refused);
    await db.query("SELECT set_config('admin.notification_log_pseudonymise', '', false)");
    // A function that calls the real one only reaches the old rows through it.
    // 0077 (ASTR3): and only for a caller acting as service_role, never the owner.
    await db.exec(`CREATE FUNCTION admin.calls_the_real_one() RETURNS int LANGUAGE sql AS $f$ SELECT admin.pseudonymise_notification_addresses() $f$`);
    await expect(one('SELECT admin.calls_the_real_one() AS n')).rejects.toMatchObject({ code: '42501', message: 'Only the service role pseudonymises the email log' });
    await asRole('service_role');
    expect((await one('SELECT admin.calls_the_real_one() AS n')).n).toBe(1);
    await as(db, null);
    const after = await logs();
    expect(after.filter(row => row.id !== id(1006))).toEqual(before);
  });

  test('service role only; the salt is read by nobody', async () => {
    await seedLog();
    const fn = await one(`SELECT p.prosecdef, p.proconfig,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
      FROM pg_proc p WHERE p.oid = 'admin.pseudonymise_notification_addresses(integer)'::regprocedure`);
    expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'], service: true, app: false, anon: false });
    for (const user of [U.owner, U.aReq]) {
      await as(db, user);
      await expect(one('SELECT admin.pseudonymise_notification_addresses()'), user).rejects.toThrow(/permission denied/);
      await expect(one('SELECT salt FROM admin.notification_pseudonym_key'), user).rejects.toThrow(/permission denied/);
    }
    for (const role of ['anon', 'service_role']) {
      await asRole(role);
      await expect(one('SELECT salt FROM admin.notification_pseudonym_key'), role).rejects.toThrow(/permission denied/);
    }
    await asRole('anon');
    await expect(one('SELECT admin.pseudonymise_notification_addresses()')).rejects.toThrow(/permission denied/);
    // One salt, random, never changed or removed, never in the audit trail.
    await as(db, null);
    const key = await one('SELECT salt FROM admin.notification_pseudonym_key');
    expect(key.salt).toMatch(/^[0-9a-f]{64}$/);
    await expect(db.query("UPDATE admin.notification_pseudonym_key SET salt = repeat('0', 64) WHERE singleton")).rejects.toThrow(/never changed/);
    await expect(db.query('DELETE FROM admin.notification_pseudonym_key WHERE singleton')).rejects.toThrow(/not allowed/);
    expect((await one('SELECT count(*)::int AS n FROM admin.audit_event WHERE after::text LIKE $1', [`%${key.salt}%`])).n).toBe(0);
  });
});
