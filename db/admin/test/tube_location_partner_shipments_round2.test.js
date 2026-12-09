// 0084: fixes of the second review of 0082-0083 (campaign "sample sync risks", batch W5, round 2: ASTR1-ASTR21).
// Synthetic data only. The two- and three-session findings (ASTR1 and ASTR14 in REPEATABLE READ, ASTR17) are in
// tube_location_partner_shipments_two_sessions.sh (PGlite has one session); this file covers every rule one session at
// a time. Seed (helpers.js): freezer F1 (id 950) holds box BOX-1, whose A1 holds client A's aliquot 105 (sample 103,
// drawn at client A's tube 117); client A's tube 117 left in shipment 960 (its place in TUBE-1 A1 archived 'shipped');
// client B's tube 217 is in TUBE-2 A1; the checked-in tubes of Receive shipment are in RCV-1 A1 and RCV-2 A1.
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
const named = (fn, params) => `SELECT admin.${fn}(${Object.keys(params).map((name, i) => `${name} => $${i + 1}`).join(', ')}) AS r`;
const call = async (fn, params) => (await one(named(fn, params), Object.values(params))).r;
const tube = (code, day, more = {}) => call('receive_tube', { p_client_id: C.A, p_code: code, p_day: day, p_received_on: received, ...more });
const create = (params) => call('create_partner_shipment', params);
const base = () => ({ p_partner: 'Synthetic Centre South', p_sent_on: '2026-03-02', p_carrier: 'Synthetic Courier',
  p_tracking_number: null, p_packed_by: U.admin });
const setPlace = (visitId, freezer, box, position) =>
  db.query('SELECT admin.set_visit_location($1, $2, $3, $4)', [visitId, freezer, box, position]);
const setBox = (box, freezer, rack, previousFreezer, previousRack) =>
  db.query('SELECT admin.set_box_location($1, $2, $3, $4, $5)', [box, freezer, rack, previousFreezer, previousRack]);
// As the migration owner (reads every row, bypasses RLS), then back as the operator.
const owner = async (sql, params) => {
  await as(db, null);
  try { return (await db.query(sql, params)).rows; } finally { await as(db, U.operator); }
};
// A write as it stood before 0084 (a legacy row): the owner with triggers off.
const legacy = async (sql, params) => {
  await as(db, null);
  try {
    await db.exec('SET session_replication_role = replica');
    return (await db.query(sql, params)).rows;
  } finally { await db.exec('SET session_replication_role = DEFAULT'); await as(db, U.operator); }
};
const livePlace = async (visitId) => (await owner(
  'SELECT box, position FROM admin.visit_box_position WHERE visit_id = $1 AND archived_at IS NULL', [visitId]))[0] ?? null;
const newFreezer = async (name) => {
  await as(db, U.admin);
  const f = (await one('SELECT admin.create_freezer($1, $2, NULL) AS id', [name, '−80 °C'])).id;
  await as(db, U.operator);
  return f;
};
// A new aliquot of client A's second sample (id 104, drawn at no tube), in no box.
const newAliquot = async () => (await owner('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id', [C.A, id(104)]))[0].id;
// A new sample of client A's order drawn at that tube (0043), and its aliquot: { sample, aliquot, code }.
const linkedAliquot = async (visitId) => {
  const [s] = await owner("INSERT INTO admin.sample(client_id, order_id, full_name, visit_id) VALUES ($1, $2, 'Synthetic linked', $3) RETURNING id", [C.A, id(101), visitId]);
  const [a] = await owner('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id, aliquot_code', [C.A, s.id]);
  return { sample: s.id, aliquot: a.id, code: a.aliquot_code };
};

// The same cases are tested in the Admin (frontends/admin/tests/tube-location-partner-shipments-round2.test.tsx).
const CLINICAL = ['M-R-N 0042', 'MRN 0042', 'm r n 0042', 'M.R.N. 0042', 'mrn-12345678', 'NHC 77881', 'N-H-C 77881', 'Patient 12',
  'PT-0042', 'MRN No 42', 'EHR-0042', 'MR 12345'];
