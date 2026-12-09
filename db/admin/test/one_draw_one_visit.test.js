// 0066: one blood draw, one visit (campaign "sample sync risks", W1-A: risks 4, 26 and 29). A pending tube is dated by
// hand (admin.set_visit_day), a duplicate tube is merged into the one that stays (admin.merge_visits), the order's link
// dates a compatible pending tube instead of creating a second visit and links sample by sample
// (admin.assign_order_visits), and an archived visit's token is withdrawn for the Atlas (admin.atlas_expectations).
// 0067 (adversarial review of 0066, ASTR1-14): the tests named ASTRn below. Synthetic data only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const atlas = 'behaviour_atlas';
const REASON = 'Synthetic correction after checking the tube';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
// A tube received for client A (as the signed-in user): day null is "Day pending".
const receive = async (code, day, { for: destinations = [atlas], on = '2099-03-01', client = C.A } = {}) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS tube', [client, code, day, destinations, on])).tube;
const setDay = (visit, day, reason = REASON) => db.query('SELECT admin.set_visit_day($1, $2, $3) AS saved', [visit, day, reason]);
const merge = (keep, drop, reason = REASON) => db.query('SELECT admin.merge_visits($1, $2, $3) AS merged', [keep, drop, reason]);
const visit = async (visitId) => {
  const who = await one("SELECT current_setting('request.jwt.claim.sub', true) AS sub");
  await as(db, null);
  const row = await one(`SELECT day, received_on::text, tube_token, tube_issue, requested_for, archived_at IS NOT NULL AS archived,
    archived_reason, label FROM admin.visit WHERE id = $1`, [visitId]);
  if (who.sub) await as(db, who.sub);
  return row;
};
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS registry')).registry; };
const rowOf = async (token) => (await registry()).rows.find(row => row.token === token);
const linkOrder = async () => (await one('SELECT admin.assign_order_visits($1) AS report', [id(101)])).report;
// Order 101 of client A in the study, with its shipment received on 2099-03-01 (lab calendar).
async function orderInStudy() {
  await as(db, null);
  await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
  await db.query("UPDATE admin.shipment SET received_at = '2099-03-01 15:00:00+00' WHERE id = $1", [id(102)]);
}
const newSample = async (name, patientTerm, timePoint, { shipment = null, order = id(101) } = {}) => (await one(`INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term, shipment_id)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, sample_code`, [C.A, order, name, patientTerm, timePoint, shipment]));
// A second shipment of order 101, received on another day (lab calendar).
const secondShipment = async (on) => (await one(`INSERT INTO admin.shipment(client_id, order_id, carrier, condition, received_at)
  VALUES ($1, $2, 'courier', 'ok', $3) RETURNING id`, [C.A, id(101), `${on} 15:00:00+00`])).id;
// The lab's record of the samples whose last link was refused (0067), as the migration owner.
const refusals = async () => { await as(db, null); return (await db.query(`SELECT sample_id, order_id, reason, cleared_at IS NOT NULL AS cleared
  FROM admin.sample_link_refusal ORDER BY refused_at, sample_id`)).rows; };
const sampleVisit = async (sampleId) => { await as(db, null); return (await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sampleId])).visit_id; };
const markAtlas = async (sampleId) => { await as(db, null); await db.query(`INSERT INTO admin.sample_destination(client_id, sample_id, destination, marked_by)
  VALUES ($1, $2, 'behaviour_atlas', $3)`, [C.A, sampleId, U.operator]); };

// ---------------------------------------------------------------- set_visit_day

test('a lab writer dates a pending tube by hand: the token and requests stay, the reason is audited', async () => {
  await as(db, U.operator);
  const tube = await receive('P-31', null);
  expect(tube.tube_token).toMatch(/^T-/);
  expect((await rowOf(tube.tube_token)).label).toBe('P-31');
  await as(db, U.operator);
  expect((await setDay(tube.visit_id, 5)).rows[0].saved).toEqual({ visit_id: tube.visit_id, day: 5 });
  expect(await visit(tube.visit_id)).toMatchObject({ day: 5, tube_token: tube.tube_token, tube_issue: tube.tube_issue, requested_for: [atlas], received_on: '2099-03-01' });
  expect(await rowOf(tube.tube_token)).toMatchObject({ label: 'P-31-D5', state: 'expected' });
  await as(db, null);
  expect(await one("SELECT actor, client_id, after FROM admin.audit_event WHERE entity = 'visit_day' AND entity_id = $1", [tube.visit_id]))
    .toEqual({ actor: U.operator, client_id: C.A, after: { visit_id: tube.visit_id, patient_id: tube.patient_id, day: 5, reason: REASON } });
});

test('set_visit_day refuses a day the patient already has (pointing to a merge), a dated tube, a donor and a bad reason', async () => {
  await as(db, U.operator);
  const dated = await receive('P-32', 5, { for: [] });
  const pending = await receive('P-32', null, { on: '2099-03-02' });
  await expect(setDay(pending.visit_id, 5)).rejects.toMatchObject({ code: '23505', hint: 'visit_day_taken', message: expect.stringMatching(/already has a tube of day 5: merge the two tubes/) });
  await expect(setDay(dated.visit_id, 6)).rejects.toMatchObject({ code: '55000', message: 'This tube already has a day' });
  // A tube with an Atlas token keeps a day the Atlas can read (0051's visit_tube_day_range).
  await expect(setDay(pending.visit_id, 1000)).rejects.toMatchObject({ code: '22023', message: 'A tube with an Atlas token takes a day from 0 to 999' });
  await expect(setDay(pending.visit_id, 6, 'too short')).rejects.toMatchObject({ code: '22023', message: 'Write a reason of at least 10 characters' });
  await expect(setDay(pending.visit_id, 6, 'Record 1234567 was wrong')).rejects.toMatchObject({ code: '22023', message: 'A reason must not contain a medical record number' });
  await expect(setDay(pending.visit_id, null)).rejects.toMatchObject({ code: '22023' });
  const donor = await receive('Donor-7', null, { for: [] });
  await expect(setDay(donor.visit_id, 1)).rejects.toMatchObject({ code: '55000', message: "A donor's tube has no day" });
  expect(await visit(pending.visit_id)).toMatchObject({ day: null });
  expect(await visit(donor.visit_id)).toMatchObject({ day: null });
});

