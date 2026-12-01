// 0045_patient_clinical.sql: "Receive a tube" (receive_tube, pending visits with day null), the approved clinical
// fields (apply_clinical), the workbook hash for the hourly check (note_clinical_workbook) and its lab-only email kind.
// The seed (helpers.js) has per client a study (k15) with patient SYN-00k (k16), its baseline visit (k17) and one applied
// workbook hash (k18). Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const STUDY_A = id(115), STUDY_B = id(215), PATIENT_A = id(116), VISIT_B = id(217);
const code = async (p) => p.then(() => 'ok', (e) => e.code);
const rpc = async (fn, ...args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;
async function asRole(role) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec(`SET ROLE ${role}`);
}
// Client A's order in study A (as the migration owner).
async function studyOrder() {
  await as(db, null);
  const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic intake order', $2) RETURNING id", [C.A, STUDY_A])).rows[0].id;
  return o;
}

describe('0045: receive a tube', () => {
  test('creates the patient (pending_clinical) and the visit; the same day reuses it; Day pending makes a new visit each time', async () => {
    const o = await studyOrder();
    await as(db, U.operator);
    const first = await rpc('receive_tube', STUDY_A, o, 'Yale-012', 3);
    expect(first).toMatchObject({ patient_created: true, visit_created: true });
    expect(await rpc('receive_tube', STUDY_A, o, 'yale-012', 3)).toMatchObject({ patient_id: first.patient_id, visit_id: first.visit_id, patient_created: false, visit_created: false });
    const pending1 = await rpc('receive_tube', STUDY_A, o, 'Yale-012', null);
    const pending2 = await rpc('receive_tube', STUDY_A, null, 'Yale012', null);
    expect(pending1.visit_id).not.toBe(pending2.visit_id);
    const visits = (await db.query('SELECT day, order_id FROM admin.visit WHERE patient_id = $1 ORDER BY day NULLS LAST, order_id NULLS LAST', [first.patient_id])).rows;
    expect(visits).toEqual([{ day: 3, order_id: o }, { day: null, order_id: o }, { day: null, order_id: null }]);
    expect((await db.query('SELECT code, status FROM admin.patient WHERE id = $1', [first.patient_id])).rows[0]).toEqual({ code: 'Yale-012', status: 'pending_clinical' });
  });

  test('refuses a code that is not letters and a number, an order outside the study, and anyone but lab writers', async () => {
    await as(db, U.operator);
    expect(await code(rpc('receive_tube', STUDY_A, null, '2026-01-05', 1))).toBe('22023');
    expect(await code(rpc('receive_tube', STUDY_A, null, 'Yale-012-D5', 1))).toBe('22023');
    expect(await code(rpc('receive_tube', STUDY_A, id(101), 'Yale-012', 1))).toBe('P0002'); // client A's order, in no study
    for (const who of [U.member, U.aAdmin, U.aReq]) {
      await as(db, who);
      expect(await code(rpc('receive_tube', STUDY_A, null, 'Yale-012', 1)), who).toBe('42501');
    }
    await as(db, U.operator);
    expect(await code(db.query("INSERT INTO admin.visit(client_id, patient_id) VALUES ($1, $2)", [C.A, PATIENT_A]))).toBe('42501');
  });
});

