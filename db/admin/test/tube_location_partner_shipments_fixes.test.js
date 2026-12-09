// 0083: fixes of the review of 0082 (campaign "sample sync risks", batch W5, round 1: ASTR1-ASTR14). Synthetic data only.
// The two-session findings (ASTR1, ASTR2) are in tube_location_partner_shipments_two_sessions.sh (PGlite has one
// session); this file covers every rule one session at a time.
// Seed (helpers.js): freezer F1 (id 950) holds box BOX-1, whose A1 holds client A's aliquot 105 in Storage; client B's
// aliquot 205 is in BOX-2 A1; client A's tube 117 was in TUBE-1 A1 and left in shipment 960 (its place archived
// 'shipped'); client B's tube 217 is in TUBE-2 A1.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const F1 = id(950);
const received = '2026-03-01';
const REASON = 'Synthetic duplicate of the same draw';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const fail = (p) => p.then(() => ({ code: 'ok' }), (e) => ({ code: e.code, message: e.message }));
const named = (fn, params) => {
  const names = Object.keys(params);
  return `SELECT admin.${fn}(${names.map((name, i) => `${name} => $${i + 1}`).join(', ')}) AS r`;
};
const call = async (fn, params) => (await one(named(fn, params), Object.values(params))).r;
const tube = (code, day, more = {}) => call('receive_tube', { p_client_id: C.A, p_code: code, p_day: day, p_received_on: received, ...more });
const create = (params) => call('create_partner_shipment', params);
const base = () => ({ p_partner: 'Synthetic Centre South', p_sent_on: '2026-03-02', p_carrier: 'Synthetic Courier',
  p_tracking_number: '1Z 999 AA1 01234 56784', p_packed_by: U.admin });
const setPlace = (visitId, freezer, box, position) =>
  db.query('SELECT admin.set_visit_location($1, $2, $3, $4)', [visitId, freezer, box, position]);
// 0084 (ASTR2): Storage sends the place it showed; read here as the caller (lab staff read the catalog; anyone else
// reads nothing and is refused by the role check first).
const setBox = async (box, freezer, rack = null) => {
  const shown = (await db.query('SELECT freezer_id, rack_id FROM admin.storage_box_location WHERE upper(btrim(box)) = upper(btrim($1))', [box])).rows[0];
  return db.query('SELECT admin.set_box_location($1, $2, $3, $4, $5)', [box, freezer, rack, shown?.freezer_id ?? null, shown?.rack_id ?? null]);
};
// As the migration owner (reads every row), then back as the operator.
const owner = async (sql, params) => {
  await as(db, null);
  try { return (await db.query(sql, params)).rows; } finally { await as(db, U.operator); }
};
const livePlace = async (visitId) => (await owner(
  'SELECT box, position FROM admin.visit_box_position WHERE visit_id = $1 AND archived_at IS NULL', [visitId]))[0] ?? null;
const newFreezer = async (name) => {
  await as(db, U.admin);
  const f = (await one('SELECT admin.create_freezer($1, $2, NULL) AS id', [name, '−80 °C'])).id;
  await as(db, U.operator);
  return f;
};
// A new aliquot of client A's second sample (id 104), in no box.
const newAliquot = async () => (await owner('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id', [C.A, id(104)]))[0].id;