test('only lab writers set a day; an archived tube is refused', async () => {
  await as(db, U.operator);
  const pending = await receive('P-33', null, { for: [] });
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView, U.bReq]) {
    await as(db, user);
    await expect(setDay(pending.visit_id, 2), String(user)).rejects.toMatchObject({ code: '42501' });
  }
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [pending.visit_id]);
  await as(db, U.admin);
  await expect(setDay(pending.visit_id, 2)).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: it cannot change' });
  expect(await visit(pending.visit_id)).toMatchObject({ day: null });
});

// ---------------------------------------------------------------- merge_visits

test('merging two tubes with Atlas tokens keeps the kept token expected and reports the dropped one withdrawn', async () => {
  await as(db, U.operator);
  const kept = await receive('P-41', 3);
  const dropped = await receive('P-41', null, { on: '2099-03-05' });
  const before = await rowOf(dropped.tube_token);
  expect(before).toMatchObject({ state: 'expected', reason: null });
  await as(db, U.operator);
  expect((await merge(kept.visit_id, dropped.visit_id)).rows[0].merged)
    .toEqual({ kept: kept.visit_id, dropped: dropped.visit_id, day: 3, samples_moved: 0, dropped_token_withdrawn: true });
  // The token and its issue never change; the dropped visit is archived, never deleted.
  expect(await visit(dropped.visit_id)).toMatchObject({ archived: true, tube_token: dropped.tube_token, tube_issue: dropped.tube_issue,
    archived_reason: `Merged into another tube: ${REASON}` });
  expect(await rowOf(dropped.tube_token)).toEqual({ ...before, state: 'withdrawn', reason: 'archived' });
  expect(await rowOf(kept.tube_token)).toMatchObject({ label: 'P-41-D3', state: 'expected' });
  await as(db, null);
  expect(await one("SELECT actor, after ->> 'reason' AS reason, after ->> 'dropped_token' AS token FROM admin.audit_event WHERE entity = 'visit_merge' AND entity_id = $1", [kept.visit_id]))
    .toEqual({ actor: U.operator, reason: REASON, token: dropped.tube_token });
});

test('a pending tube and the dated visit of the same draw become one: samples, comment, conditions and requests move', async () => {
  await as(db, U.operator);
  const pending = await receive('P-42', null);
  // The dated visit the registry made for the same draw (no reception date, no token), with a sample and its details.
  await as(db, null);
  const dated = (await one('INSERT INTO admin.visit(client_id, patient_id, day, label) VALUES ($1, $2, 7, $3) RETURNING id', [C.A, pending.patient_id, 'Week 1'])).id;
  const sample = (await one(`INSERT INTO admin.sample(client_id, order_id, full_name, visit_id) VALUES ($1, $2, 'Synthetic merged sample', $3) RETURNING id`, [C.A, id(101), dated])).id;
  await as(db, U.operator);
  await db.query('SELECT admin.set_visit_comment($1, $2)', [dated, 'Synthetic tube note']);
  await db.query("SELECT admin.set_visit_conditions($1, '{Vehicle}')", [dated]);
  await db.query('SELECT admin.request_visit_lipidomics($1)', [dated]);
  // Set day points to the merge: day 7 is taken by the other visit.
  await expect(setDay(pending.visit_id, 7)).rejects.toMatchObject({ hint: 'visit_day_taken' });

  await as(db, U.admin);
  expect((await merge(pending.visit_id, dated)).rows[0].merged).toMatchObject({ day: 7, samples_moved: 1, dropped_token_withdrawn: false });
  expect(await visit(pending.visit_id)).toMatchObject({ day: 7, label: 'Week 1', tube_token: pending.tube_token, received_on: '2099-03-01',
    requested_for: [atlas, 'lipidomics'], archived: false });
  expect(await visit(dated)).toMatchObject({ day: null, archived: true });
  await as(db, null);
  expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample])).toEqual({ visit_id: pending.visit_id });
  expect(await one('SELECT comment, comment_by FROM admin.visit_comment WHERE visit_id = $1', [pending.visit_id])).toEqual({ comment: 'Synthetic tube note', comment_by: U.operator });
  expect(await one('SELECT conditions FROM admin.visit_condition WHERE visit_id = $1', [pending.visit_id])).toEqual({ conditions: ['Vehicle'] });
  expect(await rowOf(pending.tube_token)).toMatchObject({ label: 'P-42-D7', state: 'expected' });
});

test('merge refuses another patient, two days, a token only on the dropped tube, different conditions and non-writers', async () => {
  await as(db, U.operator);
  const a = await receive('P-43', 1, { for: [] });
  const b = await receive('P-43', 2, { for: [] });
  const tokenPending = await receive('P-43', null, { on: '2099-03-03' });
  const other = await receive('P-44', null, { for: [] });
  await expect(merge(a.visit_id, other.visit_id)).rejects.toMatchObject({ code: '22023', message: 'Only two tubes of the same patient can be merged' });
  await expect(merge(a.visit_id, b.visit_id)).rejects.toMatchObject({ code: '22023', message: 'The two tubes have different days: they are two draws, not one' });
  await expect(merge(a.visit_id, tokenPending.visit_id)).rejects.toMatchObject({ code: '55000', message: 'Keep the tube that has the Atlas token: merge the other tube into it' });
  await expect(merge(a.visit_id, a.visit_id)).rejects.toMatchObject({ code: '22023', message: 'Choose two different tubes' });
  await expect(merge(a.visit_id, b.visit_id, 'short')).rejects.toMatchObject({ code: '22023', message: 'Write a reason of at least 10 characters' });
  await db.query("SELECT admin.set_visit_conditions($1, '{Vehicle}')", [tokenPending.visit_id]);
  await db.query("SELECT admin.set_visit_conditions($1, '{LPS}')", [a.visit_id]);
  await expect(merge(tokenPending.visit_id, a.visit_id)).rejects.toMatchObject({ code: '22023', message: 'The two tubes have different conditions: they are two draws, not one' });
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView]) {
    await as(db, user);
    await expect(merge(tokenPending.visit_id, a.visit_id), String(user)).rejects.toMatchObject({ code: '42501' });
  }
  for (const v of [a, b, tokenPending, other]) expect(await visit(v.visit_id)).toMatchObject({ archived: false });
});

