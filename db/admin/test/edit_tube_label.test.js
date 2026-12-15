// 0095: "Edit label" on a registered tube (admin.edit_tube_label): its day, reception date and conditions, and its
// patient's code (the whole patient, lab Owner or Admin), in one transaction, with a reason. The samples' own terms that
// named the old code or day follow, so "Link again" never brings the old patient or day back. Synthetic data only.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const REASON = 'Synthetic correction of the label';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const receive = async (code, day, { for: destinations = [], on = '2099-03-01' } = {}) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS tube', [C.A, code, day, destinations, on])).tube;
const edit = async (visit, { code = null, day = null, on = null, conditions = null, reason = REASON } = {}) =>
  (await one('SELECT admin.edit_tube_label($1, $2, $3, $4, $5, $6) AS saved', [visit, code, day, on, conditions, reason])).saved;
const stored = async (visit) => {
  await as(db, null);
  return one(`SELECT p.code, v.day, v.label, v.received_on::text AS on, v.tube_token, c.conditions FROM admin.visit v
    JOIN admin.patient p ON p.id = v.patient_id LEFT JOIN admin.visit_condition c ON c.visit_id = v.id WHERE v.id = $1`, [visit]);
};
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS r')).r; };
const sample = async (name, patient, time, visit = null) => {
  await as(db, null);
  return (await one(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term, visit_id)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [C.A, id(101), name, patient, time, visit])).id;
};
const terms = async (sampleId) => { await as(db, null); return one('SELECT patient_term, time_point_term, visit_id FROM admin.sample WHERE id = $1', [sampleId]); };

test('an operator changes the day, the date and the conditions at once; what is not given stays', async () => {
  await as(db, U.operator);
  const tube = await receive('P-31', 5);
  await db.query("SELECT admin.set_visit_conditions($1, '{Vehicle}')", [tube.visit_id]);
  expect(await edit(tube.visit_id, { day: 7, on: '2099-03-03', conditions: ['Vehicle', 'TL0259'] })).toEqual({ visit_id: tube.visit_id, code: 'P-31', day: 7, samples_changed: 0 });
  expect(await stored(tube.visit_id)).toMatchObject({ code: 'P-31', day: 7, on: '2099-03-03', conditions: ['Vehicle', 'TL0259'] });
  await as(db, U.operator);
  await edit(tube.visit_id, { conditions: ['LPS+IFN'] });
  expect(await stored(tube.visit_id)).toMatchObject({ day: 7, on: '2099-03-03', conditions: ['LPS+IFN'] });
});

test('a tube without conditions takes its first ones, and a pending tube takes its day', async () => {
  await as(db, U.operator);
  const tube = await receive('P-31', null);
  await edit(tube.visit_id, { day: 0, conditions: ['Vehicle'] });
  expect(await stored(tube.visit_id)).toMatchObject({ day: 0, conditions: ['Vehicle'] });
});

test('an Owner or Admin renames the patient: every tube follows; an operator may not, and nothing is half saved', async () => {
  await as(db, U.operator);
  const first = await receive('P-19', 0);
  const second = await receive('P-19', 5);
  await expect(edit(first.visit_id, { code: 'P-91', day: 3 })).rejects.toMatchObject({ code: '42501' });
  expect(await stored(first.visit_id)).toMatchObject({ code: 'P-19', day: 0 });
  await as(db, U.admin);
  expect(await edit(first.visit_id, { code: ' p91 ' })).toMatchObject({ code: 'P-91' });
  expect(await stored(first.visit_id)).toMatchObject({ code: 'P-91', day: 0 });
  expect(await stored(second.visit_id)).toMatchObject({ code: 'P-91', day: 5 });
});