describe('ASTR3: one key for a box and a position (trimmed, any case)', () => {
  test('Storage refuses an aliquot in a slot another aliquot holds written in another case', async () => {
    const fresh = await newAliquot();
    await as(db, U.operator);
    expect(await fail(db.query("SELECT admin.place_aliquot($1, 'box-1', 'a1')", [fresh])))
      .toMatchObject({ code: 'PT409', message: expect.stringMatching(/already holds aliquot ORD001-S001-A1 in Storage/) });
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.box_position WHERE aliquot_id = $1', [fresh])).toBe(0);
  });

  test('two checked-in tubes of Receive shipment never share a slot written in another case', async () => {
    await as(db, null);
    const e = await fail(db.query("INSERT INTO admin.shipment_tube(client_id, shipment_id, sample_id, condition, box, position) VALUES ($1, $2, $3, 'intact', ' rcv-1 ', 'a1')",
      [C.A, id(102), id(104)]));
    expect(e).toMatchObject({ code: 'PT409', message: expect.stringMatching(/holds tube ORD001-S001 \(checked in at Receive shipment\)/) });
  });

  test("a box is one row of the catalog in any case: Storage changes that row, a tube's freezer is checked against it", async () => {
    await as(db, U.operator);
    const f2 = await newFreezer('Freezer F2');
    await setBox(' box-1 ', f2);
    expect(await owner("SELECT box, freezer_id, rack_id FROM admin.storage_box_location WHERE upper(box) = 'BOX-1'"))
      .toEqual([{ box: 'BOX-1', freezer_id: f2, rack_id: null }]);
    // BOX-1 is now in F2: a tube put in "Box-1" of F1 is refused; in F2 it goes in, under the catalog's spelling.
    const r = await tube('P-90', 1);
    expect(await fail(setPlace(r.visit_id, F1, 'Box-1', 'C3')))
      .toMatchObject({ code: '22023', message: 'Box BOX-1 is in freezer Freezer F2; choose that freezer or another box' });
    await setPlace(r.visit_id, f2, 'Box-1', 'C3');
    expect(await livePlace(r.visit_id)).toEqual({ box: 'BOX-1', position: 'C3' });
    expect(await owner("SELECT count(*)::int AS n FROM admin.storage_box_location WHERE upper(box) = 'BOX-1'")).toEqual([{ n: 1 }]);
  });

  test('0083 stops with a clear message, changing nothing, when two live rows already share a key', async () => {
    await db.close();
    db = await freshDb({ seed: false, before: '0083' });
    await seedAll(db);
    await as(db, null);
    // Two boxes of the catalog "BOX-1" and "box-1" (0041's literal UNIQUE let them in).
    await db.query("INSERT INTO admin.storage_box_location(box, freezer_id) VALUES ('box-1', NULL)");
    const e = await fail(applyMigrations(db, '0083'));
    expect(e.message).toMatch(/^0083 stopped, nothing changed: the storage box catalog has two rows for box BOX-1 written in another case or spacing/);
    expect(await count(db, "SELECT 1 FROM admin.storage_box_location WHERE upper(box) = 'BOX-1'")).toBe(2);
    expect(await count(db, "SELECT 1 FROM pg_proc WHERE proname = 'slot_key'")).toBe(0);
  });

  test('0083 stops when two live aliquots in Storage share a slot written in another case', async () => {
    await db.close();
    db = await freshDb({ seed: false, before: '0083' });
    await seedAll(db);
    await as(db, null);
    const a = (await one('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id', [C.A, id(104)])).id;
    await db.query("INSERT INTO admin.box_position(client_id, aliquot_id, box, position) VALUES ($1, $2, 'box-1', 'a1')", [C.A, a]);
    const e = await fail(applyMigrations(db, '0083'));
    expect(e.message).toMatch(/^0083 stopped, nothing changed: two live aliquots in Storage share box BOX-1 position A1/);
    expect(await count(db, 'SELECT 1 FROM admin.box_position WHERE archived_at IS NULL')).toBe(3);
  });
});

