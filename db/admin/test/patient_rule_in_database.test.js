// 0061: the patient naming rule and create-only inside the database (review of 2026-12-04, findings 1, 2, 4, 5, 9
// and the reception idempotency key). Every writer of a person (admin.receive_tube, admin.assign_order_visits) resolves
// the text with one client-scoped resolver that mirrors personKey of frontends/admin/src/lib/sample-label.ts. The
// two-session race of finding 1 runs against a real PostgreSQL in patient_rule_two_sessions.sh. Synthetic data only.
import { afterEach, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const atlas = 'behaviour_atlas';
const date = '2099-03-01';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
// admin.receive_tube with named parameters, as PostgREST calls it.
async function receive(params) {
  const names = Object.keys(params);
  const sql = `SELECT admin.receive_tube(${names.map((name, i) => `${name} => $${i + 1}`).join(', ')}) AS tube`;
  return (await one(sql, Object.values(params))).tube;
}
const tube = (code, day, more = {}) => receive({ p_client_id: C.A, p_code: code, p_day: day, ...more });
const legacy = async (code) => {
  await as(db, null);
  const { id: patientId } = await one('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2) RETURNING id', [C.A, code]);
  await as(db, U.operator);
  return patientId;
};
const codes = async () => {
  await as(db, null);
  const rows = (await db.query('SELECT code FROM admin.patient WHERE client_id = $1 ORDER BY code', [C.A])).rows.map(r => r.code);
  await as(db, U.operator);
  return rows;
};
const visitsOf = async (patientId) => {
  await as(db, null);
  const rows = (await db.query('SELECT day, tube_token FROM admin.visit WHERE patient_id = $1 ORDER BY day', [patientId])).rows;
  await as(db, U.operator);
  return rows;
};
const counts = async () => {
  await as(db, null);
  const row = await one(`SELECT (SELECT count(*)::int FROM admin.patient) AS patients, (SELECT count(*)::int FROM admin.visit) AS visits,
    (SELECT count(*)::int FROM admin.audit_event) AS audit, (SELECT revision::text FROM admin.atlas_registry_revision) AS revision`);
  await as(db, U.operator);
  return row;
};

test('the SQL person key mirrors personKey of sample-label.ts', async () => {
  db = await freshDb({ seed: false });
  const key = async (text) => (await one('SELECT admin.person_key($1) AS k', [text])).k;
  const standard = async (text) => (await one('SELECT admin.person_standard_code($1) AS s', [text])).s;
  // Any dash, any case, spaces, underscore or dot between the parts, leading zeros: one person of a kind.
  for (const text of ['P-31', 'p31', 'P031', 'Patient-31', 'PATIENT_031', 'patient.31', 'P 31', 'P–31', 'P−31', ' P-31 ']) {
    expect(await key(text), text).toBe('patient:31');
  }
  for (const text of ['D-24', 'd24', 'Donor-024', 'DONOR 24', 'donor_24']) expect(await key(text), text).toBe('donor:24');
  expect(await key('P-3')).toBe('patient:3');
  expect(await key('P-0')).toBe('patient:0');
  // A study's own prefix keeps its number as written, ignoring case; PT is not P.
  expect(await key('Yale012')).toBe('yale-012');
  expect(await key('YALE 012')).toBe('yale-012');
  expect(await key('PT-31')).toBe('pt-31');
  // A number alone has no kind; text that is not letters and a number is itself, ignoring case; P31D5 is one code.
  expect(await key('31')).toBe('31');
  expect(await key(' 0031 ')).toBe('0031');
  expect(await key('Mouse A')).toBe('mouse a');
  expect(await key('P31D5')).toBe('p31d5');
  // The canonical spelling given to a NEW person.
  expect(await standard('patient_031')).toBe('P-31');
  expect(await standard('d-24')).toBe('Donor-24');
  expect(await standard('Yale 012')).toBe('Yale-012');
  expect(await standard('31')).toBeNull();
  expect(await standard('P31D5')).toBeNull();
  expect(await standard('P-1234567')).toBeNull();
});

test('finding 1: a create-only reception is refused inside the write when the person exists by then', async () => {
  db = await freshDb();
  await as(db, U.operator);
  const first = await tube('P-50', 0, { p_create_only: true, p_requested_for: [atlas], p_received_on: date });
  expect(first).toMatchObject({ patient_created: true, visit_created: true });
  const before = await counts();
  // The second tab read the roster before the first write and still asks to create P-50 (any spelling), another day.
  for (const code of ['P-50', 'Patient-050', 'p50']) {
    await expect(tube(code, 7, { p_create_only: true, p_requested_for: [atlas], p_received_on: date }))
      .rejects.toMatchObject({ code: '23505', hint: 'person_taken' });
  }
  expect(await counts()).toEqual(before);
  expect(await codes()).toEqual(['P-50', 'SYN-001']);
  expect(await visitsOf(first.patient_id)).toEqual([{ day: 0, tube_token: first.tube_token }]);
});

test('finding 2: picking P31 when P31 and P-31 both exist writes to P31 and renames nobody', async () => {
  db = await freshDb();
  const p31 = await legacy('P31');
  const hyphen = await legacy('P-31');
  await as(db, U.operator);
  const picked = await tube('P31', 4, { p_patient_id: p31, p_patient_chosen: true });
  expect(picked).toMatchObject({ patient_id: p31, patient_created: false });
  expect(await visitsOf(p31)).toEqual([{ day: 4, tube_token: null }]);
  expect(await visitsOf(hyphen)).toEqual([]);
  // Without the patient id the roster is ambiguous: refused, nothing written.
  const before = await counts();
  for (const code of ['P31', 'P-31', 'Patient-31']) {
    await expect(tube(code, 5)).rejects.toMatchObject({ code: '21000', hint: 'person_ambiguous' });
  }
  expect(await counts()).toEqual(before);
  expect(await codes()).toEqual(['P-31', 'P31', 'SYN-001']);
});

test('finding 2: with only legacy P42, a create of P-42 is refused and a plain reception writes to P42', async () => {
  db = await freshDb();
  const p42 = await legacy('P42');
  await as(db, U.operator);
  const before = await counts();
  await expect(tube('P-42', 0, { p_create_only: true, p_requested_for: [atlas], p_received_on: date }))
    .rejects.toMatchObject({ code: '23505', hint: 'person_taken' });
  // P42 is outside the bridge grammar: its Atlas request is refused, and no P-42 appears to take the token instead.
  await expect(tube('P-42', 0, { p_requested_for: [atlas], p_received_on: date })).rejects.toThrow(/not an Atlas bridge code/);
  expect(await counts()).toEqual(before);
  const plain = await tube('P-42', 0);
  expect(plain).toMatchObject({ patient_id: p42, patient_created: false });
  expect(await codes()).toEqual(['P42', 'SYN-001']);
});

test('finding 4: a direct RPC with Patient-31 resolves to the stored P-31, and a create of it is refused', async () => {
  db = await freshDb();
  const p31 = await legacy('P-31');
  await as(db, U.operator);
  expect(await tube('Patient-31', 2)).toMatchObject({ patient_id: p31, patient_created: false });
  expect(await tube('patient_031', 3)).toMatchObject({ patient_id: p31, patient_created: false });
  await expect(tube('Patient-31', 9, { p_create_only: true })).rejects.toMatchObject({ code: '23505', hint: 'person_taken' });
  // A new person gets the canonical spelling; P-3 is not P-31.
  expect(await tube('patient 3', 0)).toMatchObject({ patient_created: true });
  expect(await tube('donor_07', 0)).toMatchObject({ patient_created: true });
  expect(await codes()).toEqual(['Donor-7', 'P-3', 'P-31', 'SYN-001']);
});

test('an existing person is addressed by its id, checked against the client and the text', async () => {
  db = await freshDb();
  const p31 = await legacy('P-31');
  const bare = await legacy('31');
  await as(db, null);
  const { id: other } = await one("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P-31') RETURNING id", [C.B]);
  await as(db, U.operator);
  await expect(tube('P-31', 1, { p_patient_id: other })).rejects.toMatchObject({ code: 'P0002' });
  await expect(tube('P-32', 1, { p_patient_id: p31 })).rejects.toMatchObject({ code: '22023' });
  await expect(tube('P-31', 1, { p_patient_id: p31, p_create_only: true })).rejects.toMatchObject({ code: '22023' });
  // A bare legacy number has no kind: it is reached by its exact stored code (or its id), never as P-31 (review_u16).
  expect(await tube('31', 1, { p_patient_id: bare, p_patient_chosen: true })).toMatchObject({ patient_id: bare, patient_created: false });
  expect(await tube('31', 2)).toMatchObject({ patient_id: bare, patient_created: false });
  expect(await tube('P-31', 2)).toMatchObject({ patient_id: p31 });
  expect(await codes()).toEqual(['31', 'P-31', 'SYN-001']);
});

test('finding 5: reception refuses long bare numbers and record-number-like codes after NFKC and separators', async () => {
  db = await freshDb();
  await as(db, U.operator);
  for (const code of ['12345', '00031', '１２３４５', '12 345']) {
    await expect(tube(code, 0)).rejects.toMatchObject({ code: '22023', message: 'A patient ID is letters and a number, like Yale-012' });
  }
  for (const code of ['P-１２３４５６７', 'P-123\u00014567']) {
    await expect(tube(code, 0)).rejects.toMatchObject({ code: '22023', message: 'Use a patient pseudonym without a medical record number' });
  }
  expect(await codes()).toEqual(['SYN-001']);
});

test('findings 4 and 5: order assignment uses the same resolver and refuses long bare numbers', async () => {
  db = await freshDb();
  const p31 = await legacy('P-31');
  await as(db, null);
  const order = id(301);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [order, C.A, id(115)]);
  const terms = ['Patient-31', '12345', '１２３４５６７', '123\u00014567', 'P19', 'p-019', 'D24', 'Yale 012', '1234'];
  const samples = {};
  for (const [index, term] of terms.entries()) {
    const { rows: [row] } = await db.query(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
      VALUES ($1, $2, $3, $4, 'D1') RETURNING id, sample_code`, [C.A, order, `Synthetic sample ${index}`, term]);
    samples[term] = row;
  }
  await as(db, U.operator);
  const notices = [];
  const { rows: [{ report }] } = await db.query('SELECT admin.assign_order_visits($1) AS report', [order], {
    onNotice: ({ severity, message }) => { if (severity === 'NOTICE') notices.push(message); },
  });
  expect(report).toMatchObject({
    linked: 6, patients_created: 4,
    without_patient: ['12345', '１２３４５６７', '123\u00014567'].map(term => samples[term].sample_code),
  });
  expect(notices).toEqual(['Skipped 3 samples with patient codes that resemble medical record numbers']);
  expect(await codes()).toEqual(['1234', 'Donor-24', 'P-19', 'P-31', 'SYN-001', 'Yale-012']);
  await as(db, null);
  const linked = Object.fromEntries((await db.query(`SELECT x.patient_term, p.code FROM admin.sample x
    JOIN admin.visit v ON v.id = x.visit_id JOIN admin.patient p ON p.id = v.patient_id WHERE x.order_id = $1`, [order])).rows
    .map(r => [r.patient_term, r.code]));
  expect(linked).toEqual({ 'Patient-31': 'P-31', P19: 'P-19', 'p-019': 'P-19', D24: 'Donor-24', 'Yale 012': 'Yale-012', 1234: '1234' });
  expect(await visitsOf(p31)).toEqual([{ day: 1, tube_token: null }]);
});

test('order assignment leaves a term unlinked when two live people share its key and none is its exact code', async () => {
  db = await freshDb();
  const p31 = await legacy('P31');
  await legacy('P-31');
  await as(db, null);
  const order = id(301);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [order, C.A, id(115)]);
  const { rows: [sample] } = await db.query(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
    VALUES ($1, $2, 'Synthetic ambiguous', 'Patient-31', 'D2') RETURNING sample_code`, [C.A, order]);
  // An exact stored code (any case) wins over the alias, as before 0061 (review_u16).
  await db.query(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
    VALUES ($1, $2, 'Synthetic exact', 'p31', 'D2')`, [C.A, order]);
  await as(db, U.operator);
  const { rows: [{ report }] } = await db.query('SELECT admin.assign_order_visits($1) AS report', [order]);
  expect(report).toMatchObject({ linked: 1, patients_created: 0, visits_created: 1, without_patient: [sample.sample_code] });
  expect(await visitsOf(p31)).toEqual([{ day: 2, tube_token: null }]);
  expect(await codes()).toEqual(['P-31', 'P31', 'SYN-001']);
});

test('Atlas eligibility is unchanged: a new Donor-<n> reception gets a token as before 0061, a stored D-<n> is refused', async () => {
  db = await freshDb({ seed: false, before: '0061' });
  await seedAll(db);
  await as(db, U.operator);
  const storedD = await legacy('D-25');
  const issued = async (code, day) => {
    const t = await tube(code, day, { p_requested_for: [atlas], p_received_on: date });
    await as(db, null);
    const row = await one(`SELECT p.code, v.requested_for, v.received_on::text, v.tube_token, v.tube_issue IS NOT NULL AS issue,
      v.atlas_requested_at IS NOT NULL AS requested FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE v.id = $1`, [t.visit_id]);
    await as(db, U.operator);
    expect(row.tube_token).toMatch(/^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/);
    expect(t.tube_token).toBe(row.tube_token);
    return { ...t, row: { ...row, tube_token: 'T-' } };
  };
  const refusals = async (day) => {
    // A reception of the stored D-25 asking for the Atlas, then a manual request and an automatic mark of its draw.
    await expect(tube('D-25', day, { p_requested_for: [atlas], p_received_on: date })).rejects.toThrow(/not an Atlas bridge code/);
    const draw = await tube('D-25', day, { p_received_on: date });
    expect(draw.patient_id).toBe(storedD);
    await expect(db.query('SELECT admin.set_visit_atlas_request($1, true)', [draw.visit_id])).rejects.toThrow(/not an Atlas bridge code/);
    await as(db, null);
    const { id: sample } = await one(`INSERT INTO admin.sample(client_id, order_id, full_name, visit_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [C.A, id(101), `Synthetic D sample ${day}`, draw.visit_id]);
    await as(db, U.operator);
    const { report } = await one('SELECT admin.auto_mark_atlas_samples($1) AS report', [[sample]]);
    expect(report).toEqual({ marked: 0, skipped: [{ sample_id: sample, reason: expect.stringMatching(/not an Atlas bridge code/) }] });
    expect(await visitsOf(storedD)).toEqual(expect.arrayContaining([{ day, tube_token: null }]));
  };

  // Before 0061.
  const before = await issued('Donor-24', 5);
  expect(before.row).toEqual({ code: 'Donor-24', requested_for: [atlas], received_on: date, tube_token: 'T-', issue: true, requested: true });
  await refusals(7);
  await as(db, null);
  const registry = (await one('SELECT admin.atlas_expectations() AS r')).r;
  // Hasta antes de 0064: aquí se prueba que 0061 sola no cambia quién recibe token (0064 tiene su propia prueba).
  await applyMigrations(db, '0061', '0064');
  expect((await one('SELECT admin.atlas_expectations() AS r')).r).toEqual(registry);
  await as(db, U.operator);

  // After 0061: a new Donor-<n> reception that requests the Atlas gets a token exactly as before.
  const after = await issued('Donor-26', 5);
  expect(after).toMatchObject({ patient_created: true });
  expect(after.row).toEqual({ ...before.row, code: 'Donor-26' });
  // A new donor typed D-27 is stored Donor-27 (the standard name), so it is a Donor-<n> and gets its token too.
  expect((await issued('D-27', 5)).row).toEqual({ ...before.row, code: 'Donor-27' });
  // The donor of before 0061 gets a new draw's token, and its first draw can be withdrawn and requested again.
  expect((await issued('Donor-24', 6)).patient_id).toBe(before.patient_id);
  await db.query('SELECT admin.set_visit_atlas_request($1, false)', [before.visit_id]);
  await db.query('SELECT admin.set_visit_atlas_request($1, true)', [before.visit_id]);
  expect((await visitsOf(before.patient_id))[0]).toEqual({ day: 5, tube_token: before.tube_token });
  // A stored D-<n> is still refused on every path.
  await refusals(8);
});

test('atlas_expectations() is identical before and after 0061 on existing data, legacy pairs included', async () => {
  db = await freshDb({ seed: false, before: '0061' });
  await seedAll(db);
  await as(db, null);
  // Registry-created legacy spellings of one person, each with a draw requested for the Atlas.
  for (const code of ['Patient-31', 'P-31', 'P42', 'Donor-9']) await db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2)', [C.A, code]);
  await as(db, U.operator);
  await tube('P-31', 0, { p_requested_for: [atlas], p_received_on: date });
  await tube('Patient-31', 0, { p_requested_for: [atlas], p_received_on: date });
  await tube('Donor-9', 0, { p_requested_for: [atlas], p_received_on: date });
  const withdrawn = await tube('P-77', 3, { p_requested_for: [atlas], p_received_on: date });
  await db.query('SELECT admin.set_visit_atlas_request($1, false)', [withdrawn.visit_id]);
  await tube('P42', 1, { p_received_on: date });
  await as(db, null);
  const before = (await one('SELECT admin.atlas_expectations() AS r')).r;
  expect(before.count).toBe(4);
  const people = (await db.query('SELECT id, code, archived_at FROM admin.patient ORDER BY id')).rows;
  // Up to 0074: 0075 adds admin_exclusion to every row on purpose (contract v1.8, atlas_exclusion_audit_privacy.test.js).
  await applyMigrations(db, '0061', '0075');
  expect((await one('SELECT admin.atlas_expectations() AS r')).r).toEqual(before);
  expect((await db.query('SELECT id, code, archived_at FROM admin.patient ORDER BY id')).rows).toEqual(people);
  // 0075 to 0077 add admin_exclusion to every row (null here: no tube is excluded).
  await applyMigrations(db, '0075', '0078');
  const excluded = (await one('SELECT admin.atlas_expectations() AS r')).r;
  expect(excluded.rows.map((row) => row.admin_exclusion)).toEqual(before.rows.map(() => null));
  // 0078 (F2) adds only the key conditions to each row ([] here: no visit has registered conditions), and advances the
  // revision once as it installs the projection (G5.7).
  await applyMigrations(db, '0078');
  const after = (await one('SELECT admin.atlas_expectations() AS r')).r;
  expect(BigInt(after.revision)).toBeGreaterThan(BigInt(excluded.revision));
  expect({ ...after, revision: excluded.revision }).toEqual({ ...excluded, rows: excluded.rows.map((row) => ({ ...row, conditions: [] })) });
});