test('refuses a taken name in any spelling, a text that is no ID, a record number and a change of kind', async () => {
  await as(db, U.admin);
  const tube = await receive('P-19', 0);
  await receive('P-91', 0);
  await receive('Yale-012', 0);
  for (const code of ['P-91', 'patient 091', 'yale-12']) {
    await expect(edit(tube.visit_id, { code }), code).rejects.toMatchObject({ code: '22023', message: expect.stringMatching(/^Another patient of this client is already called/) });
  }
  await expect(edit(tube.visit_id, { code: 'someone' })).rejects.toMatchObject({ code: '22023', message: 'A patient ID is letters and a number, like Yale-012' });
  await expect(edit(tube.visit_id, { code: 'P-12345678' })).rejects.toMatchObject({ code: '22023', message: 'Use a patient pseudonym without a medical record number' });
  await expect(edit(tube.visit_id, { code: 'Donor-19' })).rejects.toMatchObject({ code: '22023', message: 'A patient cannot become a donor by editing a label' });
  expect(await stored(tube.visit_id)).toMatchObject({ code: 'P-19' });
});

test('refuses a day the patient has, a donor\'s day, a day outside 0-999 with a token, a bad condition, no change and a short reason', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5, { for: ['behaviour_atlas'] });
  await receive('P-31', 7);
  const donor = await receive('Donor-3', null);
  const refused = [[tube, { day: 7 }, 'This patient already has a tube of day 7'], [donor, { day: 1 }, "A donor's tube has no day"],
    [tube, { day: 1000 }, 'A tube with an Atlas token takes a day from 0 to 999'], [tube, { conditions: [] }, 'Type at least one condition'],
    [tube, { conditions: ['A-B'] }, 'A condition is letters, digits and + only'], [tube, {}, 'Nothing changed on this label'],
    [tube, { code: 'P-31', day: 5, on: '2099-03-01' }, 'Nothing changed on this label'], [tube, { day: 6, reason: 'short' }, 'Write a reason of at least 10 characters']];
  for (const [target, change, message] of refused) {
    await expect(edit(target.visit_id, change), message).rejects.toMatchObject({ message });
  }
  expect(await stored(tube.visit_id)).toMatchObject({ day: 5, conditions: null });
});

test('0097: a donor received by mistake becomes a patient, with a day in the same edit or later, and keeps the Atlas token', async () => {
  await as(db, U.admin);
  const donor = await receive('Donor-26', null, { for: ['behaviour_atlas'] });
  const other = await receive('Donor-27', null, { for: ['behaviour_atlas'] });
  await expect(edit(donor.visit_id, { day: 0 })).rejects.toMatchObject({ message: "A donor's tube has no day" });
  await edit(donor.visit_id, { code: 'P-37', day: 0 });
  await edit(other.visit_id, { code: 'P-39' });
  expect(await stored(donor.visit_id)).toMatchObject({ code: 'P-37', day: 0, tube_token: donor.tube_token });
  expect(await stored(other.visit_id)).toMatchObject({ code: 'P-39', day: null });
  const rows = (await registry()).rows;
  expect(rows.find(row => row.token === donor.tube_token)).toMatchObject({ label: 'P-37-D0', state: 'expected' });
  expect(rows.find(row => row.token === other.tube_token)).toMatchObject({ label: 'P-39' });
  await as(db, U.admin);
  await db.query('SELECT admin.move_patient_to_client($1, $2, $3)', [donor.patient_id, C.B, REASON]);
  expect((await registry()).rows.find(row => row.token === donor.tube_token)).toMatchObject({ label: 'P-37-D0', state: 'expected' });
});

test('the Atlas token stays, and the Atlas reads the new label with a later revision', async () => {
  await as(db, U.admin);
  const tube = await receive('P-19', 5, { for: ['behaviour_atlas'] });
  const before = await registry();
  await as(db, U.admin);
  await edit(tube.visit_id, { code: 'P-91', day: 6 });
  const named = await registry();
  expect(named.rows.find(row => row.token === tube.tube_token)).toMatchObject({ label: 'P-91-D6', conditions: [] });
  expect(Number(named.revision)).toBeGreaterThan(Number(before.revision));
  await as(db, U.admin);
  await edit(tube.visit_id, { conditions: ['Vehicle'] });
  const conditioned = await registry();
  expect(conditioned.rows.find(row => row.token === tube.tube_token)).toMatchObject({ conditions: ['Vehicle'] });
  expect(Number(conditioned.revision)).toBeGreaterThan(Number(named.revision));
});

