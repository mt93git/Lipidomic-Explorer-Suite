// 0069_patients_clinical_w2.sql (campaign "sample sync risks", batch W2): one patient per code up to leading zeros
// (risk 6), a lab Owner or Admin corrects a stored clinical value (risk 12), the sync's last good read is stamped only
// after a good apply (risk 14), a declined access request may be emailed without an account (risk 34), and an invited
// person names themselves when accepting (F10). The seed (helpers.js) has per client patient SYN-00k (k16), client A's
// clinical source on, and a pending client invitation (id 600, token digest 'c' x 64). Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const PATIENT_A = id(116);
const failure = async (p) => p.then(() => null, (e) => e);
const code = async (p) => (await failure(p))?.code ?? 'ok';
const rpc = async (fn, ...args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;
const named = async (fn, args) => {
  const keys = Object.keys(args);
  return (await db.query(`SELECT admin.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`, keys.map((k) => args[k]))).rows[0].r;
};
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
const patient = async (pid) => { await as(db, null); return (await db.query('SELECT * FROM admin.patient WHERE id = $1', [pid])).rows[0]; };

describe('risk 6: one live patient per code up to the leading zeros of its number', () => {
  test('patient_code_key folds case and the trailing number\'s leading zeros only', async () => {
    await as(db, null);
    const key = async (t) => (await db.query('SELECT admin.patient_code_key($1) AS k', [t])).rows[0].k;
    expect(await key('Yale-099')).toBe('yale-99');
    expect(await key('yale-99')).toBe('yale-99');
    expect(await key('Yale-100')).toBe('yale-100');
    expect(await key('Yale-0')).toBe('yale-0');
    expect(await key('Yale-000')).toBe('yale-0');
    expect(await key('P31D05')).toBe('p31d5');
    expect(await key('0031')).toBe('31');
  });

  test('the database refuses Yale-099 next to a live Yale-99 of the same client, not of another client, not beside an archived one', async () => {
    await as(db, null);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-99')", [C.A]);
    const twin = await failure(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-099')", [C.A]));
    expect(twin?.code).toBe('23505');
    expect(twin?.constraint ?? twin?.message).toMatch(/patient_client_code_key/);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-099')", [C.B]);
    await db.query("INSERT INTO admin.patient(client_id, code, archived_at, archived_reason) VALUES ($1, 'Yale-7', now(), 'synthetic')", [C.A]);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-007')", [C.A]);
  });

  test('receive_tube names the existing code and records nothing; the existing code itself is received', async () => {
    await as(db, null);
    const yale = (await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-99') RETURNING id", [C.A])).rows[0].id;
    await as(db, U.operator);
    for (const createOnly of [false, true]) {
      const refused = await failure(named('receive_tube', { p_client_id: C.A, p_code: 'Yale-099', p_day: 3, p_create_only: createOnly }));
      expect(refused?.code).toBe('23505');
      expect(refused?.hint).toBe('person_zero_variant');
      expect(refused?.detail).toBe('Yale-99');
      expect(refused?.message).toContain('Yale-99');
    }
    await as(db, null);
    expect((await db.query("SELECT count(*)::int AS n FROM admin.patient WHERE client_id = $1 AND code ILIKE 'yale%'", [C.A])).rows[0].n).toBe(1);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.visit WHERE patient_id = $1', [yale])).rows[0].n).toBe(0);
    await as(db, U.operator);
    expect(await rpc('receive_tube', C.A, 'Yale-99', 3)).toMatchObject({ patient_id: yale, patient_created: false });
    // Another client's Yale-099 is a new person.
    expect(await rpc('receive_tube', C.B, 'Yale-099', 3)).toMatchObject({ patient_created: true });
  });

  test('assign_order_visits refuses the samples of Yale-099 naming Yale-99, links the others, and never renames or merges', async () => {
    await as(db, null);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-99')", [C.A]);
    // Client A's order (k01) in its study, its two samples named Yale-099 and Yale-5 at day 0.
    await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
    await db.query("UPDATE admin.sample SET visit_id = NULL, patient_term = 'Yale-099', time_point_term = 'D0' WHERE id = $1", [id(103)]);
    await db.query("UPDATE admin.sample SET patient_term = 'Yale-5', time_point_term = 'D0' WHERE id = $1", [id(104)]);
    await as(db, U.operator);
    const result = await rpc('assign_order_visits', id(101));
    const refused = result.refused ?? [];
    expect(refused.map((r) => r.sample_code)).toHaveLength(1);
    expect(refused[0].reason).toContain('Yale-99');
    await as(db, null);
    const codes = (await db.query("SELECT code FROM admin.patient WHERE client_id = $1 AND code ILIKE 'yale%' ORDER BY code", [C.A])).rows.map((r) => r.code);
    expect(codes).toEqual(['Yale-5', 'Yale-99']);
    expect((await db.query('SELECT visit_id FROM admin.sample WHERE id = $1', [id(103)])).rows[0].visit_id).toBeNull();
    expect((await db.query('SELECT reason FROM admin.sample_link_refusal WHERE sample_id = $1 AND cleared_at IS NULL', [id(103)])).rows[0].reason).toContain('Yale-99');
  });
});

describe('risk 12: correct_patient_clinical', () => {
  const fill = async () => {
    await as(db, null);
    await db.query(`UPDATE admin.patient SET disease_category = 'Type A', diagnosis = 'Synthetic dx', age = 41, sex = 'male',
      hospitalized = false, care_level = 'Floor', status = 'complete' WHERE id = $1`, [PATIENT_A]);
  };

  test('only a lab Owner or Admin corrects; an Operator, a lab member and client members are refused', async () => {
    await fill();
    for (const who of [U.operator, U.member, U.aAdmin, U.aReq]) {
      await as(db, who);
      expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'age', '42', 'Typo in the workbook')), who).toBe('42501');
    }
    for (const [who, age] of [[U.owner, '43'], [U.admin, '44']]) {
      await as(db, who);
      expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'age', age, 'Typo in the workbook')), who).toBe('ok');
    }
    expect((await patient(PATIENT_A)).age).toBe(44);
    await as(db, U.admin);
    expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'age', '44', 'Again'))).toBe('22023'); // already stored
  });

  test('a correction is audited with the old value, the new one and the reason', async () => {
    await fill();
    await as(db, U.admin);
    const answer = await rpc('correct_patient_clinical', PATIENT_A, 'sex', 'Female', '  Wrong sex copied  ');
    expect(answer).toMatchObject({ field: 'sex', old: 'male', new: 'female', status: 'complete' });
    await as(db, null);
    const row = (await db.query("SELECT * FROM admin.audit_event WHERE entity = 'clinical_correction' AND entity_id = $1", [PATIENT_A])).rows;
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ actor: U.admin, client_id: C.A, action: 'UPDATE' });
    expect(row[0].before).toEqual({ field: 'sex', value: 'male' });
    expect(row[0].after).toEqual({ field: 'sex', value: 'female', reason: 'Wrong sex copied' });
  });

  test('clearing a required field sends the patient back to pending; filling it makes it complete again', async () => {
    await fill();
    await as(db, U.owner);
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'diagnosis', '', 'Not the right patient\'s diagnosis')).toMatchObject({ status: 'pending_clinical', new: null });
    expect((await patient(PATIENT_A)).status).toBe('pending_clinical');
    await as(db, U.owner);
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'diagnosis', 'Synthetic dx 2', 'Checked with the clinician')).toMatchObject({ status: 'complete' });
    // Hospitalized needs died in hospital and days to discharge.
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'hospitalized', 'yes', 'Was admitted')).toMatchObject({ status: 'pending_clinical', new: true });
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'died_in_hospital', 'no', 'Checked')).toMatchObject({ status: 'pending_clinical' });
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'days_to_discharge', '4', 'Checked')).toMatchObject({ status: 'complete', new: 4 });
  });

  test('values are read as the sync reads them; anything else is refused and nothing changes', async () => {
    await fill();
    await as(db, U.admin);
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'age', '95', 'Over 89')).toMatchObject({ new: 90 });
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'care_level', '2', 'Code')).toMatchObject({ new: 'Above floor' });
    for (const [field, value] of [['age', '-1'], ['age', 'forty'], ['sex', 'unknown-ish'], ['hospitalized', 'maybe'], ['days_to_discharge', '4000'],
      ['days_to_discharge', '2.5'], ['diagnosis', 'Seen 2026-01-05'], ['diagnosis', 'x'.repeat(121)], ['care_level', 'y'.repeat(81)], ['code', 'Yale-1'],
      ['status', 'complete'], ['mrn', '123']]) {
      expect(await code(rpc('correct_patient_clinical', PATIENT_A, field, value, 'Reason')), `${field}=${value}`).toBe('22023');
    }
    for (const reason of [null, '', '   ', 'r'.repeat(501)]) {
      expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'age', '50', reason)), String(reason)).toBe('22023');
    }
    expect(await code(rpc('correct_patient_clinical', id(9999), 'age', '50', 'Reason'))).toBe('P0002');
    const stored = await patient(PATIENT_A);
    expect(stored).toMatchObject({ age: 90, care_level: 'Above floor', diagnosis: 'Synthetic dx' });
  });

  test('an archived patient is not corrected', async () => {
    await as(db, null);
    await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [PATIENT_A]);
    await as(db, U.admin);
    expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'age', '50', 'Reason'))).toBe('55000');
  });
});