test('finding 9: the comment RPC refuses a seven-digit run split by a control character, as the browser does', async () => {
  db = await freshDb();
  await as(db, U.operator);
  for (const text of ['Ref 123\u00014567', 'Ref 1\u00012\u00013\u00014\u00015\u00016\u00017', 'Ref 123​4567']) {
    await expect(db.query('SELECT admin.set_visit_comment($1, $2)', [id(117), text]))
      .rejects.toMatchObject({ code: '22023', message: 'A comment must not contain a medical record number' });
  }
  await expect(db.query('SELECT admin.set_visit_comment($1, $2)', [id(117), 'Tube 12 of 3456'])).resolves.toBeDefined();
});

test('idempotency: a repeated reception key returns the first result and writes nothing', async () => {
  db = await freshDb();
  await as(db, U.operator);
  const key = id(9001);
  const first = await tube('P-60', 2, { p_create_only: true, p_requested_for: [atlas], p_received_on: date, p_request_key: key });
  const before = await counts();
  // The lost response: the same confirmation sent again, also with the person the retry now finds stored.
  expect(await tube('P-60', 2, { p_create_only: true, p_requested_for: [atlas], p_received_on: date, p_request_key: key })).toEqual(first);
  expect(await tube('P-60', 2, { p_create_only: true, p_requested_for: [atlas], p_received_on: date, p_request_key: key, p_patient_id: first.patient_id }))
    .toEqual(first);
  expect(await counts()).toEqual(before);
  // The same key for another tube, or by another person, is refused.
  await expect(tube('P-60', 3, { p_create_only: true, p_requested_for: [atlas], p_received_on: date, p_request_key: key }))
    .rejects.toMatchObject({ code: '22023' });
  await as(db, U.admin);
  await expect(tube('P-60', 2, { p_create_only: true, p_requested_for: [atlas], p_received_on: date, p_request_key: key }))
    .rejects.toMatchObject({ code: '22023' });
  expect(await counts()).toEqual(before);
  // A reception without a key still records a second tube of the same draw (one more audit row), as before.
  await as(db, U.operator);
  expect(await tube('P-60', 2, { p_received_on: date })).toMatchObject({ visit_id: first.visit_id, visit_created: false });
});