test('the samples that named the old code and day follow, so Link again keeps them on the tube and makes no patient', async () => {
  await as(db, null);
  await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
  await as(db, U.admin);
  const tube = await receive('P-19', 5);
  const other = await receive('P-19', 8);
  const linked = await sample('Syn plasma', 'P19', 'Day_5', tube.visit_id);
  const sibling = await sample('Syn later', 'P-19', 'D8', other.visit_id);
  const waiting = await sample('Syn waiting', 'P-19', 'D5');
  const stranger = await sample('Syn other', 'P-44', 'D5');
  await as(db, U.admin);
  expect(await edit(tube.visit_id, { code: 'P-91', day: 6 })).toMatchObject({ samples_changed: 3 });
  expect(await terms(linked)).toEqual({ patient_term: 'P-91', time_point_term: 'Day_6', visit_id: tube.visit_id });
  expect(await terms(sibling)).toEqual({ patient_term: 'P-91', time_point_term: 'D8', visit_id: other.visit_id });
  // Not linked: its patient is renamed; its day is its own.
  expect(await terms(waiting)).toEqual({ patient_term: 'P-91', time_point_term: 'D5', visit_id: null });
  expect(await terms(stranger)).toMatchObject({ patient_term: 'P-44', time_point_term: 'D5' });
  await as(db, U.operator);
  await db.query('SELECT admin.assign_order_visits($1)', [id(101)]);
  expect((await terms(linked)).visit_id).toBe(tube.visit_id);
  expect((await terms(sibling)).visit_id).toBe(other.visit_id);
  expect(await one("SELECT count(*)::int AS n FROM admin.patient WHERE client_id = $1 AND code = 'P-19'", [C.A])).toEqual({ n: 0 });
});

test('a baseline tube moved to another day drops its baseline label, and its samples say the day', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 0);
  await as(db, null);
  await db.query("UPDATE admin.visit SET label = 'BL' WHERE id = $1", [tube.visit_id]);
  const baseline = await sample('Syn baseline', 'P-31', 'BL', tube.visit_id);
  await as(db, U.operator);
  await edit(tube.visit_id, { day: 3 });
  expect(await stored(tube.visit_id)).toMatchObject({ day: 3, label: null });
  expect(await terms(baseline)).toMatchObject({ time_point_term: 'D3' });
});

test('the edit is audited with who, the reason and both labels', async () => {
  await as(db, U.admin);
  const tube = await receive('P-19', 5);
  await edit(tube.visit_id, { code: 'P-91', conditions: ['Vehicle'] });
  await as(db, null);
  const event = await one("SELECT actor, client_id, action, before, after FROM admin.audit_event WHERE entity = 'tube_label' AND entity_id = $1", [tube.visit_id]);
  expect(event).toEqual({ actor: U.admin, client_id: C.A, action: 'UPDATE',
    before: { code: 'P-19', day: 5, received_on: '2099-03-01', conditions: null },
    after: { code: 'P-91', day: 5, received_on: '2099-03-01', conditions: ['Vehicle'], samples_changed: 0, reason: REASON } });
});

test('only lab writers edit, and an archived or unknown tube is refused', async () => {
  await as(db, U.operator);
  const tube = await receive('P-31', 5);
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView]) {
    await as(db, user);
    await expect(edit(tube.visit_id, { day: 6 })).rejects.toMatchObject({ code: '42501' });
  }
  await as(db, U.operator);
  await expect(edit(id(999), { day: 6 })).rejects.toMatchObject({ code: 'P0002' });
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [tube.visit_id]);
  await as(db, U.operator);
  await expect(edit(tube.visit_id, { day: 6 })).rejects.toMatchObject({ code: '55000' });
});
