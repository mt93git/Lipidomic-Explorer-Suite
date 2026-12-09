// 0070_patients_clinical_w2_fixes.sql: the round-1 review of W2 (0069), findings ASTR28, 31, 32, 33, 34, 36, 38 and 40.
// The seed (helpers.js) has per client patient SYN-00k (k16), client A's clinical source on, and a pending access
// request (id 700, AR-0001). Synthetic data only.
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
const patientCode = async (pid) => (await patient(pid)).code;

describe('ASTR28: the key reads a study code as the receiver writes it', () => {
  test('separators, case, JavaScript whitespace and leading zeros fold; a kind prefix keeps its own spelling', async () => {
    await as(db, null);
    const key = async (t) => (await db.query('SELECT admin.patient_code_key($1) AS k', [t])).rows[0].k;
    for (const text of ['Yale99', 'Yale-099', 'yale 099', 'YALE_99', 'Yale.0099', '\tYale-99\n', 'Yale–099']) expect(await key(text), text).toBe('yale-99');
    expect(await key('Yale-100')).toBe('yale-100');
    expect(await key('P31D05')).toBe('p31d5');
    expect(await key('0031')).toBe('31');
    // P/Patient and D/Donor are one person through admin.person_key (0061), never through this index: their separator
    // stays as stored, so 0061's legacy pairs (P31 beside P-31) stay possible.
    expect(await key('Patient-031')).toBe('patient-31');
    expect(await key('P-31')).toBe('p-31');
    expect(await key('P31')).toBe('p31');
    expect(await key('Donor_009')).toBe('donor_9');
  });

  test('a live legacy Yale99 refuses Yale-099 in the table, at reception and at the order link, naming Yale99', async () => {
    await as(db, null);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale99')", [C.A]);
    expect(await code(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-099')", [C.A]))).toBe('23505');
    await as(db, U.operator);
    for (const text of ['Yale099', 'Yale-099', 'yale 0099']) {
      const refused = await failure(named('receive_tube', { p_client_id: C.A, p_code: text, p_day: 3 }));
      expect(refused?.hint, text).toBe('person_zero_variant');
      expect(refused?.detail, text).toBe('Yale99');
    }
    // Same number as written: the same person under admin.person_key (0061), received on the stored code.
    expect(await named('receive_tube', { p_client_id: C.A, p_code: 'Yale 99', p_day: 3 })).toMatchObject({ patient_created: false });
    await as(db, null);
    await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
    await db.query("UPDATE admin.sample SET visit_id = NULL, patient_term = 'Yale-099', time_point_term = 'D0' WHERE id = $1", [id(103)]);
    await as(db, U.operator);
    const result = await rpc('assign_order_visits', id(101));
    expect(result.refused?.[0]?.reason).toContain('Yale99');
    await as(db, null);
    expect((await db.query("SELECT code FROM admin.patient WHERE client_id = $1 AND code ILIKE 'yale%'", [C.A])).rows.map((r) => r.code)).toEqual(['Yale99']);
  });
});

describe('ASTR34: a record-number-like stored code is never disclosed by a zero-variant refusal', () => {
  const LEGACY = 'Yale-0012345';
  async function legacy() {
    await as(db, null);
    // 0050 left patient_code_not_mrn unvalidated where such historical rows existed: as such a database.
    await db.exec('ALTER TABLE admin.patient DROP CONSTRAINT patient_code_not_mrn');
    await db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2)', [C.A, LEGACY]);
  }

  test('receive_tube refuses Yale-12345 with a generic message, no detail', async () => {
    await legacy();
    await as(db, U.operator);
    const refused = await failure(named('receive_tube', { p_client_id: C.A, p_code: 'Yale-12345', p_day: 3 }));
    expect(refused?.code).toBe('23505');
    expect(refused?.hint).toBe('person_zero_variant');
    expect(refused?.detail ?? '').toBe('');
    expect(JSON.stringify([refused?.message, refused?.detail, refused?.where])).not.toContain('0012345');
  });

  test('assign_order_visits refuses its samples without repeating the stored code', async () => {
    await legacy();
    await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
    await db.query("UPDATE admin.sample SET visit_id = NULL, patient_term = 'Yale-12345', time_point_term = 'D0' WHERE id = $1", [id(103)]);
    await as(db, U.operator);
    const result = await rpc('assign_order_visits', id(101));
    expect(result.refused).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('0012345');
    await as(db, null);
    const stored = (await db.query('SELECT reason FROM admin.sample_link_refusal WHERE sample_id = $1 AND cleared_at IS NULL', [id(103)])).rows[0].reason;
    expect(stored).toMatch(/leading zeros/);
    expect(stored).not.toContain('0012345');
  });
});

describe('ASTR31: a hand correction wins over later syncs of the value it replaced', () => {
  const fill = async () => {
    await as(db, null);
    await db.query(`UPDATE admin.patient SET disease_category = 'Type A', diagnosis = 'Synthetic dx', age = 41, sex = 'male',
      hospitalized = false, care_level = 'Floor', status = 'complete' WHERE id = $1`, [PATIENT_A]);
  };
  const ROW = async (extra = {}) => ({ patient: await patientCode(PATIENT_A), disease_category: 'Type A', diagnosis: 'Synthetic dx', age: 41, sex: 'male',
    hospitalized: false, care_level: 'Floor', ...extra });
  const sync = async (rows, sha, force = false) => { await asService(); return rpc('sync_clinical_workbook', C.A, JSON.stringify(rows), sha, force); };

  test('a cleared diagnosis stays cleared when the same workbook (or another with the same value) is applied again', async () => {
    await fill();
    const row = await ROW();
    await sync([row], 'a'.repeat(64));
    await as(db, U.admin);
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'diagnosis', '', 'Attributed to the wrong patient')).toMatchObject({ status: 'pending_clinical' });
    await sync([row], 'a'.repeat(64), true);
    await sync([row], 'b'.repeat(64));
    await sync([{ ...row, diagnosis: '  synthetic   DX ' }], 'c'.repeat(64));
    expect(await patient(PATIENT_A)).toMatchObject({ diagnosis: null, status: 'pending_clinical' });
    // 0071 (ASTR31 round 2): the hospital writes another value: the corrected field is held, so it is a conflict the
    // lab confirms by correcting the field, never a silent fill.
    expect(await sync([{ ...row, diagnosis: 'Synthetic dx 2' }], 'd'.repeat(64))).toMatchObject({ conflicts: 1, patients_updated: 0 });
    expect(await patient(PATIENT_A)).toMatchObject({ diagnosis: null, status: 'pending_clinical' });
  });

  test('a corrected age is never refilled with the old one, and the lab may restore it by hand', async () => {
    await fill();
    await as(db, U.owner);
    await rpc('correct_patient_clinical', PATIENT_A, 'age', '50', 'Typo in the workbook');
    await rpc('correct_patient_clinical', PATIENT_A, 'age', '', 'Unsure: cleared');
    const row = await ROW();
    // 0071 (ASTR31, ASTR46 round 2): the field is held, without any value: the workbook's 41 is a conflict, not a fill.
    const answer = await sync([row], 'e'.repeat(64));
    expect(answer).toMatchObject({ conflicts: 1, patients_updated: 0 });
    expect((await patient(PATIENT_A)).age).toBeNull();
    await sync([{ ...row, age: 50 }], 'f'.repeat(64));
    expect((await patient(PATIENT_A)).age).toBeNull();
    // The lab restores it by hand; the field stays held, its row keeps no value.
    await as(db, U.owner);
    await rpc('correct_patient_clinical', PATIENT_A, 'age', '41', 'Checked with the clinician');
    await as(db, null);
    expect((await patient(PATIENT_A)).age).toBe(41);
    const held = (await db.query('SELECT * FROM admin.clinical_field_hold WHERE patient_id = $1', [PATIENT_A])).rows;
    expect(held.map((h) => h.field)).toEqual(['age']);
    expect(JSON.stringify(held)).not.toMatch(/"(41|50)"/);
  });

  test('the manual import (apply_clinical) respects the hold too; the hold table is not readable through the API', async () => {
    await fill();
    const row = await ROW();
    await as(db, U.admin);
    await rpc('correct_patient_clinical', PATIENT_A, 'sex', '', 'Wrong sex copied');
    await rpc('apply_clinical', C.A, JSON.stringify([row]), 'a'.repeat(64));
    expect((await patient(PATIENT_A)).sex).toBeNull();
    for (const who of [U.admin, U.aAdmin]) {
      await as(db, who);
      expect(await code(db.query('SELECT * FROM admin.clinical_field_hold')), who).toBe('42501');
    }
  });
});