// ---------------------------------------------------------------- atlas_expectations

test('an archived visit is withdrawn for the Atlas, and the answer keeps its shape', async () => {
  await as(db, U.operator);
  const tube = await receive('P-45', 2);
  const shape = await registry();
  expect(Object.keys(shape).sort()).toEqual(['count', 'revision', 'rows']);
  const row = shape.rows.find(item => item.token === tube.tube_token);
  // 0078 adds the key conditions (F2) and keeps every key and rule of 0076 and 0078 (G5.1).
  expect(Object.keys(row).sort()).toEqual(['admin_exclusion', 'conditions', 'issue', 'label', 'reason', 'received_on', 'state', 'token']);
  expect(row).toMatchObject({ state: 'expected', reason: null });
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [tube.visit_id]);
  const after = await registry();
  expect(after.count).toBe(shape.count);
  expect(after.revision).toBeGreaterThan(shape.revision);
  expect(after.rows.find(item => item.token === tube.tube_token)).toEqual({ ...row, state: 'withdrawn', reason: 'archived' });
});

// ---------------------------------------------------------------- assign_order_visits

test("the order's link dates the patient's compatible pending tube instead of creating a second visit", async () => {
  await as(db, U.operator);
  const pending = await receive('P-51', null, { on: '2099-03-01' });
  const otherPatient = await receive('P-52', null, { for: [], on: '2099-03-01' });
  await orderInStudy();
  const s51 = await newSample('Synthetic P-51 plasma', 'P-51', 'D4');
  const s53 = await newSample('Synthetic P-53 plasma', 'P-53', 'D4');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report).toMatchObject({ visits_dated: 1, visits_created: 1, patients_created: 1 });
  expect(report.refused).toBeUndefined();
  // P-51's pending tube (received on the order's day) is the draw: dated D4, its token and request kept.
  expect(await visit(pending.visit_id)).toMatchObject({ day: 4, tube_token: pending.tube_token, requested_for: [atlas] });
  await as(db, null);
  expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [s51.id])).toEqual({ visit_id: pending.visit_id });
  expect(await one('SELECT count(*)::int AS n FROM admin.visit WHERE patient_id = $1', [pending.patient_id])).toEqual({ n: 1 });
  // Never across patients: P-53 gets its own new visit, P-52's pending tube is left as it was.
  const linked53 = await one('SELECT v.patient_id, v.day FROM admin.sample s JOIN admin.visit v ON v.id = s.visit_id WHERE s.id = $1', [s53.id]);
  expect(linked53.day).toBe(4);
  expect(linked53.patient_id).not.toBe(otherPatient.patient_id);
  expect(await visit(otherPatient.visit_id)).toMatchObject({ day: null });
});

test('with two new days for one pending tube, or a tube received on another day beside a second one, nothing is guessed', async () => {
  await as(db, U.operator);
  const lonely = await receive('P-54', null, { for: [] , on: '2099-02-01' });
  const first = await receive('P-55', null, { for: [], on: '2099-02-01' });
  const second = await receive('P-55', null, { for: [], on: '2099-02-02' });
  await orderInStudy();
  await newSample('Synthetic P-54 day 1', 'P-54', 'D1');
  await newSample('Synthetic P-54 day 2', 'P-54', 'D2');
  await newSample('Synthetic P-55 day 1', 'P-55', 'D1');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report).toMatchObject({ visits_created: 3 });
  expect(report.visits_dated).toBeUndefined();
  for (const tube of [lonely, first, second]) expect(await visit(tube.visit_id)).toMatchObject({ day: null });
});

test('the link is checked sample by sample: a refused sample is reported and the good ones are linked', async () => {
  await as(db, U.operator);
  // SYN-001's draw of day 1500 was received (a study day the Atlas cannot read); its seeded sample k03 is marked for the
  // Atlas, so moving it there asks the Atlas for day 1500, which guard_atlas_visit refuses.
  const far = await receive('SYN-001', 1500, { for: [] });
  await orderInStudy();
  await db.query("UPDATE admin.sample SET patient_term = 'SYN-001', time_point_term = CASE WHEN id = $1 THEN 'D1500' ELSE 'D3' END WHERE id IN ($1, $2)", [id(103), id(104)]);
  const codes = Object.fromEntries((await db.query('SELECT id, sample_code FROM admin.sample WHERE id IN ($1, $2)', [id(103), id(104)])).rows.map(r => [r.id, r.sample_code]));
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.refused).toEqual([{ sample_code: codes[id(103)], reason: 'The Atlas visit day must be between 0 and 999' }]);
  expect(report.without_patient).toEqual([]);
  await as(db, null);
  expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [id(103)])).toEqual({ visit_id: id(117) });
  expect(await one('SELECT v.day FROM admin.sample s JOIN admin.visit v ON v.id = s.visit_id WHERE s.id = $1', [id(104)])).toEqual({ day: 3 });
  expect(await visit(far.visit_id)).toMatchObject({ requested_for: [], tube_token: null });
});


// ---------------------------------------------------------------- 0067: review of 0066 (ASTR1-14)

