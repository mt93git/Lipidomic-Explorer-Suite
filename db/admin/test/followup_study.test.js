// 0043_followup_study.sql: studies group a client's orders; patients (pseudonyms) and visits (study days) are created
// from the samples' patient and time point terms by admin.assign_order_visits. Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

// The same cases as frontends/admin/tests/study.test.ts (visitDay): both parsers must agree.
const DAYS = [
  ['D7', 7, null], ['Day 7', 7, null], ['d07', 7, null], ['day_7', 7, null], ['7', 7, null], ['D0', 0, null],
  ['D-3', -3, null], ['Day -3', -3, null], ['-3', -3, null],
  ['BL', 0, 'BL'], ['T0', 0, 'T0'], ['baseline', 0, 'baseline'], [' Baseline ', 0, 'Baseline'],
  ['Crisis', null, 'Crisis'], ['T1', null, 'T1'], ['W2', null, 'W2'], ['', null, null], [null, null, null],
];

const rpc = async (fn, ...args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;

// A fresh order of client A (as the migration owner) with the given samples [full_name, patient_term, time_point_term, matrix].
async function orderWith(samples) {
  await as(db, null);
  const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title) VALUES ($1, 'Synthetic follow-up order') RETURNING id", [C.A])).rows[0].id;
  for (const [name, patient, time, matrix] of samples) {
    await db.query('INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term, matrix) VALUES ($1, $2, $3, $4, $5, $6)', [C.A, o, name, patient, time, matrix]);
  }
  return o;
}

describe('0043: day parser', () => {
  test('visit_day and visit_label read D7, Day 7, d07, 7, D-3, BL, T0 and baseline; anything else has no day', async () => {
    db = await freshDb({ seed: false });
    for (const [term, day, label] of DAYS) {
      const row = (await db.query('SELECT admin.visit_day($1) AS day, admin.visit_label($1) AS label', [term])).rows[0];
      expect(row, String(term)).toEqual({ day, label });
    }
  });
});

