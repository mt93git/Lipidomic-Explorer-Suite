// 0076: the review of 0075 (campaign "sample sync risks", batch W3 fixes, round 1). ASTR1: only a note written for the
// Atlas reaches it; ASTR7: when the Atlas fell behind; ASTR6: a redaction rule only where record_audit applies it; ASTR3,
// ASTR5, ASTR2: the email-log pseudonymisation runs as a role of its own, by batches, and clears addresses from errors;
// ASTR9: the rollback statements keep every redaction rule working. Synthetic data only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
// What a later change that names another private column does (0077: admin.audit_redaction_allowed), for visit.label.
const allowVisitLabelRule = async () => {
  const { src } = await one("SELECT prosrc AS src FROM pg_proc WHERE oid = 'admin.audit_redaction_allowed(text, text)'::regprocedure");
  await db.exec(`CREATE OR REPLACE FUNCTION admin.audit_redaction_allowed(p_table text, p_column text) RETURNS boolean LANGUAGE sql IMMUTABLE
    SET search_path = pg_catalog, admin, pg_temp AS $f$ SELECT (p_table = 'visit' AND p_column = 'label') OR (${src.trim()}) $f$`);
};
const include = (visit, note) => one('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2) AS saved', [visit, note]).then(r => r.saved);
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS registry')).registry; };
const rowOf = (answer, token) => answer.rows.find(row => row.token === token);

// ---------------------------------------------------------------- ASTR1