const PENDING_OTHER_DAY = "This patient has a pending tube received on another day than this sample's shipment: it was left pending (set its day or merge it by hand)";
const PENDING_OTHER_ORDER = 'This patient has a pending tube that came with another order: it was left pending (set its day or merge it by hand)';
const COMMENTS_TWO = 'Both tubes have a comment: keep one (change or clear the other) before merging';
const PARTNERS_DIFFER = 'The two tubes go to different partner centres: correct the recipient of one of them before merging';
const EXCLUDED_DROP = 'The tube merged away is excluded from the Atlas: include it again, or exclude the tube that stays, before merging';
const refusalsOf = async (sampleId) => { await as(db, null); return (await db.query(`SELECT order_id, reason, cleared_at IS NOT NULL AS cleared
  FROM admin.sample_link_refusal WHERE sample_id = $1 ORDER BY refused_at`, [sampleId])).rows; };
const datedVisit = async (patientId, day) => { await as(db, null); return (await one('INSERT INTO admin.visit(client_id, patient_id, day) VALUES ($1, $2, $3) RETURNING id', [C.A, patientId, day])).id; };

test("ASTR1: a patient's only pending tube received on another day than the order's shipment stays pending and is reported", async () => {
  await as(db, U.operator);
  const only = await receive('P-56', null, { for: [], on: '2099-02-15' });
  await orderInStudy();
  const sample = await newSample('Synthetic P-56 plasma', 'P-56', 'D2');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report).toMatchObject({ visits_created: 1, pending_kept: [{ sample_code: sample.sample_code, reason: PENDING_OTHER_DAY }] });
  expect(report.visits_dated).toBeUndefined();
  expect(await visit(only.visit_id)).toMatchObject({ day: null, received_on: '2099-02-15' });
  const linked = await sampleVisit(sample.id);
  expect(linked).not.toBe(only.visit_id);
  expect(await visit(linked)).toMatchObject({ day: 2 });
});

test("ASTR1: the proof is the reception day of the sample's own shipment, else of any shipment of the order", async () => {
  await as(db, U.operator);
  const p57 = await receive('P-57', null, { for: [], on: '2099-03-04' });
  const p58 = await receive('P-58', null, { for: [], on: '2099-03-04' });
  const p59 = await receive('P-59', null, { for: [], on: '2099-03-01' });
  await orderInStudy(); // shipment 102, received 2099-03-01
  const late = await secondShipment('2099-03-04');
  const s57 = await newSample('Synthetic P-57 plasma', 'P-57', 'D2', { shipment: id(102) });
  const s58 = await newSample('Synthetic P-58 plasma', 'P-58', 'D2', { shipment: late });
  const s59 = await newSample('Synthetic P-59 plasma', 'P-59', 'D2');
  await as(db, U.operator);
  const report = await linkOrder();
  // P-57's tube came on 03-04, its sample with the shipment of 03-01: not its draw (the newest shipment proves nothing).
  expect(report).toMatchObject({ visits_dated: 2, visits_created: 1, pending_kept: [{ sample_code: s57.sample_code, reason: PENDING_OTHER_DAY }] });
  expect(await visit(p57.visit_id)).toMatchObject({ day: null });
  expect(await visit(p58.visit_id)).toMatchObject({ day: 2 });
  expect(await visit(p59.visit_id)).toMatchObject({ day: 2 });
  expect(await sampleVisit(s58.id)).toBe(p58.visit_id);
  expect(await sampleVisit(s59.id)).toBe(p59.visit_id);
  expect(await sampleVisit(s57.id)).not.toBe(p57.visit_id);
});

test('ASTR1: a pending tube that came with another order stays pending', async () => {
  await as(db, null);
  const other = (await one(`INSERT INTO admin."order"(client_id, panel_id, title, matrix) VALUES ($1, $2, 'Synthetic other order', 'plasma') RETURNING id`, [C.A, id(501)])).id;
  await as(db, U.operator);
  const tube = (await one('SELECT admin.receive_tube($1, $2, NULL, $3, NULL, $4, NULL, $5) AS tube', [C.A, 'P-60', other, [], '2099-03-01'])).tube;
  await orderInStudy();
  const sample = await newSample('Synthetic P-60 plasma', 'P-60', 'D3');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.pending_kept).toEqual([{ sample_code: sample.sample_code, reason: PENDING_OTHER_ORDER }]);
  expect(report.visits_dated).toBeUndefined();
  expect(await visit(tube.visit_id)).toMatchObject({ day: null });
});

test('ASTR2: an archived tube is never found again by a reception; a merge leaves the dropped tube its reception date', async () => {
  await as(db, U.operator);
  const kept = await receive('P-61', 3);
  const dropped = await receive('P-61', null, { on: '2099-03-05' });
  await merge(kept.visit_id, dropped.visit_id);
  expect(await visit(dropped.visit_id)).toMatchObject({ archived: true, received_on: '2099-03-05' });
  await as(db, U.operator);
  const again = await receive('P-61', null, { for: [], on: '2099-03-05' });
  expect(again.visit_id).not.toBe(dropped.visit_id);
  expect(again).toMatchObject({ visit_created: true });
  // A pending tube without a token keeps its date too when merged away.
  const plainKept = await receive('P-62', null, { for: [], on: '2099-03-01' });
  const plainDropped = await datedVisit(plainKept.patient_id, 6);
  await as(db, null);
  await db.query("UPDATE admin.visit SET received_on = '2099-03-02' WHERE id = $1", [plainDropped]);
  await as(db, U.operator);
  await merge(plainKept.visit_id, plainDropped);
  expect(await visit(plainDropped)).toMatchObject({ archived: true, received_on: '2099-03-02', day: null });
  // A dated tube archived by hand is refused, never reused; so is a pending one (a new tube is received instead).
  const dated = await receive('P-61', 8, { for: [] });
  const pending = await receive('P-61', null, { for: [], on: '2099-03-07' });
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id IN ($1, $2)", [dated.visit_id, pending.visit_id]);
  await as(db, U.operator);
  await expect(receive('P-61', 8, { for: [] })).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: it cannot change' });
  const fresh = await receive('P-61', null, { for: [], on: '2099-03-07' });
  expect(fresh.visit_id).not.toBe(pending.visit_id);
  expect(await visit(fresh.visit_id)).toMatchObject({ archived: false, day: null, received_on: '2099-03-07' });
});