describe('ASTR4: a reception never moves a tube already placed', () => {
  test('a lost answer retried with another key keeps the place; a tube without a place takes one', async () => {
    await as(db, U.operator);
    const first = await tube('P-91', 1, { p_request_key: id(7901), p_freezer_id: F1, p_box: 'MOTHER-A', p_position: 'A1' });
    const again = await tube('P-91', 1, { p_request_key: id(7902), p_freezer_id: F1, p_box: 'MOTHER-A', p_position: 'B2' });
    expect(again).toMatchObject({ visit_id: first.visit_id, visit_created: false });
    expect(await livePlace(first.visit_id)).toEqual({ box: 'MOTHER-A', position: 'A1' });
    expect(await owner('SELECT count(*)::int AS n FROM admin.visit_box_position WHERE visit_id = $1', [first.visit_id])).toEqual([{ n: 1 }]);
    // B2 is still free.
    const other = await tube('P-92', 1, { p_freezer_id: F1, p_box: 'MOTHER-A', p_position: 'B2' });
    expect(await livePlace(other.visit_id)).toEqual({ box: 'MOTHER-A', position: 'B2' });
    // A tube received without a place, received again with one: placed (not a move).
    const bare = await tube('P-93', 1);
    await tube('P-93', 1, { p_freezer_id: F1, p_box: 'MOTHER-A', p_position: 'C3' });
    expect(await livePlace(bare.visit_id)).toEqual({ box: 'MOTHER-A', position: 'C3' });
    // Moving stays on the tube's page.
    await setPlace(first.visit_id, F1, 'MOTHER-A', 'D4');
    expect(await livePlace(first.visit_id)).toEqual({ box: 'MOTHER-A', position: 'D4' });
  });
});

describe('ASTR5: what leaves no longer holds its position', () => {
  test('the seed: no tube or aliquot of a live shipment keeps a live place', async () => {
    await as(db, null);
    expect(await count(db, `SELECT 1 FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
      WHERE i.archived_at IS NULL AND s.archived_at IS NULL
        AND (EXISTS (SELECT FROM admin.visit_box_position p WHERE p.visit_id = i.visit_id AND p.archived_at IS NULL)
          OR EXISTS (SELECT FROM admin.box_position p WHERE p.aliquot_id = i.aliquot_id AND p.archived_at IS NULL))`)).toBe(0);
  });

  test("recording a shipment archives the tube's and the aliquot's places ('shipped'), in the same transaction", async () => {
    await as(db, U.operator);
    const t = await tube('P-94', 1, { p_freezer_id: F1, p_box: 'MOTHER-B', p_position: 'A1' });
    await create({ ...base(), p_visit_ids: [t.visit_id], p_aliquot_ids: [id(105)] });
    expect(await livePlace(t.visit_id)).toBeNull();
    expect(await owner('SELECT archived_reason FROM admin.visit_box_position WHERE visit_id = $1', [t.visit_id])).toEqual([{ archived_reason: 'shipped' }]);
    expect(await owner('SELECT box, archived_reason FROM admin.box_position WHERE aliquot_id = $1', [id(105)])).toEqual([{ box: 'BOX-1', archived_reason: 'shipped' }]);
    // Both slots are free again.
    const next = await tube('P-95', 1, { p_freezer_id: F1, p_box: 'MOTHER-B', p_position: 'A1' });
    expect(await livePlace(next.visit_id)).toEqual({ box: 'MOTHER-B', position: 'A1' });
    const fresh = await newAliquot();
    await db.query("SELECT admin.place_aliquot($1, 'BOX-1', 'A1')", [fresh]);
    // A refused shipment archives nothing.
    const kept = await tube('P-96', 1, { p_freezer_id: F1, p_box: 'MOTHER-B', p_position: 'B1' });
    expect(await fail(create({ ...base(), p_visit_ids: [kept.visit_id, t.visit_id] }))).toMatchObject({ code: '23505' });
    expect(await livePlace(kept.visit_id)).toEqual({ box: 'MOTHER-B', position: 'B1' });
  });
});

