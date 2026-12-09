// 0050: patient code and Atlas destination safeguards. Synthetic data only.
import { afterEach, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const validCodes = ['Yale-012', 'P19', 'SYN-002', 'D24'];
const mrnCodes = ['MR-1234567', '1234567', 'MR-12 / 34_56-7'];

const receive = (code) => db.query('SELECT admin.receive_tube($1, $2, 1) AS tube', [C.A, code]);
const mark = (on) => db.query("SELECT admin.set_sample_destination($1, 'behaviour_atlas', $2)", [id(104), on]);
const insertPatient = (code) => db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2)', [C.A, code]);
const patientCheck = async () => (await db.query(`
  SELECT convalidated FROM pg_constraint
   WHERE conrelid = 'admin.patient'::regclass AND conname = 'patient_code_not_mrn'
`)).rows;

test('tube intake rejects MRN-shaped codes with a message that omits the input', async () => {
  db = await freshDb();
  await as(db, U.operator);
  for (const code of mrnCodes) {
    await expect(receive(code)).rejects.toMatchObject({
      code: '22023', message: 'Use a patient pseudonym without a medical record number', detail: undefined,
    });
  }
});

test('visit assignment reports MRN-shaped terms under without_patient and links valid codes', async () => {
  db = await freshDb();
  const order = id(301);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [order, C.A, id(115)]);
  const rejected = [];
  for (const [index, term] of [...mrnCodes, ...validCodes].entries()) {
    const { rows: [sample] } = await db.query(`
      INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
      VALUES ($1, $2, $3, $4, $5) RETURNING sample_code
    `, [C.A, order, `Synthetic sample ${index}`, term, index === 2 ? null : 'D1']);
    if (index < mrnCodes.length) rejected.push(sample.sample_code);
  }

  await as(db, U.operator);
  const notices = [];
  const { rows: [{ report }] } = await db.query('SELECT admin.assign_order_visits($1) AS report', [order], {
    onNotice: ({ severity, message }) => {
      if (severity === 'NOTICE') notices.push(message);
    },
  });
  expect(report).toEqual({
    linked: 4, visits: 4, patients_created: 4, visits_created: 4,
    without_day: [], without_patient: rejected,
  });
  expect(notices).toEqual(['Skipped 3 samples with patient codes that resemble medical record numbers']);
  const { rows } = await db.query(`
    SELECT p.code FROM admin.sample x JOIN admin.visit v ON v.id = x.visit_id
      JOIN admin.patient p ON p.id = v.patient_id
     WHERE x.order_id = $1 ORDER BY x.sample_number
  `, [order]);
  // 0061: a person created by assignment gets the canonical spelling (P-<n>, Donor-<n>); a study's code is unchanged.
  expect(rows.map(({ code }) => code)).toEqual(['Yale-012', 'P-19', 'SYN-002', 'Donor-24']);
});

test('tube intake accepts short codes and keeps its existing normalization', async () => {
  db = await freshDb();
  await as(db, U.operator);
  // 0061: a new donor is stored Donor-<n> (the standard name), never D-<n>.
  for (const [input, expected] of [['Yale-012', 'Yale-012'], ['P19', 'P-19'], ['SYN-002', 'SYN-002'], ['D24', 'Donor-24']]) {
    const { rows: [{ tube }] } = await receive(input);
    const { rows } = await db.query('SELECT code FROM admin.patient WHERE id = $1', [tube.patient_id]);
    expect(rows).toEqual([{ code: expected }]);
  }
});

test('the patient code check is validated with clean data and rejects direct inserts', async () => {
  db = await freshDb({ seed: false, before: '0050' });
  await db.query("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic lab', 'pi_lab')", [C.A]);
  for (const code of [...validCodes, 'P123456', 'P1234A567']) await insertPatient(code);

  await applyMigrations(db, '0050');

  expect(await patientCheck()).toEqual([{ convalidated: true }]);
  for (const code of [...mrnCodes, 'P12345678']) {
    await expect(insertPatient(code)).rejects.toMatchObject({ code: '23514', constraint: 'patient_code_not_mrn' });
  }
});

test('legacy MRN-shaped patient codes keep the check unvalidated and cannot be assigned to a visit', async () => {
  db = await freshDb({ seed: false, before: '0050' });
  await db.query("INSERT INTO auth.users(id, email) VALUES ($1, 'operator@example.test')", [U.operator]);
  await db.query("INSERT INTO admin.lab_staff(user_id, role) VALUES ($1, 'operator')", [U.operator]);
  await db.query("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic lab', 'pi_lab')", [C.A]);
  await db.query("INSERT INTO admin.study(id, client_id, title) VALUES ($1, $2, 'Synthetic study')", [id(115), C.A]);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [id(101), C.A, id(115)]);
  const legacyCode = mrnCodes[0];
  const { rows: [patient] } = await db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2) RETURNING id', [C.A, legacyCode]);
  await db.query('INSERT INTO admin.visit(client_id, patient_id, day) VALUES ($1, $2, 1)', [C.A, patient.id]);
  const { rows: samples } = await db.query(`
    INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
    VALUES ($1, $2, 'Synthetic sample A', $3, 'D1'), ($1, $2, 'Synthetic sample B', $3, 'D2')
    RETURNING sample_code
  `, [C.A, id(101), legacyCode]);

  await applyMigrations(db, '0050');

  expect(await patientCheck()).toEqual([{ convalidated: false }]);
  expect((await db.query('SELECT code FROM admin.patient WHERE id = $1', [patient.id])).rows).toEqual([{ code: legacyCode }]);
  await expect(insertPatient(mrnCodes[1])).rejects.toMatchObject({ code: '23514', constraint: 'patient_code_not_mrn' });
  await as(db, U.operator);
  const { rows: [{ report }] } = await db.query('SELECT admin.assign_order_visits($1) AS report', [id(101)]);
  expect(report).toMatchObject({
    linked: 0, patients_created: 0, visits_created: 0,
    without_patient: samples.map(({ sample_code }) => sample_code),
  });
});

test('a pending day prevents manual marking for the Atlas and still allows unmarking', async () => {
  db = await freshDb();
  // A reception date (the Atlas needs one), on or before the seed's shipment of this tube (2026-01-02): 0084 (ASTR9)
  // refuses a tube received after it left.
  await db.query("UPDATE admin.visit SET received_on = '2026-01-01' WHERE id = $1", [id(117)]);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [id(117), id(104)]);
  await as(db, U.operator);
  await mark(true);
  await as(db, null);
  await db.query('UPDATE admin.visit SET day = NULL WHERE id = $1', [id(117)]);

  await as(db, U.operator);
  await mark(false);
  await expect(mark(true)).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(/day is pending/i) });
  expect((await db.query('SELECT unmarked_at IS NOT NULL AS unmarked FROM admin.sample_destination WHERE sample_id = $1', [id(104)])).rows)
    .toEqual([{ unmarked: true }]);
});