describe('risk 14: the last good read is stamped only after a good apply', () => {
  const checked = async () => { await as(db, null); return (await db.query('SELECT checked_at, refused_since FROM admin.client_clinical_sync WHERE client_id = $1', [C.A])).rows[0]; };
  const age = async () => { await as(db, null); await db.query("UPDATE admin.client_clinical_sync SET checked_at = now() - interval '3 hours', refused_since = now() WHERE client_id = $1", [C.A]); };

  test('note_clinical_sync ends a refused session but stamps nothing; a failed apply leaves the old read', async () => {
    await age();
    const before = await checked();
    await asService();
    expect(await rpc('note_clinical_sync', C.A, 'a'.repeat(64))).toBe(true);
    const after = await checked();
    expect(after.refused_since).toBeNull();
    expect(after.checked_at).toEqual(before.checked_at);
    await asService();
    expect(await code(rpc('sync_clinical_workbook', C.A, '{"not": "a list"}', 'a'.repeat(64)))).toBe('22023');
    expect((await checked()).checked_at).toEqual(before.checked_at);
  });

  test('a good apply stamps the read with the applied time; note_clinical_sync_ok stamps an unchanged read', async () => {
    await age();
    const before = await checked();
    await asService();
    await rpc('sync_clinical_workbook', C.A, JSON.stringify([{ patient: 'SYN-001', age: 41 }]), 'a'.repeat(64));
    await as(db, null);
    const applied = (await db.query("SELECT applied_at FROM admin.clinical_workbook WHERE client_id = $1 AND sha256 = $2", [C.A, 'a'.repeat(64)])).rows[0].applied_at;
    const now = await checked();
    expect(now.checked_at.getTime()).toBeGreaterThan(before.checked_at.getTime());
    expect(now.checked_at).toEqual(applied);
    await age();
    await asService();
    await rpc('note_clinical_sync_ok', C.A);
    const ok = await checked();
    expect(ok.checked_at.getTime()).toBeGreaterThan(before.checked_at.getTime());
    expect(ok.refused_since).not.toBeNull(); // refused_since is note_clinical_sync's and note_clinical_sync_refused's only
  });

  test('note_clinical_sync_ok is the service role\'s only, for a client with its source on', async () => {
    for (const who of [U.operator, U.admin, U.aAdmin]) {
      await as(db, who);
      expect(await code(rpc('note_clinical_sync_ok', C.A)), who).toBe('42501');
    }
    await asService();
    expect(await code(rpc('note_clinical_sync_ok', C.B))).toBe('55000');
  });
});