describe('ASTR32: no record-number-like text reaches the correction audit', () => {
  test('a reason or a text value that looks like a record number is refused without quoting it; nothing is written', async () => {
    await as(db, U.admin);
    for (const [field, value, reason] of [['age', '50', 'Copied from MRN 1234567'], ['age', '50', 'chart 12-34-567'], ['diagnosis', 'Seen as 1234567', 'Reason'],
      ['disease_category', 'Type 12.345.67', 'Reason'], ['care_level', 'Bed 1 234 567', 'Reason']]) {
      const refused = await failure(rpc('correct_patient_clinical', PATIENT_A, field, value, reason));
      expect(refused?.code, `${field} ${value} ${reason}`).toBe('22023');
      expect(refused?.message).not.toMatch(/[0-9]{3}/);
    }
    await as(db, null);
    expect((await db.query("SELECT count(*)::int AS n FROM admin.audit_event WHERE entity = 'clinical_correction'")).rows[0].n).toBe(0);
  });

  test('an old value that looks like a record number is not copied into the audit', async () => {
    await as(db, null);
    await db.query("UPDATE admin.patient SET diagnosis = 'Ref 1234567' WHERE id = $1", [PATIENT_A]);
    await as(db, U.admin);
    await rpc('correct_patient_clinical', PATIENT_A, 'diagnosis', 'Synthetic dx', 'The workbook cell held a reference');
    await as(db, null);
    const row = (await db.query("SELECT before::text AS b, after::text AS a FROM admin.audit_event WHERE entity = 'clinical_correction'")).rows[0];
    expect(row.b + row.a).not.toContain('1234567');
    expect(JSON.parse(row.b)).toEqual({ field: 'diagnosis', value: 'hidden: it looks like a record number' });
  });
});