const POSTAL = ['EA 123456785 PT', 'EA123456785PT', 'RR 123 456 785 GB', 'CP 123 456 785 HC', '1Z 999 AA1 01234 56784', 'MRL-889',
  '9400 1000 0000 0000 0000 00', '7712-3345-901'];

describe('ASTR1: one live line per tube and aliquot in all the shipments', () => {
  test('a second live line of a tube is refused by the database itself (no snapshot can miss it)', async () => {
    const [s] = await owner("INSERT INTO admin.partner_shipment(created_by, partner, sent_on, carrier, packed_by) VALUES ($1, 'Synthetic Centre West', DATE '2026-02-01', 'Synthetic Courier', $1) RETURNING id", [U.operator]);
    await as(db, null);
    expect(await fail(db.query('INSERT INTO admin.partner_shipment_item(shipment_id, client_id, visit_id) VALUES ($1, $2, $3)', [s.id, C.A, id(117)])))
      .toMatchObject({ code: '23505' });
    const fresh = await newAliquot();
    await as(db, null);
    await db.query('INSERT INTO admin.partner_shipment_item(shipment_id, client_id, aliquot_id) VALUES ($1, $2, $3)', [s.id, C.A, fresh]);
    expect(await fail(db.query('INSERT INTO admin.partner_shipment_item(shipment_id, client_id, aliquot_id) VALUES ($1, $2, $3)', [id(960), C.A, fresh])))
      .toMatchObject({ code: '23505' });
  });

  test('archiving a shipment releases its lines: its tube may leave again', async () => {
    await owner("UPDATE admin.partner_shipment SET archived_at = now(), archived_reason = 'Synthetic shipment recorded by mistake' WHERE id = $1", [id(960)]);
    expect(await owner('SELECT archived_reason FROM admin.partner_shipment_item WHERE id = $1', [id(961)])).toEqual([{ archived_reason: 'shipment archived' }]);
    await as(db, U.operator);
    await create({ ...base(), p_visit_ids: [id(117)] });
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment_item WHERE visit_id = $1 AND archived_at IS NULL', [id(117)])).toBe(1);
  });
});

describe('ASTR2: Storage saves a box\'s freezer only over the place it showed', () => {
  test('a reception put the box in F1 after Storage showed it without a freezer: saving F2 is refused; with F1 shown it passes', async () => {
    await as(db, U.operator);
    await setBox('NEW-B', null, null, null, null);
    const f2 = await newFreezer('Freezer F2');
    await tube('P-201', 1, { p_freezer_id: F1, p_box: 'new-b', p_position: 'A1' });
    const e = await fail(setBox('NEW-B', f2, null, null, null));
    expect(e.code).toBe('55000');
    expect(e.message).toMatch(/^Box NEW-B was placed elsewhere since this page was read \(it is now in freezer .+\): reload Storage and choose again\. Nothing was changed\.$/);
    expect(await owner("SELECT freezer_id FROM admin.storage_box_location WHERE box = 'NEW-B'")).toEqual([{ freezer_id: F1 }]);
    await setBox('NEW-B', f2, null, F1, null);
    expect(await owner("SELECT freezer_id FROM admin.storage_box_location WHERE box = 'NEW-B'")).toEqual([{ freezer_id: f2 }]);
  });

  test('a new box: shown as not in the catalog, created; shown so again after another writer created it, refused', async () => {
    await as(db, U.operator);
    await setBox('NEW-C', F1, null, null, null);
    expect(await fail(setBox('new-c', null, null, null, null))).toMatchObject({ code: '55000' });
  });
});