test('ASTR4: a pending tube dated for a link that is refused is undone', async () => {
  await as(db, U.operator);
  const pending = await receive('P-63', null, { for: [], on: '2099-03-01' });
  await orderInStudy();
  const sample = await newSample('Synthetic P-63 plasma', 'P-63', 'D1500');
  await markAtlas(sample.id);
  await as(db, U.operator);
  const report = await linkOrder();
  // Linking the marked sample asks the Atlas for day 1500 on the tube: refused, so the tube is not dated either.
  expect(report.refused).toEqual([{ sample_code: sample.sample_code, reason: 'The Atlas visit day must be between 0 and 999' }]);
  expect(report).toMatchObject({ visits_created: 0 });
  expect(report.visits_dated).toBeUndefined();
  expect(await visit(pending.visit_id)).toMatchObject({ day: null, requested_for: [] });
  expect(await sampleVisit(sample.id)).toBeNull();
  await as(db, null);
  expect(await count(db, 'SELECT FROM admin.visit WHERE patient_id = $1', [pending.patient_id])).toBe(1);
});

test('ASTR5: a term whose new patient code the table refuses is reported, and the valid samples are linked', async () => {
  await orderInStudy();
  const long = await newSample('Synthetic long term', 'Synthetic' + 'a'.repeat(80) + '-12', 'D1');
  const good = await newSample('Synthetic P-64 plasma', 'P-64', 'D1');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.refused).toEqual([{ sample_code: long.sample_code, reason: 'A patient ID is 80 characters at most' }]);
  expect(report).toMatchObject({ patients_created: 1, without_patient: [] });
  expect(await sampleVisit(long.id)).toBeNull();
  expect(await visit(await sampleVisit(good.id))).toMatchObject({ day: 1 });
  expect(await refusalsOf(long.id)).toEqual([{ order_id: id(101), reason: 'A patient ID is 80 characters at most', cleared: false }]);
});

test("ASTR6: a donor never gets a day: the link uses its pending tube or a new tube without a day, and a merge gives none", async () => {
  await as(db, U.operator);
  const pending = await receive('Donor-8', null, { for: [], on: '2099-03-01' });
  await orderInStudy();
  const s8 = await newSample('Synthetic donor 8 plasma', 'Donor-8', 'D3');
  const s9 = await newSample('Synthetic donor 9 plasma', 'Donor-9', 'D3');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report).toMatchObject({ linked: 3, visits_created: 1 });
  expect(report.visits_dated).toBeUndefined();
  expect(await sampleVisit(s8.id)).toBe(pending.visit_id);
  expect(await visit(pending.visit_id)).toMatchObject({ day: null });
  expect(await visit(await sampleVisit(s9.id))).toMatchObject({ day: null });
  await as(db, null);
  expect(await count(db, `SELECT FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
    WHERE p.client_id = $1 AND p.code LIKE 'Donor-%' AND v.day IS NOT NULL`, [C.A])).toBe(0);
  // Linking again changes nothing.
  await as(db, U.operator);
  expect(await linkOrder()).toMatchObject({ visits_created: 0 });
  // A legacy dated tube of Donor-8 merged into its pending tube gives it no day.
  const legacy = await datedVisit(pending.patient_id, 2);
  await as(db, U.operator);
  expect((await merge(pending.visit_id, legacy)).rows[0].merged).toMatchObject({ day: null });
  expect(await visit(pending.visit_id)).toMatchObject({ day: null, archived: false });
});

test('ASTR8: a Lipidomics request moved by a merge keeps who asked and when; two partner centres refuse the merge', async () => {
  await as(db, U.operator);
  const kept = await receive('P-65', null, { for: [], on: '2099-03-01' });
  const dated = await datedVisit(kept.patient_id, 4);
  await as(db, U.operator);
  await db.query('SELECT admin.request_visit_lipidomics($1)', [dated]);
  await as(db, null);
  const asked = await one('SELECT lipidomics_requested_by AS by, lipidomics_requested_at AS at FROM admin.visit WHERE id = $1', [dated]);
  expect(asked.by).toBe(U.operator);
  await as(db, U.admin);
  await merge(kept.visit_id, dated);
  await as(db, null);
  expect(await one('SELECT lipidomics_requested_by AS by, lipidomics_requested_at AS at FROM admin.visit WHERE id = $1', [kept.visit_id])).toEqual(asked);
  await as(db, U.operator);
  const north = (await one("SELECT admin.receive_tube($1, 'P-66', 1, NULL, NULL, '{partner_centre}', 'Synthetic Centre North', '2099-03-01') AS t", [C.A])).t;
  const south = (await one("SELECT admin.receive_tube($1, 'P-66', NULL, NULL, NULL, '{partner_centre}', 'Synthetic Centre South', '2099-03-02') AS t", [C.A])).t;
  await expect(merge(north.visit_id, south.visit_id)).rejects.toMatchObject({ code: '22023', message: PARTNERS_DIFFER });
  expect(await visit(south.visit_id)).toMatchObject({ archived: false });
});

test('ASTR9: a refused link is kept for the lab (never for a client) until a later link of the sample succeeds', async () => {
  await as(db, U.operator);
  await receive('SYN-001', 1500, { for: [] });
  await orderInStudy();
  await db.query("UPDATE admin.sample SET patient_term = 'SYN-001', time_point_term = 'D1500' WHERE id = $1", [id(103)]);
  await as(db, U.operator);
  await linkOrder();
  const open = { order_id: id(101), reason: 'The Atlas visit day must be between 0 and 999', cleared: false };
  expect(await refusalsOf(id(103))).toEqual([open]);
  for (const user of [U.aAdmin, U.aReq, U.aView, U.member]) {
    await as(db, user);
    expect(await count(db, 'SELECT FROM admin.sample_link_refusal'), String(user)).toBe(0);
  }
  await as(db, U.operator);
  expect(await count(db, 'SELECT FROM admin.sample_link_refusal WHERE sample_id = $1', [id(103)])).toBe(1);
  // Refused again: still one open row.
  await linkOrder();
  expect(await refusalsOf(id(103))).toEqual([open]);
  // The term corrected, the link succeeds and the refusal is cleared.
  await as(db, null);
  await db.query("UPDATE admin.sample SET time_point_term = 'D3' WHERE id = $1", [id(103)]);
  await as(db, U.operator);
  expect((await linkOrder()).refused).toBeUndefined();
  expect(await refusalsOf(id(103))).toEqual([{ ...open, cleared: true }]);
});