describe('ASTR36: days to discharge needs digits after its prefix', () => {
  test('"day", "D" and "d " are refused; "D 4" is 4; an empty value still clears', async () => {
    await as(db, null);
    await db.query('UPDATE admin.patient SET hospitalized = true, days_to_discharge = 7 WHERE id = $1', [PATIENT_A]);
    await as(db, U.admin);
    for (const value of ['day', 'D', 'd ', 'Day -', 'dd4']) {
      expect(await code(rpc('correct_patient_clinical', PATIENT_A, 'days_to_discharge', value, 'Reason')), value).toBe('22023');
    }
    expect((await patient(PATIENT_A)).days_to_discharge).toBe(7);
    await as(db, U.admin);
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'days_to_discharge', 'D 4', 'Reason')).toMatchObject({ new: 4 });
    expect(await rpc('correct_patient_clinical', PATIENT_A, 'days_to_discharge', '  ', 'Reason')).toMatchObject({ new: null });
  });
});

describe('ASTR33: the decline email log keeps no address', () => {
  test('access_declined rows carry the reference and an anonymous recipient; an address is refused', async () => {
    await asService();
    await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, reference) VALUES ('access_declined', NULL, 'the requester of AR-0001', 'Your access request', 'skipped', 'Sending is off', 'AR-0001')");
    expect(await code(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, reference) VALUES ('access_declined', NULL, 'robin@larch.example.test', 's', 'skipped', 'off', 'AR-0001')"))).toBe('23514');
    // Other kinds keep their address.
    await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('invitation', NULL, 'b@example.test', 's', 'sent')");
  });
});

describe('ASTR40: decline_access_request returns who to answer, from the row it locked', () => {
  test('the email, the name and the reference of the declined request; still Owner or Admin only', async () => {
    await as(db, U.operator);
    expect(await code(rpc('decline_access_request', id(700), 'Synthetic: not a service we offer'))).toBe('42501');
    await as(db, U.owner);
    const answer = await rpc('decline_access_request', id(700), 'Synthetic: not a service we offer');
    expect(answer).toEqual({ email: 'robin@larch.example.test', full_name: 'Robin Example', reference: 'AR-0001' });
    expect(await code(rpc('decline_access_request', id(700), 'Again'))).toBe('PT409');
  });
});

describe('ASTR38: an existing account names itself when it accepts', () => {
  const TOKEN = 'synthetic-token-w2-fixes';
  const ME = id(4321);
  async function existingAccount() {
    await as(db, null);
    await db.query("INSERT INTO auth.users(id, email) VALUES ($1, 'sam.existing@example.test')", [ME]);
    await db.query("INSERT INTO admin.client_member(client_id, user_id, role, display_name) VALUES ($1, $2, 'viewer', 'Sam In Cedar')", [C.A, ME]);
    const digest = (await db.query('SELECT admin.token_digest($1) AS d', [TOKEN])).rows[0].d;
    await db.query(`INSERT INTO admin.invitation(email, client_id, client_role, lab_role, token_sha256, expires_at, created_by)
      VALUES ('sam.existing@example.test', $1, 'viewer', NULL, $2, now() + interval '7 days', $3)`, [C.B, digest, U.owner]);
  }
  const names = async () => { await as(db, null); return (await db.query('SELECT client_id, display_name FROM admin.client_member WHERE user_id = $1 ORDER BY client_id', [ME])).rows; };

  test('the name goes on the membership just accepted only', async () => {
    await existingAccount();
    await as(db, ME);
    await named('accept_my_invitation', { p_token: TOKEN, p_name: '  Sam   Example ' });
    expect(await names()).toEqual([{ client_id: C.A, display_name: 'Sam In Cedar' }, { client_id: C.B, display_name: 'Sam Example' }]);
  });

  test('a bad name is refused before anything is accepted; the one-argument call still works', async () => {
    await existingAccount();
    await as(db, ME);
    for (const bad of ['  ', 'n'.repeat(121)]) expect(await code(named('accept_my_invitation', { p_token: TOKEN, p_name: bad })), bad).toBe('22023');
    await as(db, null);
    expect((await db.query("SELECT accepted_at FROM admin.invitation WHERE email = 'sam.existing@example.test'")).rows[0].accepted_at).toBeNull();
    await as(db, ME);
    await rpc('accept_my_invitation', TOKEN);
    expect((await names()).map((r) => r.client_id)).toEqual([C.A, C.B]);
  });
});