test('0061 grants: the new helpers and the key table are closed, receive_tube is for authenticated only', async () => {
  db = await freshDb({ seed: false });
  const { rows } = await db.query(`SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
    FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace
     AND p.proname IN ('person_key', 'person_standard_code', 'person_text', 'person_trim', 'is_long_bare_number', 'refuses_patient_code', 'resolve_person', 'receive_tube')
    ORDER BY p.proname`);
  expect(rows).toEqual([
    { proname: 'is_long_bare_number', auth: false, anon: false, service: false },
    { proname: 'person_key', auth: false, anon: false, service: false },
    { proname: 'person_standard_code', auth: false, anon: false, service: false },
    { proname: 'person_text', auth: false, anon: false, service: false },
    { proname: 'person_trim', auth: false, anon: false, service: false },
    { proname: 'receive_tube', auth: true, anon: false, service: false },
    { proname: 'refuses_patient_code', auth: false, anon: false, service: false },
    { proname: 'resolve_person', auth: false, anon: false, service: false },
  ]);
  const table = await one(`SELECT has_table_privilege('authenticated', 'admin.reception_request', 'SELECT') AS auth,
    has_table_privilege('service_role', 'admin.reception_request', 'SELECT') AS service`);
  expect(table).toEqual({ auth: false, service: false });
});