test('ASTR11: two different comments refuse the merge; a moved comment keeps its author and time', async () => {
  await as(db, U.operator);
  const kept = await receive('P-67', null, { for: [], on: '2099-03-01' });
  const dated = await datedVisit(kept.patient_id, 5);
  await as(db, U.operator);
  await db.query('SELECT admin.set_visit_comment($1, $2)', [kept.visit_id, 'Synthetic kept note']);
  await db.query('SELECT admin.set_visit_comment($1, $2)', [dated, 'Synthetic dropped note']);
  await expect(merge(kept.visit_id, dated)).rejects.toMatchObject({ code: '22023', message: COMMENTS_TWO });
  await db.query("SELECT admin.set_visit_comment($1, '')", [kept.visit_id]);
  await as(db, null);
  const written = await one('SELECT comment, comment_by, comment_at FROM admin.visit_comment WHERE visit_id = $1', [dated]);
  await as(db, U.admin);
  await merge(kept.visit_id, dated);
  await as(db, null);
  expect(await one('SELECT comment, comment_by, comment_at FROM admin.visit_comment WHERE visit_id = $1', [kept.visit_id])).toEqual(written);
});

test('ASTR12: a tube excluded from the Atlas is not merged away', async () => {
  await as(db, U.operator);
  const pending = await receive('SYN-001', null, { for: [], on: '2099-03-01' });
  // k17 (SYN-001, day 0) carries the seeded exclusion.
  await expect(merge(pending.visit_id, id(117))).rejects.toMatchObject({ code: '55000', message: EXCLUDED_DROP });
  expect(await visit(id(117))).toMatchObject({ archived: false, day: 0 });
  await as(db, U.operator);
  await db.query("SELECT admin.set_visit_atlas_exclusion($1, false, NULL, 'Synthetic include again note')", [id(117)]);
  // 0083 (ASTR6): k17 also left in the seeded shipment 960 (line 961), which refuses the merge on its own; that line is
  // withdrawn here so the merge shows the exclusion rule alone.
  await as(db, null);
  await db.query("UPDATE admin.partner_shipment_item SET archived_at = now(), archived_reason = 'Synthetic line withdrawn' WHERE id = $1", [id(961)]);
  await as(db, U.operator);
  expect((await merge(pending.visit_id, id(117))).rows[0].merged).toMatchObject({ day: 0, samples_moved: 1 });
});

test('ASTR13: the migration bumps the Atlas revision only when an archived visit with a token changes state', async () => {
  const revision = async () => { await as(db, null); return (await one('SELECT revision::text AS r FROM admin.atlas_registry_revision')).r; };
  for (const archived of [true, false]) {
    await db.close();
    db = await freshDb({ before: '0066' });
    await seedAll(db);
    if (archived) {
      await as(db, U.operator);
      const tube = await receive('P-68', 2);
      await as(db, null);
      await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [tube.visit_id]);
    }
    const before = await revision();
    await applyMigrations(db, '0066', '0078'); // 0078 advances the revision on its own, as it installs the conditions key
    const after = await revision();
    if (archived) expect(BigInt(after) > BigInt(before), 'bumped').toBe(true);
    else expect(after, 'unchanged').toBe(before);
  }
});

test("ASTR14: the rollback keeps 0066's archived-visit rule, receive_tube and the index, and lists the tokens a merge withdrew", async () => {
  const text = readFileSync(new URL('../migrations/0067_one_draw_one_visit_fixes.sql', import.meta.url), 'utf8');
  const rollback = text.slice(text.indexOf('-- Rollback'), text.indexOf('-- ----'));
  for (const kept of ['admin.atlas_expectations', 'admin.receive_tube', 'visit_pending_reception']) expect(rollback).toContain(kept);
  const marker = '-- The tokens withdrawn by a merge (tell the Atlas before any rollback):';
  expect(rollback).toContain(marker);
  const query = rollback.slice(rollback.indexOf(marker) + marker.length).split('\n').slice(1)
    .map(line => line.replace(/^--\s*/, '')).join('\n').split(';')[0];
  await as(db, U.operator);
  const kept = await receive('P-69', 3);
  const dropped = await receive('P-69', null, { on: '2099-03-05' });
  await merge(kept.visit_id, dropped.visit_id);
  await as(db, null);
  expect((await db.query(query)).rows.map(row => row.tube_token)).toEqual([dropped.tube_token]);
});

test('a time point that looks like a record number is never repeated in the link answer', async () => {
  await orderInStudy();
  const sample = await newSample('Synthetic P-70 plasma', 'P-70', 'Visit 1234567');
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.without_day.filter(item => item.sample_code === sample.sample_code))
    .toEqual([{ sample_code: sample.sample_code, time_point_term: 'hidden: it looks like a record number' }]);
  expect(JSON.stringify(report)).not.toMatch(/4567/);
});

// ---------------------------------------------------------------- 0068: review round 2 (ASTR1-27, open ones)

const PENDING_UNPROVEN = "This sample's shipment has no usable reception date: the patient's pending tube was left pending (set its day or merge it by hand)";
const TERM_REFUSED = 'The PatientTerm looks like a medical record number: correct it on the sample (it keeps its previous tube)';
const PATIENT_ARCHIVED = 'This patient is archived: its tubes take no new sample';
const COMMENT_RULES = 'The comment of the tube merged away does not pass the current comment rules: change or clear it before merging';
const TUBE_ARCHIVED = 'This tube is archived: it cannot change';
const TUBE_TAKES_NO_SAMPLE = 'This tube is archived: it takes no sample';
const receiveKeyed = async (code, key, { day = null, on = '2099-03-05' } = {}) => (await one(`SELECT admin.receive_tube(p_client_id => $1, p_code => $2,
  p_day => $3, p_requested_for => $4, p_received_on => $5, p_request_key => $6) AS tube`, [C.A, code, day, [atlas], on, key])).tube;