describe('ASTR3: one cell key (C-04, c 4 and C4 are one cell) for every holder', () => {
  test('the key reads a position as the Storage map does', async () => {
    const keys = await owner("SELECT admin.cell_key(x) AS k FROM unnest(ARRAY['C-04', ' c 4 ', 'C4', 'c-4', 'A10', 'B 07', 'C-004', 'Shelf 3', 'a0']) AS x");
    expect(keys.map((r) => r.k)).toEqual(['C4', 'C4', 'C4', 'C4', 'A10', 'B7', 'C-004', 'SHELF 3', 'A0']);
  });

  test('a received tube in C-04 holds C4 for an aliquot, another tube and a checked-in tube', async () => {
    await as(db, U.operator);
    const t = await tube('P-202', 1);
    await setPlace(t.visit_id, F1, 'MAP-1', 'C-04');
    const fresh = await newAliquot();
    await as(db, U.operator);
    expect(await fail(db.query("SELECT admin.place_aliquot($1, 'map-1', 'C4')", [fresh])))
      .toMatchObject({ code: 'PT409', message: expect.stringMatching(/holds a received tube/) });
    const other = await tube('P-203', 1);
    expect(await fail(setPlace(other.visit_id, F1, 'MAP-1', 'c 4'))).toMatchObject({ code: 'PT409' });
    await as(db, null);
    expect(await fail(db.query("INSERT INTO admin.shipment_tube(client_id, shipment_id, sample_id, condition, box, position) VALUES ($1, $2, $3, 'intact', 'MAP-1', 'C4')",
      [C.A, id(102), id(104)]))).toMatchObject({ code: 'PT409' });
  });
});

describe('ASTR5: what left in a live shipment is never placed again', () => {
  test('a shipped tube: a new reception with a place and its page are refused', async () => {
    await as(db, U.operator);
    const t = await tube('P-204', 1, { p_freezer_id: F1, p_box: 'MOTHER-X', p_position: 'A1' });
    await create({ ...base(), p_visit_ids: [t.visit_id] });
    expect(await livePlace(t.visit_id)).toBeNull();
    await as(db, U.operator);
    expect(await fail(tube('P-204', 1, { p_request_key: id(7001), p_freezer_id: F1, p_box: 'MOTHER-X', p_position: 'B1' })))
      .toEqual({ code: '55000', message: 'This tube left in the shipment to the partner centre sent on 2026-03-02: it has no place in the lab' });
    expect(await fail(setPlace(t.visit_id, F1, 'MOTHER-X', 'B1'))).toMatchObject({ code: '55000' });
    expect(await livePlace(t.visit_id)).toBeNull();
  });

  test('a shipped aliquot is not placed in Storage nor offered in "Waiting for a box"', async () => {
    const fresh = await newAliquot();
    await owner("UPDATE admin.\"order\" SET stage = 'received' WHERE id = $1", [id(101)]);
    const waiting = async () => (await db.query('SELECT aliquot_id FROM admin.storage_aliquots(NULL, NULL)')).rows.map((r) => r.aliquot_id);
    expect(await waiting()).toContain(fresh);
    await create({ ...base(), p_aliquot_ids: [fresh] });
    expect(await waiting()).not.toContain(fresh);
    const e = await fail(db.query("SELECT admin.place_aliquot($1, 'BOX-9', 'A1')", [fresh]));
    expect(e.code).toBe('55000');
    expect(e.message).toMatch(/left in the shipment to the partner centre sent on 2026-03-02: it has no place in the lab$/);
  });
});