// Review of 2026-12-05 (review_u16), item 3: the app sends p_patient_id with p_patient_chosen only when the operator
// chose that person; an id it only inferred is resolved again by the database, which refuses as ambiguous when two live
// people of the client have the key by then.
test('item 3: P-31 appearing after the roster read and before the call is refused when the id was only inferred', async () => {
  db = await freshDb();
  const long = await legacy('Patient-31'); // the roster the app read had only Patient-31
  const hyphen = await legacy('P-31'); // stored by another writer before the call
  await as(db, U.operator);
  const before = await counts();
  for (const extra of [{ p_patient_id: long }, {}]) {
    await expect(tube('Patient-31', 3, { ...extra, p_requested_for: [atlas], p_received_on: date }))
      .rejects.toMatchObject({ code: '21000', hint: 'person_ambiguous' });
  }
  expect(await counts()).toEqual(before);
  expect(await visitsOf(long)).toEqual([]);
  expect(await visitsOf(hyphen)).toEqual([]);
  // The operator chose Patient-31 among the fresh choices: recorded on it.
  expect(await tube('Patient-31', 3, { p_patient_id: long, p_patient_chosen: true })).toMatchObject({ patient_id: long, patient_created: false });
});

// Item 4: a live legacy patient stored as a bare number (no kind) may be P-<n> or Donor-<n>: creating either of that
// number is refused as ambiguous until the operator confirms a new person.
test('item 4: a live bare legacy 31 blocks creating P-31 or Donor-31 until a new person is confirmed', async () => {
  db = await freshDb();
  const bare = await legacy('31');
  await as(db, U.operator);
  const before = await counts();
  for (const [code, extra] of [['P-31', { p_create_only: true }], ['Donor-31', { p_create_only: true }], ['Patient-031', {}], ['d31', {}]]) {
    await expect(tube(code, 0, { ...extra, p_requested_for: [atlas], p_received_on: date }), code).rejects.toMatchObject({
      code: '21000', hint: 'person_bare_number',
      message: 'An existing patient is recorded only as 31: choose it or confirm a new person. Nothing was recorded.',
    });
  }
  expect(await counts()).toEqual(before);
  expect(await codes()).toEqual(['31', 'SYN-001']);
  // The bare number itself is that person.
  expect(await tube('31', 1)).toMatchObject({ patient_id: bare, patient_created: false });
  // A new person explicitly confirmed: created with the standard name, its Atlas token issued as before.
  const created = await tube('P-31', 0, { p_create_only: true, p_confirm_new: true, p_requested_for: [atlas], p_received_on: date });
  expect(created).toMatchObject({ patient_created: true, visit_created: true });
  expect(created.tube_token).toMatch(/^T-/);
  expect(await codes()).toEqual(['31', 'P-31', 'SYN-001']);
  // An archived bare number does not block (only a live one may be the person).
  await as(db, null);
  await db.query("INSERT INTO admin.patient(client_id, code, archived_at, archived_reason) VALUES ($1, '32', now(), 'Synthetic duplicate')", [C.A]);
  await as(db, U.operator);
  expect(await tube('P-32', 0, { p_create_only: true })).toMatchObject({ patient_created: true });
});