test("ASTR1 (0068): a sample whose own shipment is archived or not received proves nothing: the pending tube stays pending", async () => {
  await as(db, U.operator);
  const p81 = await receive('P-81', null, { for: [], on: '2099-03-01' });
  const p82 = await receive('P-82', null, { for: [], on: '2099-03-01' });
  await orderInStudy(); // shipment 102 of the order, received 2099-03-01
  await as(db, null);
  const unreceived = (await one(`INSERT INTO admin.shipment(client_id, order_id, carrier, condition) VALUES ($1, $2, 'courier', 'ok') RETURNING id`, [C.A, id(101)])).id;
  const archived = await secondShipment('2099-03-01');
  await as(db, null);
  await db.query("UPDATE admin.shipment SET archived_at = now(), archived_reason = 'Synthetic duplicate shipment' WHERE id = $1", [archived]);
  const s81 = await newSample('Synthetic P-81 plasma', 'P-81', 'D2', { shipment: unreceived });
  const s82 = await newSample('Synthetic P-82 plasma', 'P-82', 'D2', { shipment: archived });
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.visits_dated).toBeUndefined();
  expect([...report.pending_kept].sort((a, b) => a.sample_code.localeCompare(b.sample_code)))
    .toEqual([{ sample_code: s81.sample_code, reason: PENDING_UNPROVEN }, { sample_code: s82.sample_code, reason: PENDING_UNPROVEN }]);
  for (const tube of [p81, p82]) expect(await visit(tube.visit_id)).toMatchObject({ day: null });
  expect(await visit(await sampleVisit(s81.id))).toMatchObject({ day: 2 });
});

test('ASTR2 (0068): a retried reception whose tube was merged away answers it as archived, without its token', async () => {
  await as(db, U.operator);
  const kept = await receive('P-83', 3);
  const key = '00000000-0000-4000-8000-000000068002';
  const first = await receiveKeyed('P-83', key);
  expect(first.tube_token).toMatch(/^T-/);
  await merge(kept.visit_id, first.visit_id);
  await as(db, U.operator);
  const again = await receiveKeyed('P-83', key);
  expect(again).toEqual({ ...first, archived: true, tube_token: null, tube_issue: null });
  // A retry of a live reception is still its first answer, key for key.
  const live = await receiveKeyed('P-84', '00000000-0000-4000-8000-000000068003');
  expect(await receiveKeyed('P-84', '00000000-0000-4000-8000-000000068003')).toEqual(live);
});

test('ASTR9 (0068): a sample whose new PatientTerm is record-number-like and that keeps its old tube is refused, stored and never repeated', async () => {
  await orderInStudy();
  const sample = await newSample('Synthetic P-85 plasma', 'P-85', 'D1');
  await as(db, U.operator);
  await linkOrder();
  const old = await sampleVisit(sample.id);
  expect(old).not.toBeNull();
  await as(db, null);
  await db.query("UPDATE admin.sample SET patient_term = 'Synthetic 1234567' WHERE id = $1", [sample.id]);
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.refused).toEqual([{ sample_code: sample.sample_code, reason: TERM_REFUSED }]);
  expect(report.without_patient).toEqual([]);
  expect(JSON.stringify(report)).not.toMatch(/4567/);
  expect(await sampleVisit(sample.id)).toBe(old);
  expect(await refusalsOf(sample.id)).toEqual([{ order_id: id(101), reason: TERM_REFUSED, cleared: false }]);
});

test('ASTR11 (0068): a historical comment the current rule refuses is not copied by a merge', async () => {
  await as(db, U.operator);
  const kept = await receive('P-86', null, { for: [], on: '2099-03-01' });
  const dated = await datedVisit(kept.patient_id, 5);
  // Written before 0061's rule (0054 checked only admin.looks_like_mrn): digits separated by a control character.
  await as(db, null);
  await db.query("INSERT INTO admin.visit_comment(visit_id, comment, comment_by, comment_at) VALUES ($1, $2, $3, now())",
    [dated, 'Synthetic 12\u000134\u000156\u00017', U.operator]);
  await as(db, U.admin);
  await expect(merge(kept.visit_id, dated)).rejects.toMatchObject({ code: '22023', message: COMMENT_RULES });
  expect(await visit(dated)).toMatchObject({ archived: false });
  await as(db, null);
  expect(await count(db, 'SELECT FROM admin.visit_comment WHERE visit_id = $1', [kept.visit_id])).toBe(0);
});

test("ASTR16 (0068): a donor's samples already on two different live tubes stay there; no third tube is made", async () => {
  await as(db, U.operator);
  const t1 = await receive('Donor-12', null, { for: [], on: '2099-03-01' });
  const t2 = await receive('Donor-12', null, { for: [], on: '2099-03-04' });
  await orderInStudy();
  const late = await secondShipment('2099-03-04');
  const s1 = await newSample('Synthetic donor 12 first draw', 'Donor-12', 'D1', { shipment: id(102) });
  const s2 = await newSample('Synthetic donor 12 second draw', 'Donor-12', 'D1', { shipment: late });
  await as(db, null);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [t1.visit_id, s1.id]);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [t2.visit_id, s2.id]);
  // A third sample of the second shipment, not linked yet, goes to that shipment's tube.
  const s3 = await newSample('Synthetic donor 12 second draw, monocytes', 'Donor-12', 'D1', { shipment: late });
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report).toMatchObject({ visits_created: 0 });
  expect(await sampleVisit(s1.id)).toBe(t1.visit_id);
  expect(await sampleVisit(s2.id)).toBe(t2.visit_id);
  expect(await sampleVisit(s3.id)).toBe(t2.visit_id);
  await as(db, null);
  expect(await count(db, 'SELECT FROM admin.visit WHERE patient_id = $1', [t1.patient_id])).toBe(2);
});