describe('ASTR1: only a note written for the Atlas reaches it', () => {
  test('an exclusion made before the fix keeps its reason and time but sends no note; a new one sends its note', async () => {
    db = await freshDb({ before: '0075' });
    await seedAll(db);
    await as(db, U.operator);
    const old = await receive('P-71', 2);
    await exclude(old.visit_id, 'sample_not_usable', 'Internal: ask the synthetic lead first');
    await as(db, null);
    await applyMigrations(db, '0075');
    const before = rowOf(await registry(), old.tube_token).admin_exclusion;
    expect(before).toMatchObject({ reason: 'sample_not_usable', note: null });
    expect(before.excluded_at).toMatch(/Z$/);
    // The lab's own note is still in the Admin.
    expect((await one('SELECT note, note_for_atlas FROM admin.visit_atlas_exclusion WHERE visit_id = $1', [old.visit_id]))).toEqual({ note: 'Internal: ask the synthetic lead first', note_for_atlas: false });

    // Included again and excluded again after the fix: that note was written knowing the Atlas shows it.
    await as(db, U.operator);
    await include(old.visit_id, 'Second look: cells are fine');
    await excludeForAtlas(old.visit_id, 'other', 'Synthetic note for the Atlas');
    expect(rowOf(await registry(), old.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: 'Synthetic note for the Atlas' });
  });

  test('the fix bumps the revision once when an excluded tube has a token; running it twice is harmless', async () => {
    db = await freshDb({ before: '0076' });
    await seedAll(db);
    await as(db, U.operator);
    const tube = await receive('P-72', 2);
    await exclude(tube.visit_id, 'other', 'Synthetic internal note');
    const before = await registry();
    expect(rowOf(before, tube.tube_token).admin_exclusion.note).toBe('Synthetic internal note');
    await applyMigrations(db, '0076');
    const after = await registry();
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(rowOf(after, tube.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: null });
    await applyMigrations(db, '0076');
    expect((await registry()).rows).toEqual(after.rows);
  });

  test('a note with an email address is refused, as a record number is; at export such a note is never sent', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await receive('P-73', 2);
    for (const note of ['Ask someone@example.test about it', 'Ask someone＠example.test about it']) {
      await expect(exclude(tube.visit_id, 'other', note), note).rejects.toMatchObject({ code: '22023', message: 'A note must not contain an email address' });
    }
    // Not an address: an @ with spaces, a temperature.
    await excludeForAtlas(tube.visit_id, 'other', 'Stored @ 4C for two days');
    await as(db, U.admin);
    await expect(include(tube.visit_id, 'Fine, see a.person@example.test')).rejects.toMatchObject({ code: '22023' });
    // A mark written for the Atlas whose note fails a check now (written directly by the owner): no note at export.
    await as(db, U.operator);
    const other = await receive('P-74', 2);
    await as(db, null);
    await db.query(`INSERT INTO admin.visit_atlas_exclusion (client_id, visit_id, seq, excluded, reason, note, created_by, note_for_atlas)
                    VALUES ($1, $2, 1, true, 'other', 'Synthetic owner@example.test note', $3, true)`, [C.A, other.visit_id, U.operator]);
    const answer = await registry();
    expect(rowOf(answer, other.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: null });
    expect(rowOf(answer, tube.tube_token).admin_exclusion).toMatchObject({ note: 'Stored @ 4C for two days' });
    // An inclusion's note is never written for the Atlas.
    await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion (client_id, visit_id, seq, excluded, note, created_by, note_for_atlas)
                           VALUES ($1, $2, 2, false, 'Synthetic inclusion', $3, true)`, [C.A, other.visit_id, U.operator])).rejects.toThrow(/note_for_atlas/);
  });
});

// ---------------------------------------------------------------- ASTR7

describe('ASTR7: the first revision the Atlas has not read', () => {
  test('atlas_registry_lag answers the current revision and the first one after the revision read; lab staff only', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const lag = async (read) => { await as(db, U.operator); return (await one('SELECT admin.atlas_registry_lag($1) AS l', [read])).l; };
    const r0 = (await registry()).revision;
    await as(db, U.operator);
    await receive('P-75', 1);
    const r1 = (await registry()).revision;
    await as(db, U.operator);
    await receive('P-76', 1);
    const r2 = (await registry()).revision;
    await as(db, U.operator);
    await receive('P-77', 1);
    const r3 = (await registry()).revision;
    expect(r3).toBeGreaterThan(r2);
    // Read r0: the first change it missed is the first reception, whatever came after. A reception moves the revision
    // more than once in its transaction (r1 is its last); the log keeps its first, the earliest moment it was missed.
    const firstOf = async (after, upTo) => { await as(db, null); return Number((await one('SELECT min(revision) AS r FROM admin.atlas_registry_revision_log WHERE revision > $1 AND revision <= $2', [after, upTo])).r); };
    const l0 = await lag(r0);
    expect(l0).toEqual({ revision: r3, first_pending: await firstOf(r0, r1) });
    expect(l0.first_pending).toBeGreaterThan(r0);
    expect(l0.first_pending).toBeLessThanOrEqual(r1);
    // Later receptions do not move it: the delay is still measured from the first missed change.
    const l1 = await lag(r1);
    expect(l1).toEqual({ revision: r3, first_pending: await firstOf(r1, r2) });
    expect(l1.first_pending).toBeGreaterThan(r1);
    expect(await lag(r3)).toEqual({ revision: r3, first_pending: null });
    expect(await lag(null)).toEqual({ revision: r3, first_pending: null });
    for (const user of [U.member, U.aAdmin, U.aReq]) {
      await as(db, user);
      await expect(one('SELECT admin.atlas_registry_lag(0)'), user).rejects.toMatchObject({ code: '42501' });
    }
    await as(db, null);
    const fn = await one(`SELECT p.prosecdef, p.proconfig, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
      FROM pg_proc p WHERE p.oid = 'admin.atlas_registry_lag(bigint)'::regprocedure`);
    expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'], app: true, anon: false, service: false });
  });

  test('one log row per transaction, however many rows it wrote', async () => {
    db = await freshDb();
    await as(db, null);
    const rows = async () => (await one('SELECT count(*)::int AS n FROM admin.atlas_registry_revision_log')).n;
    const start = await rows();
    await db.exec('BEGIN');
    await db.query("UPDATE admin.visit SET label = label || ' (synthetic)' WHERE client_id = $1", [C.A]);
    await db.query("UPDATE admin.visit SET label = label || ' (again)' WHERE client_id = $1", [C.A]);
    await db.exec('COMMIT');
    expect(await rows()).toBe(start + 1);
    const last = await one('SELECT revision FROM admin.atlas_registry_revision_log ORDER BY revision DESC LIMIT 1');
    expect(Number(last.revision)).toBeLessThanOrEqual(Number((await registry()).revision));
  });
});

// ---------------------------------------------------------------- ASTR6

describe('ASTR6: a redaction rule only where admin.record_audit applies it', () => {
  test('a table audited by its own function, or not audited at all, is refused; one audited by record_audit is taken', async () => {
    db = await freshDb();
    await as(db, null);
    for (const [table, column] of [['invitation', 'email'], ['access_request', 'email'], ['notification_log', 'email'], ['atlas_registry_revision', 'revision']]) {
      await expect(db.query('INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ($1, $2)', [table, column]), table)
        .rejects.toMatchObject({ code: '0A000', message: expect.stringMatching(/not audited by admin.record_audit alone/) });
    }
    // 0077 (ASTR6): a column audited by record_audit is taken only when it is a private value (audit_redaction_allowed).
    await expect(db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('visit', 'label')")).rejects.toMatchObject({ code: '0A000', message: expect.stringMatching(/not a private value/) });
    await allowVisitLabelRule();
    await db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('visit', 'label')");
    await expect(db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('patient', 'no_such_column')")).rejects.toMatchObject({ code: '42703' });
  });
});

// ---------------------------------------------------------------- ASTR3, ASTR5, ASTR2

const PSEUDONYM = /^pseudonym:[0-9a-f]{16}$/;
async function asRole(role) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec(`SET ROLE ${role}`);
}
// The rows these tests write (ids 1100 and up), oldest first.
const logs = async () => { await as(db, null); return (await db.query('SELECT to_jsonb(l) AS j FROM admin.notification_log l WHERE id >= $1 ORDER BY created_at, id', [id(1100)])).rows.map(r => r.j); };
const pseudonymise = async (limit) => {
  await asRole('service_role');
  const n = (await one(limit === undefined ? 'SELECT admin.pseudonymise_notification_addresses() AS n' : 'SELECT admin.pseudonymise_notification_addresses($1) AS n', limit === undefined ? [] : [limit])).n;
  await as(db, null);
  return n;
};
const insertLog = (rowId, at, email, status = 'sent', error = null) => db.query(
  `INSERT INTO admin.notification_log (id, created_at, kind, user_id, email, subject, status, error, reference)
   VALUES ($1, ${at}, 'request_answered', $2, $3, 'Your order request ORD001 was accepted', $4, $5, 'ORD001')`, [rowId, U.aReq, email, status, error]);
const refused = { code: '42501', message: expect.stringMatching(/append-only/) };

describe('ASTR3: only the pseudonymiser role, reached through its function, may change an old row', () => {
  test('the function is owned by a NOLOGIN role nobody belongs to, which holds only what it needs', async () => {
    db = await freshDb();
    await as(db, null);
    const fn = await one(`SELECT r.rolname AS owner, p.prosecdef, p.proconfig FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
                           WHERE p.oid = 'admin.pseudonymise_notification_addresses(integer)'::regprocedure`);
    expect(fn).toEqual({ owner: 'admin_notification_pseudonymiser', prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'] });
    const role = await one(`SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = 'admin_notification_pseudonymiser'`);
    expect(Object.values(role)).toEqual([false, false, false, false, false, false]);
    expect((await db.query("SELECT 1 FROM pg_auth_members WHERE roleid = 'admin_notification_pseudonymiser'::regrole")).rows).toEqual([]);
    expect((await one("SELECT has_schema_privilege('admin_notification_pseudonymiser', 'admin', 'CREATE') AS c")).c).toBe(false);
    const tables = (await db.query(`SELECT table_name, privilege_type FROM information_schema.role_table_grants
                                     WHERE grantee = 'admin_notification_pseudonymiser' ORDER BY 1, 2`)).rows;
    expect(tables).toEqual([{ table_name: 'notification_pseudonym_key', privilege_type: 'SELECT' }]);
    const columns = (await db.query(`SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
                                      WHERE grantee = 'admin_notification_pseudonymiser' AND table_name = 'notification_log' ORDER BY 3, 2`)).rows
      .map(r => `${r.privilege_type} ${r.column_name}`);
    // 0077 (ASTR13): the subject too.
    expect(columns).toEqual(['SELECT created_at', 'SELECT email', 'SELECT error', 'SELECT id', 'SELECT subject', 'UPDATE email', 'UPDATE error', 'UPDATE subject']);
  });

  test('the same update from a homonym, a caller of the right name or with the old session mark, is refused; the real one gives the known salted SHA-256', async () => {
    db = await freshDb();
    await as(db, null);
    await insertLog(id(1101), "now() - interval '13 months'", 'Old.Person@Example.test');
    // Every other condition of 0075's exception holds: the mark on, an UPDATE of the log, a function of that very name.
    await db.query("SELECT set_config('admin.notification_log_pseudonymise', 'on', false)");
    for (const schema of ['public', 'pg_temp']) {
      await db.exec(`CREATE FUNCTION ${schema}.pseudonymise_notification_addresses() RETURNS void LANGUAGE plpgsql AS $f$
        BEGIN UPDATE admin.notification_log l SET email = 'pseudonym:0123456789abcdef' WHERE l.id = '${id(1101)}'; END $f$`);
      await expect(db.query(`SELECT ${schema}.pseudonymise_notification_addresses()`), schema).rejects.toMatchObject(refused);
    }
    // The owner by hand, with the mark on.
    await expect(db.query("UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = $1", [id(1101)])).rejects.toMatchObject(refused);
    await db.query("SELECT set_config('admin.notification_log_pseudonymise', '', false)");
    expect(await pseudonymise()).toBe(1);
    const { salt } = await one('SELECT salt FROM admin.notification_pseudonym_key');
    const expected = `pseudonym:${createHash('sha256').update(`${salt}:old.person@example.test`).digest('hex').slice(0, 16)}`;
    expect((await one('SELECT email FROM admin.notification_log WHERE id = $1', [id(1101)])).email).toBe(expected);
  });
});

describe('ASTR5: by batches, the oldest first, each call its own short transaction', () => {
  test('p_limit rows at most per call; the oldest first; a call that finds nothing answers 0', async () => {
    db = await freshDb();
    await as(db, null);
    const ages = ["'5 years'", "'4 years'", "'3 years'", "'2 years'", "'13 months'"];
    for (const [n, age] of ages.entries()) await insertLog(id(1200 + n), `now() - interval ${age}`, `person${n}@example.test`);
    await insertLog(id(1209), "now() - interval '11 months'", 'recent@example.test');
    expect(await pseudonymise(2)).toBe(2);
    let rows = await logs();
    expect(rows.map(r => PSEUDONYM.test(r.email))).toEqual([true, true, false, false, false, false]);
    expect(await pseudonymise(2)).toBe(2);
    expect(await pseudonymise(2)).toBe(1);
    expect(await pseudonymise(2)).toBe(0);
    rows = await logs();
    expect(rows.map(r => PSEUDONYM.test(r.email))).toEqual([true, true, true, true, true, false]);
    for (const bad of [0, -1, 5001]) {
      await asRole('service_role');
      await expect(one('SELECT admin.pseudonymise_notification_addresses($1)', [bad]), String(bad)).rejects.toMatchObject({ code: '22023' });
    }
    await as(db, null);
    // The default batch (500) still answers a call without an argument.
    expect(await pseudonymise()).toBe(0);
  });
});

describe('ASTR2: an old row keeps no address in its delivery error either', () => {
  test('a failed send whose error names an address: the address and the error are both cleared of it; nothing else changes', async () => {
    db = await freshDb();
    await as(db, null);
    const resend = 'Resend answered 422: Invalid `to` field: Old.Person@Example.test is not a valid address (cc <other@example.test>)';
    await insertLog(id(1301), "now() - interval '13 months'", 'Old.Person@Example.test', 'failed', resend);
    await insertLog(id(1302), "now() - interval '13 months'", 'plain@example.test', 'failed', 'No answer from Resend within 5 s');
    await insertLog(id(1303), "now() - interval '1 month'", 'recent@example.test', 'failed', 'Resend answered 422: recent@example.test');
    const before = await logs();
    expect(await pseudonymise()).toBe(2);
    const after = await logs();
    const byId = Object.fromEntries(after.map(r => [r.id, r]));
    expect(byId[id(1301)].error).toBe('Resend answered 422: Invalid `to` field: [address removed] is not a valid address (cc <[address removed]>)');
    expect(byId[id(1301)].email).toMatch(PSEUDONYM);
    expect(byId[id(1302)].error).toBe('No answer from Resend within 5 s');
    expect(byId[id(1303)]).toEqual(before.find(r => r.id === id(1303)));
    for (const row of after) {
      const { email: _e, error: _r, ...rest } = row;
      const { email: _e2, error: _r2, ...restBefore } = before.find(r => r.id === row.id);
      expect(rest).toEqual(restBefore);
    }
    expect(JSON.stringify(after.filter(r => r.id !== id(1303)))).not.toMatch(/@example/i);
    // A row pseudonymised by 0075 (address done) whose error still names it: the next run clears the error only.
    expect(await pseudonymise()).toBe(0);
  });

  test('a row already pseudonymised before the fix, with an address left in its error, is cleaned by the next run', async () => {
    db = await freshDb({ before: '0076' });
    await seedAll(db);
    await as(db, null);
    await insertLog(id(1401), "now() - interval '13 months'", 'Old.Person@Example.test', 'failed', 'Resend answered 422: Old.Person@Example.test');
    await db.exec("SET ROLE service_role");
    expect((await one('SELECT admin.pseudonymise_notification_addresses() AS n')).n).toBe(1);
    await as(db, null);
    await applyMigrations(db, '0076');
    expect(await pseudonymise()).toBe(1);
    const row = await one('SELECT email, error FROM admin.notification_log WHERE id = $1', [id(1401)]);
    expect(row.email).toMatch(PSEUDONYM);
    expect(row.error).toBe('Resend answered 422: [address removed]');
  });
});

// ---------------------------------------------------------------- ASTR9

describe('ASTR9: the rollback keeps every redaction rule working', () => {
  test('the rollback statements run as written; a rule of another change still redacts afterwards', async () => {
    db = await freshDb();
    await as(db, null);
    await allowVisitLabelRule();
    await db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('visit', 'label')");
    const text = readFileSync(new URL('../migrations/0076_atlas_exclusion_audit_privacy_fixes.sql', import.meta.url), 'utf8');
    const start = '-- BEGIN rollback statements', end = '-- END rollback statements';
    expect(text).toContain(start);
    const statements = text.slice(text.indexOf(start) + start.length, text.indexOf(end)).split('\n')
      .map(line => line.replace(/^--\s?/, '')).join('\n');
    expect(statements).not.toMatch(/record_audit/);
    await db.exec(statements);
    await db.query("UPDATE admin.visit SET label = 'Synthetic private label' WHERE id = $1", [id(117)]);
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Theta' WHERE id = $1", [id(116)]);
    const visit = await one("SELECT before, after FROM admin.audit_event WHERE entity = 'visit' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [id(117)]);
    expect(visit.after).not.toHaveProperty('label');
    expect(visit.after.redacted_fields_changed).toEqual(['label']);
    expect((await one("SELECT count(*)::int AS n FROM admin.audit_event WHERE after::text ~ 'Theta' OR before::text ~ 'Theta'")).n).toBe(0);
    // The log is append-only again for everyone, and the revision still moves.
    await insertLog(id(1501), "now() - interval '13 months'", 'old@example.test');
    await expect(db.query('SELECT admin.pseudonymise_notification_addresses(10)')).rejects.toThrow(/does not exist/);
    await expect(db.query("UPDATE admin.notification_log SET email = 'pseudonym:0123456789abcdef' WHERE id = $1", [id(1501)])).rejects.toMatchObject(refused);
    const r = (await registry()).revision;
    await as(db, U.operator);
    await receive('P-78', 1);
    expect((await registry()).revision).toBeGreaterThan(r);
  });
});