describe('ASTR6: a merge never leaves a place or a shipment on the tube merged away', () => {
  const twoTubes = async (code) => {
    const pending = await tube(code, null);
    const dated = (await owner('INSERT INTO admin.visit(client_id, patient_id, day) VALUES ($1, $2, 4) RETURNING id', [C.A, pending.patient_id]))[0].id;
    return { keep: dated, drop: pending.visit_id };
  };
  const merge = (keep, drop) => db.query('SELECT admin.merge_visits($1, $2, $3)', [keep, drop, REASON]);

  test('refused while the tube merged away has a place; merged once its place is cleared', async () => {
    await as(db, U.operator);
    const { keep, drop } = await twoTubes('P-97');
    await setPlace(drop, F1, 'MOTHER-C', 'A1');
    expect(await fail(merge(keep, drop))).toEqual({ code: '55000',
      message: 'The tube merged away is in box MOTHER-C position A1: clear its place (or merge the other way) before merging' });
    expect(await owner('SELECT archived_at FROM admin.visit WHERE id = $1', [drop])).toEqual([{ archived_at: null }]);
    await db.query('SELECT admin.clear_visit_location($1, $2)', [drop, 'Synthetic tube moved before the merge']);
    await merge(keep, drop);
  });

  test('refused while the tube merged away is in a shipment to the partner centre', async () => {
    await as(db, U.operator);
    const { keep, drop } = await twoTubes('P-98');
    await create({ ...base(), p_visit_ids: [drop] });
    expect(await fail(merge(keep, drop))).toEqual({ code: '55000',
      message: 'The tube merged away left in the shipment to the partner centre sent on 2026-03-02: it cannot be merged away (merge the other way)' });
  });
});