test('ASTR20 (0068): who asked for Lipidomics is never taken from a session setting', async () => {
  await as(db, U.operator);
  const tube = await receive('P-87', null, { for: [], on: '2099-03-01' });
  await as(db, U.operator);
  await db.query("SELECT set_config('admin.merged_lipidomics_request', $1, false)",
    [JSON.stringify({ visit_id: tube.visit_id, by: U.admin, at: '2001-01-01T00:00:00Z' })]);
  await db.query('SELECT admin.request_visit_lipidomics($1)', [tube.visit_id]);
  await as(db, null);
  const asked = await one('SELECT lipidomics_requested_by AS by, lipidomics_requested_at > now() - interval \'1 hour\' AS recent FROM admin.visit WHERE id = $1', [tube.visit_id]);
  expect(asked).toEqual({ by: U.operator, recent: true });
});

test("ASTR21 (0068): a day sent to the reception for a donor's tube is ignored: the donor's tube has no day", async () => {
  await as(db, U.operator);
  const sent = await receive('Donor-13', 4, { for: [] });
  expect(await visit(sent.visit_id)).toMatchObject({ day: null, received_on: '2099-03-01' });
  // The same reception without a day finds that pending tube; no tube of the donor has a day.
  await as(db, U.operator);
  expect((await receive('Donor-13', null, { for: [] })).visit_id).toBe(sent.visit_id);
  await as(db, null);
  expect(await count(db, 'SELECT FROM admin.visit WHERE patient_id = $1 AND day IS NOT NULL', [sent.patient_id])).toBe(0);
});

test('ASTR23 (0068): no writer links a sample to an archived tube or changes its request or reception date', async () => {
  await as(db, U.operator);
  const tube = await receive('P-88', 2, { for: [] });
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [tube.visit_id]);
  await as(db, U.operator);
  await expect(db.query('SELECT admin.set_visit_received_on($1, $2)', [tube.visit_id, '2099-03-09'])).rejects.toMatchObject({ code: '55000', message: TUBE_ARCHIVED });
  await expect(db.query('SELECT admin.set_visit_atlas_request($1, true)', [tube.visit_id])).rejects.toMatchObject({ code: '55000', message: TUBE_ARCHIVED });
  // A lab writer's direct write of a sample (0018) cannot link it to the archived tube, nor create one linked to it.
  await expect(db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [tube.visit_id, id(104)])).rejects.toMatchObject({ code: '55000', message: TUBE_TAKES_NO_SAMPLE });
  await expect(db.query(`INSERT INTO admin.sample(client_id, order_id, full_name, visit_id) VALUES ($1, $2, 'Synthetic late sample', $3)`,
    [C.A, id(101), tube.visit_id])).rejects.toMatchObject({ code: '55000', message: TUBE_TAKES_NO_SAMPLE });
  expect(await visit(tube.visit_id)).toMatchObject({ received_on: '2099-03-01', requested_for: [] });
  // An archived patient's live tube takes no new sample either; a sample already on it stays.
  await as(db, U.operator);
  const other = await receive('P-89', 2, { for: [] });
  await as(db, null);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [other.visit_id, id(104)]);
  await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [other.patient_id]);
  await as(db, U.operator);
  await expect(db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [other.visit_id, id(103)])).rejects.toMatchObject({ code: '55000', message: PATIENT_ARCHIVED });
  await db.query("UPDATE admin.sample SET full_name = 'Synthetic renamed' WHERE id = $1", [id(104)]);
  expect(await sampleVisit(id(104))).toBe(other.visit_id);
});

test('ASTR27 (0068): a new sample never dates or links a tube of an archived patient; a sample already on it stays', async () => {
  await as(db, U.operator);
  const pending = await receive('P-90', null, { for: [], on: '2099-03-01' });
  await orderInStudy();
  const fresh = await newSample('Synthetic P-90 plasma', 'P-90', 'D2');
  await as(db, null);
  await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [pending.patient_id]);
  await as(db, U.operator);
  const report = await linkOrder();
  expect(report.refused).toEqual([{ sample_code: fresh.sample_code, reason: PATIENT_ARCHIVED }]);
  expect(report).toMatchObject({ visits_created: 0 });
  expect(report.visits_dated).toBeUndefined();
  expect(await visit(pending.visit_id)).toMatchObject({ day: null });
  expect(await sampleVisit(fresh.id)).toBeNull();
  await as(db, null);
  expect(await count(db, 'SELECT FROM admin.visit WHERE patient_id = $1', [pending.patient_id])).toBe(1);
});

test('ASTR24 (0068): the rollback statements run as written, clear the open refusals and keep merged tokens withdrawn', async () => {
  const text = readFileSync(new URL('../migrations/0068_one_draw_one_visit_round2.sql', import.meta.url), 'utf8');
  const start = '-- BEGIN rollback statements', end = '-- END rollback statements';
  expect(text).toContain(start);
  const statements = text.slice(text.indexOf(start) + start.length, text.indexOf(end)).split('\n')
    .map(line => line.replace(/^--\s?/, '')).join('\n');
  await as(db, U.operator);
  const kept = await receive('P-91', 3);
  const dropped = await receive('P-91', null, { on: '2099-03-05' });
  await merge(kept.visit_id, dropped.visit_id);
  await as(db, U.operator);
  await receive('SYN-001', 1500, { for: [] });
  await orderInStudy();
  await db.query("UPDATE admin.sample SET patient_term = 'SYN-001', time_point_term = 'D1500' WHERE id = $1", [id(103)]);
  await as(db, U.operator);
  await linkOrder();
  expect(await refusalsOf(id(103))).toMatchObject([{ cleared: false }]);
  await as(db, null);
  await db.exec(statements);
  expect(await refusalsOf(id(103))).toMatchObject([{ cleared: true }]);
  expect(await rowOf(dropped.tube_token)).toMatchObject({ state: 'withdrawn', reason: 'archived' });
  // After the rollback a direct write may again move a sample (0067's rules); nothing else changed.
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [kept.visit_id, id(104)]);
});