describe('ASTR8: an aliquot of a tube\'s sample is checked as its tube', () => {
  test('the tube asked for another partner centre, its patient archived, its reception date', async () => {
    await as(db, U.operator);
    const t = await tube('P-205', 1, { p_requested_for: ['partner_centre'], p_partner_recipient: 'Synthetic Centre East' });
    const { aliquot, code } = await linkedAliquot(t.visit_id);
    await as(db, U.operator);
    expect(await fail(create({ ...base(), p_aliquot_ids: [aliquot] }))).toEqual({ code: '22023',
      message: `Aliquot ${code} comes from a tube asked for the partner centre "Synthetic Centre East": record it in a shipment to that centre` });
    expect(await fail(create({ ...base(), p_partner: 'Synthetic Centre East', p_sent_on: '2026-02-27', p_aliquot_ids: [aliquot] }))).toEqual({ code: '22023',
      message: `Aliquot ${code} comes from a tube received on 2026-03-01: the date sent cannot be before it` });
    await owner("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [t.patient_id]);
    expect(await fail(create({ ...base(), p_partner: 'Synthetic Centre East', p_aliquot_ids: [aliquot] }))).toEqual({ code: '55000',
      message: `The patient of the tube of aliquot ${code} is archived: it cannot be sent` });
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment WHERE partner <> $1', ['Synthetic Centre North'])).toBe(0);
  });

  test('the same centre passes', async () => {
    await as(db, U.operator);
    const t = await tube('P-206', 1, { p_requested_for: ['partner_centre'], p_partner_recipient: 'Synthetic Centre East' });
    const { aliquot } = await linkedAliquot(t.visit_id);
    await as(db, U.operator);
    await create({ ...base(), p_partner: 'synthetic centre east', p_aliquot_ids: [aliquot] });
  });
});

describe('ASTR9: a reception date is never after the shipment that took the tube', () => {
  test('the patient page cannot move the date after the date sent (of the tube or of an aliquot of it); on it, it can', async () => {
    await as(db, U.operator);
    const t = await tube('P-207', 1);
    await create({ ...base(), p_visit_ids: [t.visit_id] });
    expect(await fail(db.query('SELECT admin.set_visit_received_on($1, $2)', [t.visit_id, '2026-03-03']))).toEqual({ code: '22023',
      message: 'This tube (or an aliquot of it) left in the shipment to the partner centre sent on 2026-03-02: its reception date cannot be after that' });
    await db.query('SELECT admin.set_visit_received_on($1, $2)', [t.visit_id, '2026-03-02']);
    const u = await tube('P-208', 1);
    const { aliquot } = await linkedAliquot(u.visit_id);
    await as(db, U.operator);
    await create({ ...base(), p_aliquot_ids: [aliquot] });
    expect(await fail(db.query('SELECT admin.set_visit_received_on($1, $2)', [u.visit_id, '2026-03-03']))).toMatchObject({ code: '22023' });
  });
});

describe('ASTR11: explicit clinical prefixes with separators; postal suffixes pass', () => {
  test('the rule itself, and tracking numbers (the cases a tracking number can be written as)', async () => {
    const rule = async (texts) => (await owner('SELECT admin.names_a_clinical_record(x) AS r FROM unnest($1::text[]) WITH ORDINALITY AS t(x, n) ORDER BY n', [texts])).map((r) => r.r);
    expect(await rule(CLINICAL)).toEqual(CLINICAL.map(() => true));
    expect(await rule(POSTAL)).toEqual(POSTAL.map(() => false));
    await as(db, U.operator);
    for (const tracking of CLINICAL.filter((text) => /^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(text))) {
      expect(await fail(create({ ...base(), p_tracking_number: tracking, p_aliquot_ids: [id(105)] })), tracking)
        .toEqual({ code: '22023', message: 'A tracking number must not name a medical record or a patient' });
    }
    for (const [i, tracking] of POSTAL.entries()) {
      const aliquot = await newAliquot();
      await as(db, U.operator);
      await create({ ...base(), p_partner: `Synthetic Centre ${i}`, p_tracking_number: tracking, p_aliquot_ids: [aliquot] });
    }
  });

  test('who confirmed the receipt and the free texts', async () => {
    await as(db, U.operator);
    expect(await fail(db.query('SELECT admin.confirm_partner_shipment_receipt($1, $2, $3)', [id(960), '2026-01-03', 'MRN 0042'])))
      .toEqual({ code: '22023', message: 'Who confirmed it must not name a medical record or a patient' });
    expect(await fail(create({ ...base(), p_carrier: 'Courier M-R-N 0042', p_aliquot_ids: [id(105)] })))
      .toEqual({ code: '22023', message: 'The carrier must not name a medical record or a patient' });
    await db.query('SELECT admin.confirm_partner_shipment_receipt($1, $2, $3)', [id(960), '2026-01-03', 'Reception desk']);
  });
});

describe('ASTR15, ASTR3: cells already shared stop the migration (nothing rewritten)', () => {
  test('an aliquot and a checked-in tube in one cell, and a received tube in A1 with an aliquot in A-01', async () => {
    const old = await freshDb({ before: '0084' });
    try {
      await seedAll(old);
      await as(old, null);
      // Before 0041 each table checked only itself: a checked-in tube in the aliquot's BOX-1 A1.
      await old.exec('SET session_replication_role = replica');
      await old.query("INSERT INTO admin.shipment_tube(client_id, shipment_id, sample_id, condition, box, position) VALUES ($1, $2, $3, 'intact', 'box-1', 'a1')", [C.A, id(102), id(104)]);
      await old.exec('SET session_replication_role = DEFAULT');
      // 0083's key did not read "A-01" as A1: an aliquot of client B in TUBE-2 A-01, next to client B's received tube in A1.
      const [a] = (await old.query('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id, aliquot_code', [C.B, id(204)])).rows;
      await old.query("INSERT INTO admin.box_position(client_id, aliquot_id, box, position) VALUES ($1, $2, 'TUBE-2', 'A-01')", [C.B, a.id]);
      const e = await fail(applyMigrations(old, '0084'));
      expect(e.code).toBe('23505');
      expect(e.message).toMatch(/^0084 stopped, nothing changed: these cells have two live holders/);
      expect(e.message).toMatch(/box (BOX-1|box-1) position A1: aliquot ORD001-S001-A1 \(Storage\), tube ORD001-S002 \(Receive shipment\)/);
      expect(e.message).toContain(`box TUBE-2 position A1: a received tube (Receive a tube), aliquot ${a.aliquot_code} (Storage)`);
      expect((await old.query("SELECT to_regclass('admin.box_position_live_cell_key') AS i")).rows[0].i).toBeNull();
      expect(await count(old, "SELECT 1 FROM admin.box_position WHERE box = 'TUBE-2' AND archived_at IS NULL")).toBe(1);
    } finally { await old.close(); }
  });
});

describe('ASTR16: Storage counts every holder of a box by the common keys', () => {
  test('boxes and cells of the three inventories; one box in any case', async () => {
    const fresh = await newAliquot();
    await as(db, U.operator);
    await db.query("SELECT admin.place_aliquot($1, 'mix-1', 'A1')", [fresh]);
    const t = await tube('P-209', 1);
    await setPlace(t.visit_id, F1, 'MIX-1 ', 'B2');
    const boxes = (await db.query('SELECT box, occupied FROM admin.storage_boxes()')).rows;
    expect(boxes.filter((b) => b.box.toUpperCase().trim() === 'MIX-1')).toEqual([{ box: 'MIX-1', occupied: 2 }]);
    expect(boxes).toContainEqual({ box: 'RCV-1', occupied: 1 });
    expect((await db.query("SELECT aliquot_id FROM admin.storage_aliquots('MIX-1', NULL)")).rows).toEqual([{ aliquot_id: fresh }]);
    expect((await db.query("SELECT kind, label, position FROM admin.storage_box_occupants('mix-1')")).rows)
      .toEqual([{ kind: 'received_tube', label: null, position: 'B2' }]);
    expect((await db.query("SELECT kind, label, position FROM admin.storage_box_occupants('rcv-1')")).rows)
      .toEqual([{ kind: 'checked_in_tube', label: 'ORD001-S001', position: 'A1' }]);
    await as(db, U.aReq);
    expect(await fail(db.query("SELECT * FROM admin.storage_box_occupants('rcv-1')"))).toMatchObject({ code: '42501' });
  });
});

describe('ASTR18: an upgrade over 0082 data still active', () => {
  test('places of a tube and an aliquot in a live shipment, left live by 0082, are archived \'shipped\'', async () => {
    const old = await freshDb({ before: '0083' });
    try {
      await seedAll(old);
      await as(old, null);
      // 0082 never archived a shipped tube's place: client A's tube 117 still in TUBE-1 A1; and an aliquot shipped from BOX-1.
      await old.query('UPDATE admin.visit_box_position SET archived_at = NULL, archived_reason = NULL WHERE id = $1', [id(130)]);
      await old.query('INSERT INTO admin.partner_shipment_item(shipment_id, client_id, aliquot_id) VALUES ($1, $2, $3)', [id(960), C.A, id(105)]);
      await applyMigrations(old, '0083');
      expect((await old.query('SELECT archived_reason FROM admin.visit_box_position WHERE id = $1', [id(130)])).rows).toEqual([{ archived_reason: 'shipped' }]);
      expect((await old.query('SELECT archived_reason FROM admin.box_position WHERE aliquot_id = $1', [id(105)])).rows).toEqual([{ archived_reason: 'shipped' }]);
      // The slots are free again.
      await as(old, U.operator);
      const fresh = (await old.query("SELECT admin.receive_tube(p_client_id => $1, p_code => 'P-210', p_day => 1, p_freezer_id => $2, p_box => 'TUBE-1', p_position => 'A1') AS r", [C.A, F1])).rows[0].r;
      expect(fresh.visit_id).toMatch(/-/);
    } finally { await old.close(); }
  });
});

describe('ASTR19: one rule for the partner recipient, at reception and in a shipment', () => {
  test('reception refuses an email address and a clinical prefix, without repeating them', async () => {
    await as(db, U.operator);
    for (const recipient of ['desk.synthetic@example.test', 'Centre MRN 0042']) {
      const e = await fail(tube('P-211', 1, { p_requested_for: ['partner_centre'], p_partner_recipient: recipient }));
      expect(e, recipient).toEqual({ code: '22023',
        message: 'The partner recipient must not contain a medical record number, a patient record or an email address' });
    }
  });

  test('an older recipient the rules refuse is never shown, and is corrected by receiving the tube again', async () => {
    await as(db, U.operator);
    const t = await tube('P-212', 1);
    await legacy("UPDATE admin.visit SET requested_for = '{partner_centre}', partner_recipient = 'desk.synthetic@example.test' WHERE id = $1", [t.visit_id]);
    const e = await fail(create({ ...base(), p_visit_ids: [t.visit_id] }));
    expect(e.code).toBe('22023');
    expect(e.message).not.toMatch(/example\.test/);
    expect(e.message).toBe('Tube P-212 day 1 was asked for a partner centre recorded in a way the current rules refuse: receive it again with the right partner centre, then record it');
    await tube('P-212', 1, { p_requested_for: ['partner_centre'], p_partner_recipient: 'Synthetic Centre South' });
    await create({ ...base(), p_visit_ids: [t.visit_id] });
  });
});

describe('ASTR20: no clinical identifier in a box or a position', () => {
  test('every writer refuses it before writing; nothing reaches the audit trail', async () => {
    await as(db, U.operator);
    const t = await tube('P-213', 1);
    for (const [box, position] of [['MRN 0042', 'A1'], ['MOTHER-Z', 'Patient-12'], ['desk@example.test', 'A1']]) {
      expect(await fail(setPlace(t.visit_id, F1, box, position)), box + position).toMatchObject({ code: '22023' });
    }
    expect(await fail(tube('P-214', 1, { p_freezer_id: F1, p_box: 'NHC 77881', p_position: 'A1' }))).toMatchObject({ code: '22023' });
    const fresh = await newAliquot();
    await as(db, U.operator);
    expect(await fail(db.query("SELECT admin.place_aliquot($1, 'Patient 12', 'A1')", [fresh]))).toEqual({ code: '22023',
      message: 'A box label must not name a patient record or an email address: choose another label' });
    expect(await fail(setBox('M-R-N 0042', F1, null, null, null))).toMatchObject({ code: '22023' });
    await as(db, null);
    expect(await fail(db.query("INSERT INTO admin.shipment_tube(client_id, shipment_id, sample_id, condition, box, position) VALUES ($1, $2, $3, 'intact', 'mrn 0042', 'A1')",
      [C.A, id(102), id(104)]))).toMatchObject({ code: '22023' });
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE after::text ~* '(mrn 0042|patient.12|nhc 77881|m-r-n)'")).toBe(0);
  });

  test('a label stored before 0084 that the rules refuse is hidden in errors', async () => {
    await as(db, U.operator);
    const keep = await tube('P-215', 1);
    const drop = await tube('P-215', null);
    await legacy("INSERT INTO admin.visit_box_position(client_id, visit_id, box, position) VALUES ($1, $2, 'MRN 0042', 'A1')", [C.A, drop.visit_id]);
    const e = await fail(db.query('SELECT admin.merge_visits($1, $2, $3)', [keep.visit_id, drop.visit_id, REASON]));
    expect(e).toEqual({ code: '55000',
      message: 'The tube merged away is in box (label hidden) position A1: clear its place (or merge the other way) before merging' });
  });
});

describe('replay and installation', () => {
  test('0084 applied again: no error, no row changed', async () => {
    await as(db, U.operator);
    await tube('P-216', 1, { p_freezer_id: F1, p_box: 'MOTHER-R', p_position: 'A1' });
    await as(db, null);
    const snapshot = async () => ({
      places: (await db.query('SELECT id, box, position, archived_at FROM admin.visit_box_position ORDER BY id')).rows,
      boxes: (await db.query('SELECT * FROM admin.storage_box_location ORDER BY id')).rows,
      items: (await db.query('SELECT id, archived_at FROM admin.partner_shipment_item ORDER BY id')).rows,
      audit: await count(db, 'SELECT 1 FROM admin.audit_event'),
    });
    const before = await snapshot();
    await applyMigrations(db, '0084');
    expect(await snapshot()).toEqual(before);
  });

  test('definer functions keep their pinned search_path; only the writers and reads are granted', async () => {
    await as(db, null);
    const rows = (await db.query(`SELECT p.oid::regprocedure::text AS f, p.prosecdef AS definer, array_to_string(p.proconfig, ',') AS path,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
      FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
    [['set_box_location', 'storage_box_occupants', 'storage_boxes', 'storage_aliquots', 'place_aliquot', 'check_in_tube', 'cell_key',
      'names_a_clinical_record', 'storage_label_refused', 'shown_label', 'partner_recipient_refused', 'refuse_clinical_storage_label',
      'release_partner_shipment_items', 'refuse_partner_recipient', 'refuse_reception_after_shipment']])).rows;
    const granted = ['admin.set_box_location(text,uuid,uuid,uuid,uuid)', 'admin.storage_box_occupants(text)', 'admin.storage_boxes()',
      'admin.storage_aliquots(text,text)', 'admin.place_aliquot(uuid,text,text)', 'admin.check_in_tube(uuid,text,text,text,text,text)'];
    expect(rows.map((r) => r.f).sort()).toEqual([...granted, 'admin.cell_key(text)', 'admin.names_a_clinical_record(text)',
      'admin.storage_label_refused(text)', 'admin.shown_label(text)', 'admin.partner_recipient_refused(text)',
      'admin.refuse_clinical_storage_label()', 'admin.release_partner_shipment_items()', 'admin.refuse_partner_recipient()',
      'admin.refuse_reception_after_shipment()'].sort());
    for (const r of rows) {
      expect({ f: r.f, app: r.app, anon: r.anon }).toEqual({ f: r.f, app: granted.includes(r.f), anon: false });
      if (r.definer) expect(r.path, r.f).toMatch(/^search_path=pg_catalog/);
      if (granted.includes(r.f)) expect(r.definer, r.f).toBe(true);
    }
  });
});