describe('0045: apply the clinical workbook', () => {
  test('fills only the allowlisted fields, dates a pending visit, sets collection times, completes the patient and keeps nothing else', async () => {
    const o = await studyOrder();
    await as(db, U.operator);
    const pending = await rpc('receive_tube', STUDY_A, o, 'SYN-001', null);
    // Smuggled keys (as if a buggy client sent them) must not be stored anywhere.
    const rows = [{
      patient: 'syn-001', mrn: 'MRN-SYN-99881', name: 'Synthetic Person', ed_date: '2031-04-17', history: 'Synthetic history text',
      disease_category: 'Type A', diagnosis: 'Synthetic diagnosis', age: 97, sex: 'female', hospitalized: true, care_level: 'Ward',
      died_in_hospital: false, days_to_discharge: 6,
      draws: [{ day: 0, collection_time: '08:30', collection_date: '2031-04-17' }, { day: 2, collection_time: '14:05' }],
      visit_days: [{ visit_id: pending.visit_id, day: 2 }],
    }, { patient: 'Yale-999', disease_category: 'Type B' }];
    const sha = 'e'.repeat(64);
    expect(await rpc('apply_clinical', STUDY_A, JSON.stringify(rows), sha))
      .toEqual({ patients_updated: 1, visits_dated: 1, times_set: 2, conflicts: 0, complete: 1, unknown: 1 });
    const patient = (await db.query('SELECT disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge, status FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0];
    expect(patient).toEqual({ disease_category: 'Type A', diagnosis: 'Synthetic diagnosis', age: 90, sex: 'female', hospitalized: true, care_level: 'Ward', died_in_hospital: false, days_to_discharge: 6, status: 'complete' });
    expect((await db.query('SELECT day, collection_time FROM admin.visit WHERE patient_id = $1 ORDER BY day', [PATIENT_A])).rows)
      .toEqual([{ day: 0, collection_time: '08:30' }, { day: 2, collection_time: '14:05' }]);
    expect((await db.query('SELECT applied_by FROM admin.clinical_workbook WHERE study_id = $1 AND sha256 = $2', [STUDY_A, sha])).rows).toEqual([{ applied_by: U.operator }]);

    // Nothing outside the allowlist reached a table or the audit log: not the MRN, the name, the history or a date.
    await as(db, null);
    const dump = JSON.stringify((await db.query(`SELECT (SELECT json_agg(p) FROM admin.patient p) AS p, (SELECT json_agg(v) FROM admin.visit v) AS v,
        (SELECT json_agg(a) FROM admin.audit_event a WHERE entity IN ('patient', 'visit', 'clinical_workbook')) AS a`)).rows[0]);
    expect(dump).not.toMatch(/MRN-SYN|Synthetic Person|Synthetic history|2031-04|Yale-999|"age":97\b/);

    // A second workbook with another value is a conflict: nothing is overwritten.
    await as(db, U.operator);
    expect(await rpc('apply_clinical', STUDY_A, JSON.stringify([{ patient: 'SYN-001', disease_category: 'Type C', draws: [{ day: 0, collection_time: '09:00' }] }])))
      .toEqual({ patients_updated: 0, visits_dated: 0, times_set: 0, conflicts: 2, complete: 0, unknown: 0 });
    expect((await db.query('SELECT disease_category FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0].disease_category).toBe('Type A');
  });

  test('cross-client is refused: client people cannot apply, and another client\'s visit or patient is never touched', async () => {
    for (const who of [U.aAdmin, U.aReq, U.member]) {
      await as(db, who);
      expect(await code(rpc('apply_clinical', STUDY_A, '[]', null)), who).toBe('42501');
    }
    await as(db, null);
    await db.query('UPDATE admin.visit SET day = NULL WHERE id = $1', [VISIT_B]); // client B's baseline, pending for the test
    await as(db, U.operator);
    const result = await rpc('apply_clinical', STUDY_A, JSON.stringify([
      { patient: 'SYN-001', visit_days: [{ visit_id: VISIT_B, day: 4 }] },
      { patient: 'SYN-002', disease_category: 'Type B' }, // client B's patient, named in client A's study
    ]), null);
    expect(result).toMatchObject({ visits_dated: 0, conflicts: 1, unknown: 1, patients_updated: 0 });
    await as(db, null);
    expect((await db.query('SELECT day FROM admin.visit WHERE id = $1', [VISIT_B])).rows[0].day).toBeNull();
    expect((await db.query("SELECT disease_category FROM admin.patient WHERE client_id = $1", [C.B])).rows).toEqual([{ disease_category: null }]);
    // Client A's people read their own clinical fields; client B's read none of A's.
    await as(db, U.bReq);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.patient WHERE study_id = $1', [STUDY_A])).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.clinical_workbook WHERE study_id = $1', [STUDY_A])).rows[0].n).toBe(0);
  });
});

describe('0045: the hourly check and its email kind', () => {
  test('note_clinical_workbook is the service role\'s, true once per new hash and false for the last applied one', async () => {
    await as(db, U.operator);
    expect(await code(rpc('note_clinical_workbook', STUDY_A, 'f'.repeat(64)))).toBe('42501');
    await asRole('service_role');
    expect(await rpc('note_clinical_workbook', STUDY_A, '1'.repeat(64))).toBe(false); // the seed's applied hash
    expect(await rpc('note_clinical_workbook', STUDY_A, 'f'.repeat(64))).toBe(true);
    expect(await rpc('note_clinical_workbook', STUDY_A, 'f'.repeat(64))).toBe(false);
    await as(db, U.operator);
    await rpc('apply_clinical', STUDY_A, '[]', 'f'.repeat(64));
    await asRole('service_role');
    expect(await rpc('note_clinical_workbook', STUDY_A, 'f'.repeat(64))).toBe(false);
    expect(await rpc('note_clinical_workbook', STUDY_A, '1'.repeat(64))).toBe(true); // back to the older file: announced again
  });

  test('clinical_workbook_changed is a lab-only kind on the matrix, the log and each person\'s switch', async () => {
    await as(db, null);
    expect((await db.query("SELECT lab_roles, client_admin, requester, client_members FROM admin.notification_rule WHERE kind = 'clinical_workbook_changed'")).rows)
      .toEqual([{ lab_roles: ['admin', 'operator'], client_admin: false, requester: false, client_members: false }]);
    await as(db, U.owner);
    expect(await code(db.query('SELECT admin.set_notification_rule($1, $2, false, true, false, false, NULL)', ['clinical_workbook_changed', ['admin']]))).toBe('22023');
    expect(await code(db.query('SELECT admin.set_notification_rule($1, $2, false, false, false, false, NULL)', ['clinical_workbook_changed', ['owner']]))).toBe('ok');
    await as(db, U.operator);
    expect(await code(db.query('SELECT admin.set_my_notification_pref($1, false)', ['clinical_workbook_changed']))).toBe('ok');
    await asRole('service_role');
    expect(await code(db.query("INSERT INTO admin.notification_log(kind, user_id, email, subject, status, error, client_id, reference) VALUES ('clinical_workbook_changed', $1, 'operator@example.test', 'Clinical workbook changed for STD001', 'skipped', 'Sending is off', $2, 'STD001')", [U.operator, C.A]))).toBe('ok');
  });
});