describe('ASTR8: the recipient asked for and the patient, checked under the tube\'s lock', () => {
  test('a tube asked for one partner centre is refused in a shipment to another; the same centre in any case passes', async () => {
    await as(db, U.operator);
    const t = await tube('P-99', 1, { p_requested_for: ['partner_centre'], p_partner_recipient: 'Synthetic Centre East' });
    expect(await fail(create({ ...base(), p_visit_ids: [t.visit_id] }))).toEqual({ code: '22023',
      message: 'Tube P-99 day 1 was asked for the partner centre "Synthetic Centre East": record it in a shipment to that centre' });
    await create({ ...base(), p_partner: ' synthetic centre east ', p_visit_ids: [t.visit_id] });
  });

  test("a tube whose patient was archived is refused", async () => {
    await as(db, U.operator);
    const t = await tube('P-100', 1);
    await owner("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [t.patient_id]);
    expect(await fail(create({ ...base(), p_visit_ids: [t.visit_id] }))).toEqual({ code: '55000',
      message: 'The patient of tube P-100 day 1 is archived: it cannot be sent' });
  });
});

describe('ASTR9: a tube never leaves before it was received', () => {
  test('a date sent before the reception date is refused', async () => {
    await as(db, U.operator);
    const t = await tube('P-101', 1, { p_received_on: '2026-03-05' });
    expect(await fail(create({ ...base(), p_visit_ids: [t.visit_id] }))).toEqual({ code: '22023',
      message: 'Tube P-101 day 1 was received on 2026-03-05: the date sent cannot be before it' });
    await create({ ...base(), p_sent_on: '2026-03-05', p_visit_ids: [t.visit_id] });
  });
});

describe('ASTR10: a record-number-shaped patient code never reaches a shipment error', () => {
  test('the refusals of a tube whose stored code the rule refuses (a legacy bare number) do not name it', async () => {
    const [p] = await owner("INSERT INTO admin.patient(client_id, code) VALUES ($1, '40417') RETURNING id", [C.A]);
    const [v] = await owner('INSERT INTO admin.visit(client_id, patient_id, day, received_on) VALUES ($1, $2, 3, $3) RETURNING id', [C.A, p.id, received]);
    await as(db, U.operator);
    await create({ ...base(), p_visit_ids: [v.id] });
    const e = await fail(create({ ...base(), p_visit_ids: [v.id] }));
    expect(e).toEqual({ code: '23505', message: 'A tube chosen (day 3) already left in the shipment sent on 2026-03-02' });
    await owner("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [p.id]);
    const archived = await fail(create({ ...base(), p_partner: 'Synthetic Centre West', p_visit_ids: [v.id] }));
    expect(archived.message).not.toMatch(/40417/);
  });
});

describe('ASTR11: no email address or explicit record number in a shipment\'s text', () => {
  test('an email address in the partner, the carrier or who confirmed is refused, without repeating it', async () => {
    await as(db, U.operator);
    for (const [field, label] of [['p_partner', 'The partner centre'], ['p_carrier', 'The carrier']]) {
      const e = await fail(create({ ...base(), [field]: 'desk.synthetic@example.test', p_aliquot_ids: [id(105)] }));
      expect(e, field).toEqual({ code: '22023', message: `${label} must not contain an email address` });
    }
    expect(await fail(db.query('SELECT admin.confirm_partner_shipment_receipt($1, $2, $3)', [id(960), '2026-01-03', 'Desk (desk＠example.test)'])))
      .toEqual({ code: '22023', message: 'Who confirmed it must not contain an email address' });
  });

  test('a tracking number with an explicit clinical prefix is refused; carriers\' numbers pass', async () => {
    await as(db, U.operator);
    for (const tracking of ['MRN 4521', 'mrn-12345678', 'MRN12345678', 'NHC 77881', 'Patient 1234', 'EMR-0042', 'MR 12345']) {
      expect(await fail(create({ ...base(), p_tracking_number: tracking, p_aliquot_ids: [id(105)] })), tracking)
        .toEqual({ code: '22023', message: 'A tracking number must not name a medical record or a patient' });
    }
    const ok = ['9400 1000 0000 0000 0000 00', 'EA123456789US', '1Z999AA10123456784', 'MRL-889', '7712-3345-901'];
    for (const [i, tracking] of ok.entries()) {
      const aliquot = await newAliquot();
      await create({ ...base(), p_partner: `Synthetic Centre ${i}`, p_tracking_number: tracking, p_aliquot_ids: [aliquot] });
    }
  });
});

describe('ASTR14: Storage keeps the freezer of a box holding received tubes', () => {
  test('clearing the freezer of a box with a tube in it is refused (any case); moving the box or clearing an empty one passes', async () => {
    await as(db, U.operator);
    const t = await tube('P-102', 1, { p_freezer_id: F1, p_box: 'MOTHER-D', p_position: 'A1' });
    expect(await fail(setBox('mother-d', null))).toEqual({ code: '55000',
      message: 'Box MOTHER-D holds received tubes (Receive a tube): move them to another box before clearing its freezer' });
    const f2 = await newFreezer('Freezer F2');
    await setBox('MOTHER-D', f2);
    expect(await owner("SELECT freezer_id FROM admin.storage_box_location WHERE box = 'MOTHER-D'")).toEqual([{ freezer_id: f2 }]);
    await db.query('SELECT admin.clear_visit_location($1, $2)', [t.visit_id, 'Synthetic tube used up']);
    await setBox('MOTHER-D', null);
    expect(await owner("SELECT freezer_id FROM admin.storage_box_location WHERE box = 'MOTHER-D'")).toEqual([{ freezer_id: null }]);
  });
});

describe('replay', () => {
  test('0083 applied again: no error, no row changed', async () => {
    await as(db, U.operator);
    await tube('P-103', 1, { p_freezer_id: F1, p_box: 'MOTHER-E', p_position: 'A1' });
    await as(db, null);
    const snapshot = async () => ({
      places: (await db.query('SELECT id, box, position, archived_at FROM admin.visit_box_position ORDER BY id')).rows,
      boxes: (await db.query('SELECT * FROM admin.storage_box_location ORDER BY id')).rows,
      audit: await count(db, 'SELECT 1 FROM admin.audit_event'),
    });
    const before = await snapshot();
    await applyMigrations(db, '0083');
    expect(await snapshot()).toEqual(before);
  });

  test('definer writers keep their pinned search_path and grants', async () => {
    await as(db, null);
    const rows = (await db.query(`SELECT p.proname AS f, p.prosecdef AS definer, array_to_string(p.proconfig, ',') AS path,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
      FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
    [['set_box_location', 'merge_visits', 'create_partner_shipment', 'receive_tube', 'receive_tube_label', 'place_visit_tube']])).rows;
    expect(rows.map((r) => [r.f, r.definer, r.app, r.anon])).toEqual([
      ['create_partner_shipment', true, true, false], ['merge_visits', true, true, false], ['place_visit_tube', false, false, false],
      ['receive_tube', true, true, false], ['receive_tube_label', true, true, false], ['set_box_location', true, true, false]]);
    for (const r of rows) expect(r.path, r.f).toMatch(/^search_path=pg_catalog/);
  });
});