// New High of review_u16: rerunning order assignment never moves a sample whose PatientTerm still names its patient,
// and an exact stored code of the client (any case, archived included, as before 0061) wins over a person-key alias.
test('order assignment keeps a marked sample on its exact archived Patient-31 beside a live P-31 alias', async () => {
  db = await freshDb();
  const long = await legacy('Patient-31');
  await as(db, null);
  const order = id(301);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [order, C.A, id(115)]);
  const { id: sample } = await one(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
    VALUES ($1, $2, 'Synthetic marked', 'Patient-31', 'D8') RETURNING id`, [C.A, order]);
  await as(db, U.operator);
  await db.query('SELECT admin.assign_order_visits($1)', [order]);
  await as(db, null);
  const { visit_id: linked } = await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample]);
  expect(linked).not.toBeNull();
  await db.query(`INSERT INTO admin.sample_destination(client_id, sample_id, destination, marked_by) VALUES ($1, $2, 'behaviour_atlas', $3)`, [C.A, sample, U.operator]);
  await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic duplicate' WHERE id = $1", [long]);
  const hyphen = await legacy('P-31');
  await tube('P-31', 8, { p_received_on: date }); // the live alias has a received day-8 draw
  const visits = async () => { await as(db, null); const rows = (await db.query('SELECT id, patient_id, day, tube_token, requested_for FROM admin.visit ORDER BY id')).rows; await as(db, U.operator); return rows; };
  const before = { counts: await counts(), visits: await visits(), people: await codes() };
  const { report } = await one('SELECT admin.assign_order_visits($1) AS report', [order]);
  expect(report).toMatchObject({ linked: 1, patients_created: 0, visits_created: 0 });
  await as(db, null);
  expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample])).toEqual({ visit_id: linked });
  expect(await one('SELECT patient_id FROM admin.visit WHERE id = $1', [linked])).toEqual({ patient_id: long });
  await as(db, U.operator);
  expect({ counts: await counts(), visits: await visits(), people: await codes() }).toEqual(before);
  expect(await visitsOf(hyphen)).toEqual([{ day: 8, tube_token: null }]);
});

test('order assignment never moves a linked sample whose PatientTerm still names its patient', async () => {
  db = await freshDb();
  const hyphen = await legacy('P-31');
  await as(db, null);
  const order = id(301);
  await db.query(`INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, 'Synthetic order')`, [order, C.A, id(115)]);
  const { id: sample } = await one(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
    VALUES ($1, $2, 'Synthetic linked', 'P31', 'D2') RETURNING id`, [C.A, order]);
  await as(db, U.operator);
  await db.query('SELECT admin.assign_order_visits($1)', [order]);
  await as(db, null);
  const { visit_id: linked } = await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample]);
  expect(await one('SELECT patient_id FROM admin.visit WHERE id = $1', [linked])).toEqual({ patient_id: hyphen });
  // A registry-created P31 appears later: the unchanged term still names P-31, so the sample stays.
  await legacy('P31');
  const before = await counts();
  await db.query('SELECT admin.assign_order_visits($1)', [order]);
  await as(db, null);
  expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample])).toEqual({ visit_id: linked });
  await as(db, U.operator);
  expect(await counts()).toEqual(before);
  // A changed PatientTerm moves it, as before.
  await as(db, null);
  await db.query("UPDATE admin.sample SET patient_term = 'P-77' WHERE id = $1", [sample]);
  await as(db, U.operator);
  await db.query('SELECT admin.assign_order_visits($1)', [order]);
  await as(db, null);
  const moved = await one('SELECT p.code FROM admin.sample x JOIN admin.visit v ON v.id = x.visit_id JOIN admin.patient p ON p.id = v.patient_id WHERE x.id = $1', [sample]);
  expect(moved).toEqual({ code: 'P-77' });
});
