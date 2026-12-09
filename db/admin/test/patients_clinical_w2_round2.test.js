// 0071_patients_clinical_w2_round2.sql: the round-2 review of W2 (0069, 0070), findings ASTR28, 29, 31, 32, 33, 34, 45,
// 46 and 47 (database part). ASTR45's end-to-end check is clinical_wrong_patient.test.js. The seed (helpers.js) has per
// client patient SYN-00k (k16) and client A's clinical source on. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const PATIENT_A = id(116);
const PATIENT_B = id(216);
const failure = async (p) => p.then(() => null, (e) => e);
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
let shaSeq = 0;
const nextSha = () => (++shaSeq).toString(16).padStart(64, 'a');
async function sync(rows, client = C.A) {
  await asService();
  return named('sync_clinical_workbook', { p_client_id: client, p_rows: JSON.stringify(rows), p_sha256: nextSha(), p_force: true });
}
const row = (pid, code, fields) => ({ patient_id: pid, patient: code, ...fields });

describe('fresh database', () => {
  beforeEach(async () => { db = await freshDb(); });

  describe('ASTR28: the key keeps 0069 for P, Patient, D, Donor and lowers ASCII letters only', () => {
    const key = async (t) => { await as(db, null); return (await db.query('SELECT admin.patient_code_key($1) AS k', [t])).rows[0].k; };
    test('a reserved prefix keeps its stored separator, an en dash included (0069: P–31 is not P-31)', async () => {
      expect(await key('P–31')).toBe('p–31');
      expect(await key('P-031')).toBe('p-31');
      expect(await key('Donor–09')).toBe('donor–9');
      // A study's code still folds as the receiver writes it (0070).
      for (const text of ['Yale99', 'Yale-099', 'yale 099', 'Yale–099']) expect(await key(text), text).toBe('yale-99');
    });
    test('only A-Z are lowered, whatever the database locale (sample-label.ts patientCodeKey does the same)', async () => {
      expect(await key('Éx-01')).toBe('Éx-1');
      expect(await key('éx-1')).toBe('éx-1');
      expect(await key('ÆBC-007')).toBe('Æbc-7');
    });
    test('P–31 beside P-31 is two live patients again, as in 0069', async () => {
      await as(db, null);
      await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P-31'), ($1, 'P–31')", [C.A]);
    });
  });

  describe('ASTR29: Receive a tube checks the label it split, inside the write', () => {
    test('a stored P31D5 that appeared after the page read P31D05 as P-31 on day 5: refused, nothing recorded', async () => {
      await as(db, null);
      await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P31D5')", [C.A]);
      await as(db, U.operator);
      const before = (await db.query('SELECT count(*)::int AS n FROM admin.visit')).rows[0].n;
      const refused = await failure(named('receive_tube_label', { p_label: 'P31D05', p_client_id: C.A, p_code: 'P-31', p_day: 5 }));
      expect(refused?.hint).toBe('person_label_twin');
      expect(refused?.message).toContain('P31D5');
      await as(db, null);
      expect((await db.query('SELECT count(*)::int AS n FROM admin.visit')).rows[0].n).toBe(before);
      expect((await db.query("SELECT count(*)::int AS n FROM admin.patient WHERE code = 'P-31'")).rows[0].n).toBe(0);
    });
    test('the label of the stored patient itself, or with no whole-label twin, is received as before', async () => {
      await as(db, U.operator);
      expect(await named('receive_tube_label', { p_label: 'P-31 D5', p_client_id: C.A, p_code: 'P-31', p_day: 5 })).toMatchObject({ patient_created: true });
      await as(db, null);
      await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P40D2')", [C.A]);
      await as(db, U.operator);
      expect(await named('receive_tube_label', { p_label: 'P40D02', p_client_id: C.A, p_code: 'P40D2', p_day: null })).toMatchObject({ patient_created: false });
    });
    test('a twin whose code looks like a record number is refused without naming it', async () => {
      await as(db, null);
      await db.exec('ALTER TABLE admin.patient DROP CONSTRAINT patient_code_not_mrn');
      await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P31D0000005')", [C.A]);
      await as(db, U.operator);
      const refused = await failure(named('receive_tube_label', { p_label: 'P31D5', p_client_id: C.A, p_code: 'P-31', p_day: 5 }));
      expect(refused?.hint).toBe('person_label_twin');
      expect(`${refused?.message} ${refused?.detail ?? ''}`).not.toContain('0000005');
    });
  });

  describe('ASTR34: the bare-number refusal never names a record-number-like stored code', () => {
    test('a stored 0000031 is not quoted when P-31 is received', async () => {
      await as(db, null);
      await db.exec('ALTER TABLE admin.patient DROP CONSTRAINT patient_code_not_mrn');
      await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, '0000031')", [C.A]);
      await as(db, U.operator);
      const refused = await failure(named('receive_tube', { p_client_id: C.A, p_code: 'P-31', p_day: 2 }));
      expect(refused?.code).toBe('21000');
      expect(`${refused?.message} ${refused?.detail ?? ''}`).not.toContain('0000031');
    });
  });

  describe('ASTR32: no audit row keeps a record-number-like clinical value', () => {
    const LEGACY = 'Seen as MRN 1234567';
    test('correcting a historical diagnosis: neither the patient row\'s audit nor the correction\'s keeps it', async () => {
      await as(db, null);
      await db.query('UPDATE admin.patient SET diagnosis = $1 WHERE id = $2', [LEGACY, PATIENT_A]);
      await as(db, U.owner);
      await named('correct_patient_clinical', { p_patient: PATIENT_A, p_field: 'diagnosis', p_value: 'Sepsis', p_reason: 'Historical value' });
      await as(db, null);
      const audited = (await db.query("SELECT entity, before::text AS b, after::text AS a FROM admin.audit_event WHERE entity_id = $1 AND id > (SELECT max(id) - 50 FROM admin.audit_event)", [PATIENT_A])).rows;
      expect(audited.length).toBeGreaterThan(0);
      for (const event of audited) expect(`${event.entity} ${event.b} ${event.a}`).not.toContain('1234567');
    });
    test('the import and the sync never store a record-number-like text value', async () => {
      const code = (await patient(PATIENT_A)).code;
      await as(db, U.operator);
      await named('apply_clinical', { p_client_id: C.A, p_rows: JSON.stringify([{ patient: code, diagnosis: LEGACY, disease_category: 'MRN: 765-4321' }]), p_sha256: null });
      await sync([{ patient: code, care_level: 'chart 1234567' }]);
      const p = await patient(PATIENT_A);
      expect([p.diagnosis, p.disease_category, p.care_level]).toEqual([null, null, null]);
    });
  });

  describe('ASTR45: a row with the patient\'s id is applied to that patient of that client only', () => {
    test('another client\'s id, an archived patient\'s id or an id whose code differs: unknown, nothing written', async () => {
      const codeA = (await patient(PATIENT_A)).code;
      const codeB = (await patient(PATIENT_B)).code;
      await as(db, null);
      const other = (await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-5') RETURNING id", [C.A])).rows[0].id;
      await as(db, U.operator);
      const result = await named('apply_clinical', { p_client_id: C.A, p_rows: JSON.stringify([
        row(PATIENT_B, codeB, { diagnosis: 'One' }), row(PATIENT_B, codeA, { diagnosis: 'Two' }), row(other, codeA, { diagnosis: 'Three' }),
        row('not-a-uuid', codeA, { diagnosis: 'Four' }),
      ]), p_sha256: null });
      expect(result).toMatchObject({ unknown: 4, patients_updated: 0 });
      for (const pid of [PATIENT_A, PATIENT_B, other]) expect((await patient(pid)).diagnosis).toBeNull();
      await as(db, U.operator);
      expect(await named('apply_clinical', { p_client_id: C.A, p_rows: JSON.stringify([row(PATIENT_A, codeA, { diagnosis: 'Five' })]), p_sha256: null }))
        .toMatchObject({ unknown: 0, patients_updated: 1 });
      expect((await patient(PATIENT_A)).diagnosis).toBe('Five');
    });
  });

  describe('ASTR31, ASTR46, ASTR47: a corrected field is held, without any digest of its value', () => {
    async function correct(field, value, pid = PATIENT_A) {
      await as(db, U.owner);
      return named('correct_patient_clinical', { p_patient: pid, p_field: field, p_value: value, p_reason: 'Checked with the clinicians' });
    }
    test('no table keeps a digest of a corrected value (ASTR46)', async () => {
      await as(db, null);
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'admin' AND column_name ~ 'sha256|digest|hash' AND table_name ~ 'hold'")).rows[0].n).toBe(0);
      expect((await db.query("SELECT to_regclass('admin.clinical_correction_hold') AS t")).rows[0].t).toBeNull();
    });
    test('a cleared value that comes back from a workbook is a conflict, never a fill (ASTR31)', async () => {
      const code = (await patient(PATIENT_A)).code;
      await as(db, null);
      await db.query("UPDATE admin.patient SET age = 41, sex = 'female' WHERE id = $1", [PATIENT_A]);
      await correct('age', '');
      await correct('sex', 'male');
      const result = await sync([{ patient: code, patient_id: PATIENT_A, age: 41, sex: 'female' }]);
      expect(result).toMatchObject({ patients_updated: 0, conflicts: 2 });
      expect(await patient(PATIENT_A)).toMatchObject({ age: null, sex: 'male' });
      // Another value from the hospital for the cleared field: also a conflict, the lab confirms it by a correction.
      expect(await sync([{ patient: code, patient_id: PATIENT_A, age: 43 }])).toMatchObject({ patients_updated: 0, conflicts: 1 });
      await correct('age', '43');
      expect((await patient(PATIENT_A)).age).toBe(43);
    });
    test('the preview reads the holds: admin.clinical_holds for lab staff, the sync snapshot for the service role (ASTR47)', async () => {
      await as(db, null);
      await db.query('UPDATE admin.patient SET age = 41 WHERE id = $1', [PATIENT_A]);
      await correct('age', '');
      await as(db, U.operator);
      expect(await named('clinical_holds', { p_client_id: C.A })).toEqual([{ patient_id: PATIENT_A, field: 'age' }]);
      await as(db, U.aAdmin);
      expect((await failure(named('clinical_holds', { p_client_id: C.A })))?.code).toBe('42501');
      await asService();
      const snapshot = await named('clinical_sync_snapshot', { p_client_id: C.A });
      expect(snapshot.patients.find((p) => p.id === PATIENT_A).held).toEqual(['age']);
      await as(db, null);
      const extra = (await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-5') RETURNING id", [C.A])).rows[0].id;
      await asService();
      expect((await named('clinical_sync_snapshot', { p_client_id: C.A })).patients.find((p) => p.id === extra).held).toEqual([]);
    });
  });
});

describe('ASTR31: holds rebuilt from the corrections made under 0069', () => {
  test('a diagnosis cleared under 0069 is not filled back by the first sync after 0070 and 0071', async () => {
    db = await freshDb({ before: '0070', seed: false });
    await seedAll(db);
    await as(db, null);
    await db.query("UPDATE admin.patient SET diagnosis = 'Asthma' WHERE id = $1", [PATIENT_A]);
    await as(db, U.owner);
    await named('correct_patient_clinical', { p_patient: PATIENT_A, p_field: 'diagnosis', p_value: '', p_reason: 'Entered for the wrong person' });
    await as(db, null);
    await applyMigrations(db, '0070');
    const code = (await patient(PATIENT_A)).code;
    const result = await sync([{ patient: code, patient_id: PATIENT_A, diagnosis: 'Asthma' }]);
    expect((await patient(PATIENT_A)).diagnosis).toBeNull();
    expect(result).toMatchObject({ patients_updated: 0, conflicts: 1 });
  });
});

describe('ASTR33: 0069-0071 apply over a database with historical rows (as staging and production are, at 0068)', () => {
  test('every notification kind of 0068 with addresses, legacy patient pairs and clinical values: the migrations apply', async () => {
    db = await freshDb({ before: '0069', seed: false });
    await seedAll(db);
    await as(db, null);
    const kinds = ['request_answered', 'dataset_released', 'order_requested', 'access_requested', 'activation', 'shipment_received', 'gate_failed',
      'batch_acquired', 'results_missing', 'clinical_workbook_changed'];
    for (const kind of kinds) {
      await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ($1, $2, 'robin@larch.example.test', 'A subject', 'sent')", [kind, U.operator]);
    }
    await db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error) VALUES ('invitation', NULL, 'new.person@larch.example.test', 'Invitation', 'failed', 'refused by robin@larch.example.test')");
    // Legacy codes 0061 keeps live (P31 beside P-31, Patient-32 beside P-32), a historical clinical value.
    await db.query("INSERT INTO admin.patient(client_id, code, diagnosis, age) VALUES ($1, 'P31', 'Asthma', 41), ($1, 'P-31', NULL, NULL), ($1, 'Patient-32', NULL, NULL), ($1, 'P-32', NULL, NULL), ($2, 'P31', NULL, NULL)", [C.A, C.B]);
    const addressed = async () => (await db.query("SELECT count(*)::int AS n FROM admin.notification_log WHERE email LIKE '%@%'")).rows[0].n;
    const before = await addressed();
    await applyMigrations(db, '0069');
    expect(await addressed()).toBe(before);
    expect((await db.query("SELECT count(*)::int AS n FROM admin.patient WHERE code IN ('P31', 'P-31', 'Patient-32', 'P-32') AND archived_at IS NULL")).rows[0].n).toBe(5);
    // The 0070 check is in force for new rows.
    expect((await failure(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status) VALUES ('access_declined', NULL, 'robin@larch.example.test', 's', 'sent')")))?.code).toBe('23514');
  });
});