describe('0043: studies, patients, visits', () => {
  test('a lab writer creates a study (STD code), puts an order in it, and assignment creates patients and visits', async () => {
    db = await freshDb();
    const o = await orderWith([
      ['Y1_BL_plasma', 'Yale-001', 'BL', 'plasma'],
      ['Y1_BL_neutro', 'yale-001', 'Day 0', 'neutrophils'], // same draw, other matrix: same patient and visit
      ['Y1_D7_plasma', 'Yale-001', 'D7', 'plasma'],
      ['Y2_D7_plasma', 'Yale-002', 'd07', 'plasma'],
      ['Y2_Dm3_plasma', 'Yale-002', 'D-3', 'plasma'],
      ['Y2_crisis', 'Yale-002', 'Crisis', 'plasma'],
      ['NoPatient_D14', '  ', 'D14', 'plasma'],
    ]);
    await as(db, U.operator);
    const study = await rpc('create_study', C.A, '  Synthetic SCD follow-up ');
    await rpc('set_order_study', o, study);
    const report = await rpc('assign_order_visits', o);
    expect(report).toEqual({
      linked: 5, visits: 4, patients_created: 2, visits_created: 4,
      without_day: [{ sample_code: expect.stringMatching(/-S006$/), time_point_term: 'Crisis' }],
      without_patient: [expect.stringMatching(/-S007$/)],
    });

    await as(db, null);
    expect((await db.query('SELECT code, title, client_id FROM admin.study WHERE id = $1', [study])).rows).toEqual([{ code: 'STD003', title: 'Synthetic SCD follow-up', client_id: C.A }]);
    expect((await db.query('SELECT p.code, p.status, v.day, v.label FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE p.client_id = $1 AND p.code LIKE $2 ORDER BY p.code, v.day', [C.A, 'Yale-%'])).rows).toEqual([
      { code: 'Yale-001', status: 'pending_clinical', day: 0, label: 'BL' },
      { code: 'Yale-001', status: 'pending_clinical', day: 7, label: null },
      { code: 'Yale-002', status: 'pending_clinical', day: -3, label: null },
      { code: 'Yale-002', status: 'pending_clinical', day: 7, label: null },
    ]);
    const draw = (await db.query("SELECT DISTINCT visit_id FROM admin.sample WHERE order_id = $1 AND full_name LIKE 'Y1_BL_%'", [o])).rows;
    expect(draw).toHaveLength(1);

    // A second order of the same study reuses the patients and visits; running again creates nothing.
    const o2 = await orderWith([['Y1_D14_plasma', 'YALE-001', 'Day 14', 'plasma'], ['Y2_D7_mono', 'Yale-002', 'D7', 'monocytes']]);
    await as(db, U.operator);
    await rpc('set_order_study', o2, study);
    expect(await rpc('assign_order_visits', o2)).toMatchObject({ linked: 2, visits: 2, patients_created: 0, visits_created: 1 });
    expect(await rpc('assign_order_visits', o)).toMatchObject({ linked: 5, visits: 4, patients_created: 0, visits_created: 0 });
    await as(db, null);
    // 0047: the patients are the client's (no study on the patient row).
    expect((await db.query("SELECT count(*)::int AS n FROM admin.patient WHERE client_id = $1 AND code LIKE 'Yale-%' AND study_id IS NULL", [C.A])).rows[0].n).toBe(2);
  });

  test('refusals: client roles, another client\'s study, an order outside a study, a date as a pseudonym', async () => {
    db = await freshDb();
    for (const user of [U.aAdmin, U.aReq, U.aView, U.member]) {
      await as(db, user);
      await expect(rpc('create_study', C.A, 'Synthetic study'), String(user)).rejects.toThrow();
      await expect(rpc('set_order_study', id(101), id(115)), String(user)).rejects.toThrow();
      await expect(rpc('assign_order_visits', id(101)), String(user)).rejects.toThrow();
      await expect(db.query("INSERT INTO admin.study(client_id, title) VALUES ($1, 'Direct')", [C.A]), String(user)).rejects.toThrow(/permission denied/);
    }
    await as(db, U.operator);
    await expect(rpc('set_order_study', id(101), id(215))).rejects.toThrow(/study not found for the client of order/);
    await expect(rpc('assign_order_visits', id(101))).rejects.toThrow(/is not in a study/);
    await expect(rpc('create_study', C.A, '   ')).rejects.toThrow(/Enter the study title/);
    await expect(db.query('SELECT admin.visit_day($1)', ['D7'])).rejects.toThrow(/permission denied/);
    await as(db, null);
    await expect(db.query("INSERT INTO admin.patient(client_id, study_id, code) VALUES ($1, $2, '2026-03-01')", [C.A, id(115)])).rejects.toThrow(/check constraint/);
    await expect(db.query("INSERT INTO admin.visit(client_id, patient_id, day) VALUES ($1, $2, 0)", [C.A, id(116)])).rejects.toThrow(/unique/);
    // An order cannot point at another client's study, even written directly.
    await expect(db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(215), id(101)])).rejects.toThrow(/foreign key/);
  });

  test('a client\'s viewer reads its own study and the order\'s study_id, but no patient or visit (0056: lab staff only)', async () => {
    db = await freshDb();
    await as(db, U.operator);
    await rpc('set_order_study', id(101), id(115));
    await as(db, U.aView);
    expect((await db.query('SELECT study_id FROM admin."order" WHERE id = $1', [id(101)])).rows).toEqual([{ study_id: id(115) }]);
    expect((await db.query('SELECT code FROM admin.study')).rows).toEqual([{ code: 'STD001' }]);
    expect((await db.query('SELECT code FROM admin.patient')).rows).toEqual([]);
    expect((await db.query('SELECT id FROM admin.visit')).rows).toEqual([]);
  });
});
