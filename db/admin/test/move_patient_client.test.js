// 0096: a patient registered under the wrong client moves to another one (admin.move_patient_to_client; lab Owner or
// Admin), with all of their tubes and what belongs to them, in one transaction. What another client's records already
// hold (samples, a published pseudonym, a partner shipment, an Atlas exclusion) keeps the patient where they are.
// Synthetic data only.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const REASON = 'Synthetic: registered under the wrong client';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const receive = async (code, day, { client = C.A, order = null, for: destinations = [] } = {}) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, $4, NULL, $5, NULL, $6) AS tube', [client, code, day, order, destinations, '2099-03-01'])).tube;
const move = async (patient, client, reason = REASON) => (await one('SELECT admin.move_patient_to_client($1, $2, $3) AS moved', [patient, client, reason])).moved;
const owner = async (patient) => { await as(db, null); return one(`SELECT p.client_id AS patient, array_agg(DISTINCT v.client_id) AS tubes, count(v.order_id)::int AS orders
  FROM admin.patient p JOIN admin.visit v ON v.patient_id = p.id WHERE p.id = $1 GROUP BY p.client_id`, [patient]); };
const moved = { patient: C.B, tubes: [C.B], orders: 0 };

test('an Admin moves a patient with every tube, their place, comment, conditions and Atlas token; the order stays behind', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5, { for: ['behaviour_atlas'], order: id(101) });
  const second = await receive('P-31', 7);
  await db.query("SELECT admin.set_visit_conditions($1, '{Vehicle}')", [tube.visit_id]);
  await db.query("SELECT admin.set_visit_comment($1, 'Synthetic note')", [tube.visit_id]);
  await as(db, null);
  await db.query("INSERT INTO admin.visit_box_position(client_id, visit_id, box, \"position\", placed_by) VALUES ($1, $2, 'SYN-BOX', 'A1', $3)", [C.A, second.visit_id, U.admin]);
  await as(db, U.admin);
  expect(await move(tube.patient_id, C.B)).toEqual({ patient_id: tube.patient_id, client_id: C.B, code: 'P-31', tubes: 2 });
  expect(await owner(tube.patient_id)).toEqual(moved);
  expect(await one('SELECT client_id FROM admin.visit_box_position WHERE visit_id = $1', [second.visit_id])).toEqual({ client_id: C.B });
  expect(await one('SELECT v.tube_token, v.day, c.conditions, m.comment FROM admin.visit v JOIN admin.visit_condition c ON c.visit_id = v.id JOIN admin.visit_comment m ON m.visit_id = v.id WHERE v.id = $1', [tube.visit_id]))
    .toEqual({ tube_token: tube.tube_token, day: 5, conditions: ['Vehicle'], comment: 'Synthetic note' });
  const registry = (await one('SELECT admin.atlas_expectations() AS r')).r;
  expect(registry.rows.find(row => row.token === tube.tube_token)).toMatchObject({ label: 'P-31-D5', state: 'expected' });
});

test('an archived tube of the patient moves too, and the patient can be received again under the new client', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5);
  const old = await receive('P-31', 7);
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [old.visit_id]);
  await as(db, U.admin);
  await move(tube.patient_id, C.B);
  expect(await owner(tube.patient_id)).toEqual(moved);
  await as(db, U.operator);
  expect((await receive('P-31', 9, { client: C.B })).patient_id).toBe(tube.patient_id);
});

test('refuses a name the other client already has, the same or an archived client, and a short reason', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5);
  await receive('Patient 031', 5, { client: C.B });
  await expect(move(tube.patient_id, C.B)).rejects.toMatchObject({ code: '22023', message: 'The other client already has a patient called P-31: rename one of them first (Edit label)' });
  await expect(move(tube.patient_id, C.A)).rejects.toMatchObject({ code: '22023', message: 'This patient is already of that client' });
  await expect(move(tube.patient_id, C.B, 'short')).rejects.toMatchObject({ message: 'Write a reason of at least 10 characters' });
  await expect(move(tube.patient_id, id(999))).rejects.toMatchObject({ code: 'P0002' });
  await as(db, null);
  await db.query("UPDATE admin.client SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [C.B]);
  await as(db, U.admin);
  await expect(move(tube.patient_id, C.B)).rejects.toMatchObject({ code: '55000', message: 'The other client is archived: it takes no patient' });
  expect((await owner(tube.patient_id)).patient).toBe(C.A);
});

test('refuses a patient whose samples, linked or waiting, are in an order of the client', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5);
  const waiting = await receive('P-44', 5);
  await as(db, null);
  await db.query("INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term, visit_id) VALUES ($1, $2, 'Syn linked', 'P-31', 'D5', $3), ($1, $2, 'Syn waiting', 'P44', 'D5', NULL)", [C.A, id(101), tube.visit_id]);
  await as(db, U.admin);
  for (const patient of [tube.patient_id, waiting.patient_id]) {
    await expect(move(patient, C.B)).rejects.toMatchObject({ code: '55000', message: "This patient has samples in this client's orders: a patient with samples cannot move to another client" });
  }
});

test('refuses a patient with a client pseudonym, a tube excluded from the Atlas, or one sent to the partner centre', async () => {
  await as(db, U.admin);
  const named = await receive('P-31', 5);
  const excluded = await receive('P-32', 5, { for: ['behaviour_atlas'] });
  const sent = await receive('P-33', 5);
  await db.query("SELECT admin.set_visit_atlas_exclusion($1, true, 'other', 'Synthetic exclusion note')", [excluded.visit_id]);
  await as(db, null);
  await db.query('INSERT INTO admin.client_pseudonym(client_id, patient_id, number) VALUES ($1, $2, 77)', [C.A, named.patient_id]);
  await db.query('INSERT INTO admin.partner_shipment_item(shipment_id, client_id, visit_id) VALUES ($1, $2, $3)', [id(960), C.A, sent.visit_id]);
  await as(db, U.admin);
  await expect(move(named.patient_id, C.B)).rejects.toMatchObject({ code: '55000', message: "This patient already has a pseudonym in this client's published data: it cannot move to another client" });
  await expect(move(excluded.patient_id, C.B)).rejects.toMatchObject({ code: '55000', message: 'A tube of this patient was excluded from the Atlas, and that record never changes: it cannot move to another client' });
  await expect(move(sent.patient_id, C.B)).rejects.toMatchObject({ code: '55000', message: 'A tube of this patient left for the partner centre: it cannot move to another client' });
});

test('only a lab Owner or Admin moves a patient, and both clients are in the audit', async () => {
  await as(db, U.admin);
  const tube = await receive('P-31', 5, { order: id(101) });
  for (const user of [U.operator, U.member, U.aAdmin, U.both]) {
    await as(db, user);
    await expect(move(tube.patient_id, C.B)).rejects.toMatchObject({ code: '42501' });
  }
  await as(db, U.owner);
  await move(tube.patient_id, C.B);
  await as(db, null);
  expect(await one("SELECT actor, client_id, action, before, after FROM admin.audit_event WHERE entity = 'patient_client' AND entity_id = $1", [tube.patient_id])).toEqual({
    actor: U.owner, client_id: C.B, action: 'UPDATE', before: { client_id: C.A, orders: { [tube.visit_id]: id(101) } },
    after: { client_id: C.B, code: 'P-31', tubes: 1, reason: REASON } });
});
