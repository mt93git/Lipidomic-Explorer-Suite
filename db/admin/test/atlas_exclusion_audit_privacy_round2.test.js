// 0077: the review of 0075 and 0076, round 2, on top of lab/main's 0069-0074 (campaign "sample sync risks", batch W3).
// Step 0: the patient's audit (0071's record_patient_audit) applies the redaction rules. ASTR6: a rule only where an
// enabled audit trigger applies it, and only for a private value; stored rules checked again. ASTR1: a note reaches the
// Atlas only by an explicit choice. ASTR12: the whole rollback, a write while rolled back, and applying again. ASTR14:
// applying again never moves the revision. ASTR2, ASTR13: no address in a subject or an error, new or old. ASTR3: the
// pseudonymiser holds only what it needs, and only a service-role caller runs it. ASTR15: the W3 tests name files that
// exist. Synthetic data only.
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const R2 = '0077_atlas_exclusion_audit_privacy_round2.sql';
const date = '2099-03-01';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const receive = async (code, day, client = C.A) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS tube', [client, code, day, ['behaviour_atlas'], date])).tube;
const exclude4 = (visit, reason, note) => one('SELECT admin.set_visit_atlas_exclusion($1, true, $2, $3) AS saved', [visit, reason, note]).then(r => r.saved);
const exclude5 = (visit, reason, note, forAtlas) => one('SELECT admin.set_visit_atlas_exclusion($1, true, $2, $3, $4) AS saved', [visit, reason, note, forAtlas]).then(r => r.saved);
const include4 = (visit, note) => one('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2) AS saved', [visit, note]).then(r => r.saved);
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS registry')).registry; };
const rowOf = (answer, token) => answer.rows.find(row => row.token === token);
const CLINICAL = ['age', 'care_level', 'days_to_discharge', 'diagnosis', 'died_in_hospital', 'disease_category', 'hospitalized', 'sex'];
const lastPatientAudit = async (patient) => (await db.query("SELECT before, after FROM admin.audit_event WHERE entity = 'patient' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [patient])).rows[0];
async function asRole(role) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec(`SET ROLE ${role}`);
}
const rollbackStatements = () => {
  const text = readFileSync(new URL(R2, MIGRATIONS), 'utf8');
  const start = '-- BEGIN rollback statements', end = '-- END rollback statements';
  expect(text).toContain(start);
  return text.slice(text.indexOf(start) + start.length, text.indexOf(end)).split('\n').map(line => line.replace(/^--\s?/, '')).join('\n');
};

// ---------------------------------------------------------------- step 0

describe('step 0: the clinical values of a patient never reach the audit trail, whatever trigger audits it', () => {
  test('0071\'s record_patient_audit applies the rules; 0071\'s masking and attributes are kept', async () => {
    db = await freshDb();
    await as(db, null);
    expect((await one("SELECT tgfoid::regprocedure::text AS f FROM pg_trigger WHERE tgrelid = 'admin.patient'::regclass AND tgname = 'zz_audit'")).f)
      .toBe('admin.record_patient_audit()');
    expect(await one("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'admin.record_patient_audit()'::regprocedure"))
      .toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'] });
    await db.query(`UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Iota', age = 51, care_level = 'Synthetic ward Rho' WHERE id = $1`, [id(116)]);
    const audit = await lastPatientAudit(id(116));
    for (const key of CLINICAL) {
      expect(audit.before, key).not.toHaveProperty(key);
      expect(audit.after, key).not.toHaveProperty(key);
    }
    expect(audit.after.redacted_fields_changed).toEqual(['age', 'care_level', 'diagnosis']);
    expect(audit.after.code).toBe('SYN-001');
    expect(JSON.stringify(await db.query("SELECT after FROM admin.audit_event WHERE after::text ~ '(Iota|Rho)' OR before::text ~ '(Iota|Rho)'").then(r => r.rows))).toBe('[]');
    // A new patient: the fields it was created with, by name.
    const created = (await one("INSERT INTO admin.patient (client_id, code, sex, hospitalized) VALUES ($1, 'SYN-093', 'female', true) RETURNING id", [C.A])).id;
    expect((await lastPatientAudit(created)).after.redacted_fields_changed).toEqual(['hospitalized', 'sex']);
    // Without rules (as before 0075), exactly 0071's row: the record-number-like value masked, the others kept.
    await db.exec('ALTER TABLE admin.audit_redaction DISABLE TRIGGER refuse_delete');
    await db.query("DELETE FROM admin.audit_redaction WHERE table_name = 'patient'");
    await db.query("UPDATE admin.patient SET diagnosis = 'Seen as MRN 1234567', age = 52 WHERE id = $1", [id(116)]);
    const plain = await lastPatientAudit(id(116));
    expect(plain.after).toMatchObject({ diagnosis: 'hidden: it looks like a record number', age: 52 });
    expect(plain.after).not.toHaveProperty('redacted_fields_changed');
  });

  test('with 0071\'s rollback (record_audit audits the patient again), the rules still hold', async () => {
    db = await freshDb();
    await as(db, null);
    await db.exec('DROP TRIGGER zz_audit ON admin.patient; CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.patient FOR EACH ROW EXECUTE FUNCTION admin.record_audit();');
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Sigma', died_in_hospital = false WHERE id = $1", [id(216)]);
    const audit = await lastPatientAudit(id(216));
    expect(audit.after.redacted_fields_changed).toEqual(['diagnosis', 'died_in_hospital']);
    expect(JSON.stringify(audit)).not.toMatch(/Sigma/);
  });

  test('on a database stopped before 0077 (W2 and W3 0075-0076 applied), values leak; after 0077 they do not', async () => {
    db = await freshDb({ before: '0077' });
    await seedAll(db);
    await as(db, null);
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Tau' WHERE id = $1", [id(116)]);
    expect(JSON.stringify(await lastPatientAudit(id(116)))).toMatch(/Tau/);
    await applyMigrations(db, '0077');
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Upsilon' WHERE id = $1", [id(116)]);
    expect(JSON.stringify(await lastPatientAudit(id(116)))).not.toMatch(/Upsilon/);
  });
});

// ---------------------------------------------------------------- ASTR6

describe('ASTR6: a rule only for a private value, applied by an enabled audit trigger', () => {
  test('an operational column, a disabled trigger, a table with its own auditor: refused; the reason is said', async () => {
    db = await freshDb();
    await as(db, null);
    const insert = (table, column) => db.query('INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ($1, $2)', [table, column]);
    for (const [table, column] of [['visit', 'requested_for'], ['visit', 'label'], ['order', 'title'], ['patient', 'code'], ['patient', 'client_id']]) {
      await expect(insert(table, column), `${table}.${column}`).rejects.toMatchObject({ code: '0A000', message: expect.stringMatching(/not a private value/) });
    }
    await expect(insert('invitation', 'email')).rejects.toMatchObject({ code: '0A000', message: expect.stringMatching(/not audited/) });
    // The patient's trigger disabled: its rules would hide nothing (nothing is audited) and a stored rule fails again.
    expect((await one("SELECT admin.audit_redaction_problem('patient', 'age') AS p")).p).toBeNull();
    await db.exec('ALTER TABLE admin.patient DISABLE TRIGGER zz_audit');
    expect((await one("SELECT admin.audit_redaction_problem('patient', 'age') AS p")).p).toBe('not_audited');
    await db.exec('ALTER TABLE admin.patient ENABLE TRIGGER zz_audit');
    // Another enabled trigger of the table that writes the audit trail.
    await db.exec(`CREATE FUNCTION admin.synthetic_second_auditor() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN INSERT INTO admin.audit_event (entity, entity_id, action, after) VALUES ('patient', NEW.id, 'UPDATE', to_jsonb(NEW)); RETURN NULL; END $f$;
      CREATE TRIGGER zz_synthetic AFTER UPDATE ON admin.patient FOR EACH ROW EXECUTE FUNCTION admin.synthetic_second_auditor();`);
    expect((await one("SELECT admin.audit_redaction_problem('patient', 'age') AS p")).p).toBe('other_writer');
  });

  test('a stored rule that hides nothing or an operational column stops 0077', async () => {
    // A rule 0075 took for a table with its own auditor, and one 0076 took for an operational column.
    db = await freshDb({ before: '0076' });
    await seedAll(db);
    await as(db, null);
    await db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('invitation', 'email')");
    await applyMigrations(db, '0076', '0077');
    await db.query("INSERT INTO admin.audit_redaction (table_name, column_name) VALUES ('visit', 'requested_for')");
    await expect(applyMigrations(db, '0077')).rejects.toThrow(/admin\.invitation\.email \(not_audited\), admin\.visit\.requested_for \(not_private\)/);
  });
});

// ---------------------------------------------------------------- ASTR1

describe('ASTR1: a note reaches the Atlas only when the person chose it', () => {
  test('the four-argument call (every older Admin) never publishes; the five-argument one publishes only when asked', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const old = await receive('P-81', 1);
    const chosen = await receive('P-82', 1);
    const kept = await receive('P-83', 1);
    const saved = await exclude4(old.visit_id, 'other', 'Synthetic older client note');
    expect(Object.keys(saved).sort()).toEqual(['created_at', 'created_by', 'excluded', 'note', 'reason', 'seq']);
    expect(await exclude5(chosen.visit_id, 'other', 'Synthetic note for the Atlas', true)).toMatchObject({ note_for_atlas: true });
    expect(await exclude5(kept.visit_id, 'other', 'Synthetic internal note', false)).toMatchObject({ note_for_atlas: false });
    const answer = await registry();
    expect(rowOf(answer, old.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: null });
    expect(rowOf(answer, chosen.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: 'Synthetic note for the Atlas' });
    expect(rowOf(answer, kept.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: null });
    // The choice is required, and an inclusion's note is never for the Atlas.
    await as(db, U.operator);
    const other = await receive('P-84', 1);
    await expect(exclude5(other.visit_id, 'other', 'Synthetic undecided note', null)).rejects.toMatchObject({ code: '22023', message: 'Say whether the Atlas shows the note' });
    await expect(one('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2, true)', [old.visit_id, 'Synthetic inclusion note'])).rejects.toMatchObject({ code: '22023' });
    // Grants: the app's role only, both forms.
    await as(db, null);
    const fns = (await db.query(`SELECT p.oid::regprocedure::text AS f, p.prosecdef, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
      FROM pg_proc p WHERE p.proname = 'set_visit_atlas_exclusion' ORDER BY p.pronargs`)).rows;
    expect(fns.map(f => [f.prosecdef, f.app, f.anon, f.service])).toEqual([[true, true, false, false], [true, true, false, false]]);
  });

  test('0075, 0076 and 0077 deploy in one transaction: no psql command, nothing that changes how SQL text is read', () => {
    // lab-autodeploy (frontends/deploy/lab-autodeploy/autodeploy.sh) falls back to one transaction per file only for a
    // migration that changes standard_conforming_strings or backslash_quote, or that holds a psql backslash command.
    for (const file of readdirSync(MIGRATIONS).filter(f => /^007[5-7]_/.test(f))) {
      const text = readFileSync(new URL(file, MIGRATIONS), 'utf8');
      expect(text, file).not.toMatch(/standard_conforming_strings|backslash_quote/i);
      expect(text.split('\n').filter(line => /^\s*\\/.test(line)), file).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------- ASTR12

describe('ASTR12: the whole rollback puts back the private writer; applying W3 again publishes nothing written meanwhile', () => {
  test('rollback, a write from the older Admin, applying 0075-0077 again', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const before = await receive('P-85', 1);
    await exclude5(before.visit_id, 'other', 'Synthetic published note', true);
    await as(db, null);
    await db.exec(rollbackStatements());
    // Rolled back: 0066's rows (no admin_exclusion), 0055's writer, 0071's patient audit, no pseudonymisation.
    const rolled = await registry();
    for (const row of rolled.rows) expect(row).not.toHaveProperty('admin_exclusion');
    expect((await db.query("SELECT 1 FROM pg_proc WHERE proname = 'set_visit_atlas_exclusion'")).rows).toHaveLength(1);
    await as(db, U.operator);
    const during = await receive('P-86', 1);
    await exclude4(during.visit_id, 'sample_not_usable', 'Synthetic note written while rolled back');
    await as(db, null);
    expect((await one('SELECT note_for_atlas FROM admin.visit_atlas_exclusion WHERE visit_id = $1', [during.visit_id])).note_for_atlas).toBe(false);
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Phi' WHERE id = $1", [id(116)]);
    expect(JSON.stringify(await lastPatientAudit(id(116)))).toMatch(/Phi/);
    await expect(db.query('SELECT admin.pseudonymise_notification_addresses(10)')).rejects.toThrow(/does not exist/);
    // Applied again, as a deploy would (0075, 0076 and 0077 together).
    await applyMigrations(db, '0075');
    const again = await registry();
    expect(rowOf(again, during.tube_token).admin_exclusion).toMatchObject({ reason: 'sample_not_usable', note: null });
    expect(rowOf(again, before.tube_token).admin_exclusion).toMatchObject({ reason: 'other', note: 'Synthetic published note' });
    await db.query("UPDATE admin.patient SET diagnosis = 'Synthetic diagnosis Chi' WHERE id = $1", [id(116)]);
    expect(JSON.stringify(await lastPatientAudit(id(116)))).not.toMatch(/Chi/);
    await asRole('service_role');
    expect((await one('SELECT admin.pseudonymise_notification_addresses(10) AS n')).n).toBe(0);
    await as(db, null);
    expect((await one("SELECT r.rolname AS owner FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE p.oid = 'admin.pseudonymise_notification_addresses(integer)'::regprocedure")).owner)
      .toBe('admin_notification_pseudonymiser');
  });
});

// ---------------------------------------------------------------- ASTR14

describe('ASTR14: applying 0076 or 0077 again never moves the revision', () => {
  test('same rows, same revision, same number of log entries; a write still moves it', async () => {
    // W3's own files (0078, behaviour datasets, recreates atlas_expectations with the key conditions: replaying 0076
    // before it changes that code on the way; 0078's own replay is in behaviour_dataset.test.js).
    db = await freshDb({ before: '0078' });
    await seedAll(db);
    await as(db, U.operator);
    const tube = await receive('P-87', 1);
    await exclude5(tube.visit_id, 'other', 'Synthetic note for the Atlas', true);
    const logCount = async () => { await as(db, null); return (await one('SELECT count(*)::int AS n FROM admin.atlas_registry_revision_log')).n; };
    const start = await registry();
    const startLog = await logCount();
    await applyMigrations(db, '0076', '0078');
    await applyMigrations(db, '0077', '0078');
    const after = await registry();
    expect(after).toEqual(start);
    expect(await logCount()).toBe(startLog);
    await as(db, U.operator);
    await receive('P-88', 1);
    const moved = await registry();
    expect(moved.revision).toBeGreaterThan(start.revision);
    expect(await logCount()).toBe(startLog + 1);
    // Applied again after that write: still nothing moves.
    await applyMigrations(db, '0076', '0078');
    expect(await registry()).toEqual(moved);
    expect(await logCount()).toBe(startLog + 1);
    // The owner by hand, or a migration that does not recreate the function: never skipped.
    await db.query('UPDATE admin.atlas_registry_revision SET revision = revision + 1 WHERE singleton');
    expect((await registry()).revision).toBe(moved.revision + 1);
    // A migration that changes the code of what the Atlas reads (0075's body sends every note): its bump goes through.
    await applyMigrations(db, '0075', '0076');
    const changed = await registry();
    expect(changed.revision).toBeGreaterThan(moved.revision + 1);
    expect(rowOf(changed, tube.tube_token).admin_exclusion.note).toBe('Synthetic note for the Atlas');
  });
});

// ---------------------------------------------------------------- ASTR2, ASTR13

const PSEUDONYM = /^pseudonym:[0-9a-f]{16}$/;
// Every form the review named: quoted, plus-addressed, non-ASCII, full-width and small at signs.
const ADDRESSES = ['"x"@example.test', '"two words"@example.test', 'first+tag@example.test', 'josé.núñez@exämple.test', 'ana＠example.test', 'ana﹫example.test'];
const insertLog = (rowId, at, { email = 'person@example.test', subject = 'Synthetic subject', status = 'sent', error = null, kind = 'request_answered' } = {}) => db.query(
  `INSERT INTO admin.notification_log (id, created_at, kind, user_id, email, subject, status, error, reference)
   VALUES ($1, ${at}, $2, $3, $4, $5, $6, $7, 'ORD001')`, [rowId, kind, U.aReq, email, subject, status, error]);
const logRows = async () => { await as(db, null); return (await db.query('SELECT to_jsonb(l) AS j FROM admin.notification_log l WHERE id >= $1 ORDER BY id', [id(2000)])).rows.map(r => r.j); };

describe('ASTR2, ASTR13: no address in the subject or the error of the email log, new or old', () => {
  test('the SQL cleaner catches every form; a text without an address is returned as it is', async () => {
    db = await freshDb();
    await as(db, null);
    for (const address of ADDRESSES) {
      const { t } = await one('SELECT admin.notification_text_clean($1, 1000) AS t', [`Resend answered 422: Invalid \`to\` field: ${address} (synthetic)`]);
      expect(t, address).toBe('Resend answered 422: Invalid `to` field: [address removed] (synthetic)');
    }
    for (const plain of ['No answer from Resend within 5 s', 'Stored @ 4C', null]) {
      expect((await one('SELECT admin.notification_text_clean($1, 1000) AS t', [plain])).t).toBe(plain);
    }
    expect((await one('SELECT admin.notification_text_clean($1, 20) AS t', ['a@example.test b@example.test c@example.test'])).t).toHaveLength(20);
  });

  test('old rows written before 0077: address, subject and error all cleaned by the pseudonymisation, nothing else changes', async () => {
    db = await freshDb({ before: '0077' });
    await seedAll(db);
    await as(db, null);
    for (const [n, address] of ADDRESSES.entries()) {
      await insertLog(id(2000 + n), "now() - interval '13 months'", {
        status: 'failed', error: `Resend answered 422: ${address} is not valid`,
        kind: 'order_requested', subject: `New order request ORD001 from Synthetic client ${address}`,
      });
    }
    // Pseudonymised already by 0076 (address done), its subject still naming one.
    await insertLog(id(2010), "now() - interval '14 months'", { subject: 'New order request ORD002 from Synthetic client "q"@example.test' });
    await asRole('service_role');
    expect((await one('SELECT admin.pseudonymise_notification_addresses(500) AS n')).n).toBe(ADDRESSES.length + 1);
    await as(db, null);
    // A recent row: kept as written until it is 12 months old.
    await insertLog(id(2011), "now() - interval '1 month'", { subject: 'New order request ORD003 from first+tag@example.test' });
    const before = await logRows();
    expect(before.find(r => r.id === id(2010)).subject).toMatch(/"q"@example/);
    await applyMigrations(db, '0077', '0078');
    await asRole('service_role');
    expect((await one('SELECT admin.notification_addresses_due() AS d')).d).toBe(true);
    expect((await one('SELECT admin.pseudonymise_notification_addresses(500) AS n')).n).toBe(ADDRESSES.length + 1);
    expect((await one('SELECT admin.notification_addresses_due() AS d')).d).toBe(false);
    expect((await one('SELECT admin.pseudonymise_notification_addresses(500) AS n')).n).toBe(0);
    const after = await logRows();
    for (const row of after.filter(r => r.id !== id(2011))) {
      expect(row.email).toMatch(PSEUDONYM);
      expect(row.subject).not.toMatch(/[@＠﹫]/);
      expect(row.error ?? '').not.toMatch(/[@＠﹫]/);
      const { email: _e, error: _r, subject: _s, ...rest } = row;
      const { email: _e2, error: _r2, subject: _s2, ...restBefore } = before.find(r => r.id === row.id);
      expect(rest).toEqual(restBefore);
    }
    expect(after.find(r => r.id === id(2000))).toMatchObject({ error: 'Resend answered 422: [address removed] is not valid', subject: 'New order request ORD001 from Synthetic client [address removed]' });
    expect(after.find(r => r.id === id(2011))).toEqual(before.find(r => r.id === id(2011)));
    // The owner by hand still cannot clean a subject (the append-only rule's exception is the role's alone).
    await expect(db.query("UPDATE admin.notification_log SET subject = 'Synthetic subject' WHERE id = $1", [id(2011)])).rejects.toMatchObject({ code: '42501' });
  });

  test('a new row is written without an address in its subject or error, whoever writes it', async () => {
    db = await freshDb();
    await asRole('service_role');
    await db.query(`INSERT INTO admin.notification_log (kind, user_id, email, subject, status, error, reference)
                    VALUES ('order_requested', $1, 'lab@example.test', 'New order request ORD004 from "x"@example.test', 'failed', 'Resend answered 422: first+tag@example.test', 'ORD004')`, [U.owner]);
    await as(db, null);
    const row = await one("SELECT email, subject, error FROM admin.notification_log WHERE reference = 'ORD004'");
    expect(row).toEqual({ email: 'lab@example.test', subject: 'New order request ORD004 from [address removed]', error: 'Resend answered 422: [address removed]' });
  });
});

// ---------------------------------------------------------------- ASTR3

describe('ASTR3: the pseudonymiser holds only what it needs, and runs only for a service-role caller', () => {
  test('memberships both ways and extra grants given before 0077 are stripped', async () => {
    db = await freshDb({ before: '0077' });
    await seedAll(db);
    await as(db, null);
    await db.exec(`CREATE ROLE synthetic_intruder NOLOGIN; GRANT admin_notification_pseudonymiser TO synthetic_intruder;
      GRANT service_role TO admin_notification_pseudonymiser; GRANT SELECT ON admin.client TO admin_notification_pseudonymiser;
      GRANT UPDATE (kind) ON admin.notification_log TO admin_notification_pseudonymiser;`);
    await applyMigrations(db, '0077');
    expect((await db.query("SELECT 1 FROM pg_auth_members WHERE roleid = 'admin_notification_pseudonymiser'::regrole OR member = 'admin_notification_pseudonymiser'::regrole")).rows).toEqual([]);
    expect((await one("SELECT has_table_privilege('admin_notification_pseudonymiser', 'admin.client', 'SELECT') AS c")).c).toBe(false);
    expect((await one("SELECT has_column_privilege('admin_notification_pseudonymiser', 'admin.notification_log', 'kind', 'UPDATE') AS c")).c).toBe(false);
    expect((await one("SELECT has_column_privilege('admin_notification_pseudonymiser', 'admin.notification_log', 'subject', 'UPDATE') AS c")).c).toBe(true);
  });

  test('anything else it owns stops 0077', async () => {
    db = await freshDb({ before: '0077' });
    await seedAll(db);
    await as(db, null);
    await db.exec('CREATE TABLE public.synthetic_owned (id int); ALTER TABLE public.synthetic_owned OWNER TO admin_notification_pseudonymiser;');
    await expect(applyMigrations(db, '0077')).rejects.toThrow(/holds more than it needs: owner of table (public\.)?synthetic_owned/);
  });

  test('the owner, the app, and a role that only inherits service_role are refused; service_role runs it', async () => {
    db = await freshDb();
    await as(db, null);
    for (const fn of ['admin.pseudonymise_notification_addresses(10)', 'admin.notification_addresses_due()']) {
      await expect(db.query(`SELECT ${fn}`), fn).rejects.toMatchObject({ code: '42501', message: 'Only the service role pseudonymises the email log' });
    }
    await db.exec('CREATE ROLE synthetic_inheritor NOLOGIN INHERIT; GRANT service_role TO synthetic_inheritor; GRANT USAGE ON SCHEMA admin TO synthetic_inheritor;');
    await asRole('synthetic_inheritor');
    await expect(db.query('SELECT admin.pseudonymise_notification_addresses(10)')).rejects.toMatchObject({ code: '42501', message: 'Only the service role pseudonymises the email log' });
    await as(db, U.owner);
    await expect(db.query('SELECT admin.pseudonymise_notification_addresses(10)')).rejects.toThrow(/permission denied/);
    await asRole('service_role');
    expect((await one('SELECT admin.pseudonymise_notification_addresses(10) AS n')).n).toBe(0);
    expect((await one('SELECT admin.notification_addresses_due() AS d')).d).toBe(false);
  });
});

// ---------------------------------------------------------------- ASTR15

describe('ASTR15: the W3 tests name files that exist and stop where they mean to', () => {
  test('every migration prefix and file name in the W3 tests is a migration of this tree, 0075-0077 in that order', () => {
    const files = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort();
    expect(files.filter(f => /^007[5-7]_/.test(f))).toEqual(['0075_atlas_exclusion_audit_privacy.sql', '0076_atlas_exclusion_audit_privacy_fixes.sql', R2]);
    expect(files.filter(f => /^0069|^007[0-4]/.test(f))).toHaveLength(6);
    for (const test of ['atlas_exclusion_audit_privacy.test.js', 'atlas_exclusion_audit_privacy_fixes.test.js', 'atlas_exclusion_audit_privacy_round2.test.js', 'patient_rule_in_database.test.js']) {
      const text = readFileSync(new URL(test, import.meta.url), 'utf8');
      for (const [, prefix] of text.matchAll(/(?:before: |applyMigrations\(db, )'(\d{4})'/g)) expect(files.some(f => f.startsWith(prefix)), `${test} ${prefix}`).toBe(true);
      for (const [name] of text.matchAll(/\d{4}_[a-z0-9_]+\.sql/g)) expect(files, `${test} ${name}`).toContain(name);
    }
    // 0061's comparison stops before 0075, the first migration that adds admin_exclusion.
    expect(readFileSync(new URL('patient_rule_in_database.test.js', import.meta.url), 'utf8')).toContain("applyMigrations(db, '0061', '0075')");
  });
});