describe('risk 23: the read that stopped at the row limit is recorded for the status line', () => {
  test('note_clinical_sync_rows sets and clears rows_truncated; service role only', async () => {
    const flag = async () => { await as(db, null); return (await db.query('SELECT rows_truncated FROM admin.client_clinical_sync WHERE client_id = $1', [C.A])).rows[0].rows_truncated; };
    expect(await flag()).toBe(false);
    await asService();
    await rpc('note_clinical_sync_rows', C.A, true);
    expect(await flag()).toBe(true);
    await asService();
    await rpc('note_clinical_sync_rows', C.A, false);
    expect(await flag()).toBe(false);
    await asService();
    expect(await code(rpc('note_clinical_sync_rows', C.A, null))).toBe('22023');
    for (const who of [U.operator, U.admin]) {
      await as(db, who);
      expect(await code(rpc('note_clinical_sync_rows', C.A, true)), who).toBe('42501');
    }
  });
});

describe('risk 34: the decline email has its own kind, without an account', () => {
  test('access_declined is logged without user_id; with one it is refused; other kinds still need one', async () => {
    await asService();
    await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, reference) VALUES ('access_declined', NULL, 'the requester of AR-0001', 'Your access request', 'skipped', 'Sending is off', 'AR-0001')"); // 0070 (ASTR33): no address
    expect(await code(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('access_declined', $1, 'the requester of AR-0001', 's', 'sent')", [U.operator]))).toBe('23514');
    expect(await code(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('activation', NULL, 'a@example.test', 's', 'sent')"))).toBe('23514');
    await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('invitation', NULL, 'b@example.test', 's', 'sent')");
    expect(await code(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('access_declinedx', NULL, 'a@example.test', 's', 'sent')"))).toBe('23514');
  });
});

describe('F10: accept_invitation names the new member', () => {
  const TOKEN = 'synthetic-token-w2';
  async function invite(clientRole, labRole, email, token = TOKEN) {
    await as(db, null);
    const digest = (await db.query('SELECT admin.token_digest($1) AS d', [token])).rows[0].d;
    await db.query(`INSERT INTO admin.invitation(email, client_id, client_role, lab_role, token_sha256, expires_at, created_by)
      VALUES ($1, $2, $3, $4, $5, now() + interval '7 days', $6)`, [email, clientRole ? C.B : null, clientRole, labRole, digest, U.owner]);
    const user = id(4000 + email.length);
    await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [user, email]);
    return user;
  }

  test('a client member and a lab staff member take the name given, trimmed', async () => {
    const member = await invite('viewer', null, 'newviewer@example.test');
    await asService();
    await named('accept_invitation', { p_token: TOKEN, p_user_id: member, p_name: '  Sam  Example ' });
    await as(db, null);
    expect((await db.query('SELECT display_name FROM admin.client_member WHERE user_id = $1', [member])).rows[0].display_name).toBe('Sam Example');

    const staff = await invite(null, 'operator', 'newoperator.lab@example.test', 'second-token');
    await asService();
    await named('accept_invitation', { p_token: 'second-token', p_user_id: staff, p_name: 'Alex Example' });
    await as(db, null);
    expect((await db.query('SELECT display_name FROM admin.lab_staff WHERE user_id = $1', [staff])).rows[0].display_name).toBe('Alex Example');
  });

  test('the two-argument call still works (a random name, never the email, names the member: 0094); a bad name is refused and nothing is accepted', async () => {
    const member = await invite('viewer', null, 'plain@example.test');
    await asService();
    for (const bad of ['   ', 'n'.repeat(121)]) {
      expect(await code(named('accept_invitation', { p_token: TOKEN, p_user_id: member, p_name: bad })), bad).toBe('22023');
    }
    await as(db, null);
    expect((await db.query("SELECT accepted_at FROM admin.invitation WHERE email = 'plain@example.test'")).rows[0].accepted_at).toBeNull();
    await asService();
    await rpc('accept_invitation', TOKEN, member);
    await as(db, null);
    expect((await db.query('SELECT display_name FROM admin.client_member WHERE user_id = $1', [member])).rows[0].display_name).toMatch(/^Member [A-Z][a-z]+ [A-Z][a-z]+$/);
  });

  test('only the service role accepts for someone else', async () => {
    const member = await invite('viewer', null, 'other@example.test');
    for (const who of [U.owner, U.aAdmin]) {
      await as(db, who);
      expect(await code(named('accept_invitation', { p_token: TOKEN, p_user_id: member, p_name: 'X' })), who).toBe('42501');
    }
  });
});
