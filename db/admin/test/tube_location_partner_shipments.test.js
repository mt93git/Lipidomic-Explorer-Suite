// 0082: where a mother tube is (risk 15) and what leaves for the partner centre (risk 16), campaign "sample sync risks",
// batch W5. Synthetic data only.
// Seed (helpers.js): freezer F1 (id 950) holds box BOX-1, whose A1 holds client A's aliquot 105 in Storage; client B's
// tube (visit 217) is in box TUBE-2 position A1; shipment 960 to "Synthetic Centre North", not confirmed yet, holds
// client A's tube 117 (its place in TUBE-1 A1 archived 'shipped', 0083) and a withdrawn line of client B's aliquot 205.
// Tubes are received on 2026-03-01, before the shipments' dates (0083, ASTR9).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, count, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const F1 = id(950);
const date = '2026-03-01';
const REASON = 'Synthetic tube used up for the assay';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const fail = (p) => p.then(() => ({ code: 'ok' }), (e) => ({ code: e.code, message: e.message }));
const named = (fn, params) => {
  const names = Object.keys(params);
  return `SELECT admin.${fn}(${names.map((name, i) => `${name} => $${i + 1}`).join(', ')}) AS r`;
};
// admin.receive_tube (or receive_tube_label) with named parameters, as PostgREST calls it.
const receive = async (params, fn = 'receive_tube') => (await one(named(fn, params), Object.values(params))).r;
const tube = (code, day, more = {}) => receive({ p_client_id: C.A, p_code: code, p_day: day, p_received_on: date, ...more });
const place = async (visitId) => {
  const who = await one("SELECT current_setting('request.jwt.claim.sub', true) AS sub");
  await as(db, null);
  const rows = (await db.query(`SELECT p.box, p.position, l.freezer_id FROM admin.visit_box_position p
    LEFT JOIN admin.storage_box_location l ON l.box = p.box WHERE p.visit_id = $1 AND p.archived_at IS NULL`, [visitId])).rows;
  if (who.sub) await as(db, who.sub);
  return rows[0] ?? null;
};
const setPlace = (visitId, freezer, box, position) =>
  db.query('SELECT admin.set_visit_location($1, $2, $3, $4) AS r', [visitId, freezer, box, position]);
const newFreezer = async (name) => {
  await as(db, U.admin);
  const f = (await one('SELECT admin.create_freezer($1, $2, NULL) AS id', [name, '−80 °C'])).id;
  await as(db, U.operator);
  return f;
};

describe('installation', () => {
  test('definer functions with a pinned search_path; the app executes only the writers; tables are read-only', async () => {
    await as(db, null);
    const rows = (await db.query(`SELECT p.oid::regprocedure::text AS f, p.prosecdef AS definer, array_to_string(p.proconfig, ',') AS path,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
      FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
    [['set_visit_location', 'clear_visit_location', 'receive_tube', 'receive_tube_label', 'create_partner_shipment',
      'confirm_partner_shipment_receipt', 'place_visit_tube', 'visit_place_given', 'partner_shipment_text']])).rows;
    // One receive_tube and one receive_tube_label: the old signatures are gone (PostgREST picks by argument names).
    expect(rows.map((r) => r.f.replace(/\(.*/, ''))).toEqual(['admin.clear_visit_location', 'admin.confirm_partner_shipment_receipt',
      'admin.create_partner_shipment', 'admin.partner_shipment_text', 'admin.place_visit_tube', 'admin.receive_tube', 'admin.receive_tube_label',
      'admin.set_visit_location', 'admin.visit_place_given']);
    for (const r of rows) {
      const writer = !['admin.place_visit_tube', 'admin.visit_place_given', 'admin.partner_shipment_text'].includes(r.f.replace(/\(.*/, ''));
      expect({ f: r.f, definer: r.definer, app: r.app, anon: r.anon }).toEqual({ f: r.f, definer: writer, app: writer, anon: false });
      expect(r.path, r.f).toMatch(/^search_path=pg_catalog/);
    }
    for (const t of ['visit_box_position', 'partner_shipment', 'partner_shipment_item']) {
      const priv = async (p) => (await one(`SELECT has_table_privilege('authenticated', 'admin.${t}', $1) AS ok`, [p])).ok;
      expect([await priv('SELECT'), await priv('INSERT'), await priv('UPDATE'), await priv('DELETE')], t).toEqual([true, false, false, false]);
    }
  });
});

describe('replay', () => {
  test('0082 applied again: no error, no row changed, one receive_tube and one receive_tube_label', async () => {
    await as(db, U.operator);
    const r = await tube('P-70', 1, { p_freezer_id: F1, p_box: 'MOTHER-0', p_position: 'A1' });
    await as(db, null);
    const snapshot = async () => ({
      places: (await db.query('SELECT id, box, position, archived_at FROM admin.visit_box_position ORDER BY id')).rows,
      shipments: (await db.query('SELECT * FROM admin.partner_shipment ORDER BY id')).rows,
      items: (await db.query('SELECT * FROM admin.partner_shipment_item ORDER BY id')).rows,
      audit: await count(db, 'SELECT 1 FROM admin.audit_event'),
    });
    const before = await snapshot();
    await applyMigrations(db, '0082');
    expect(await snapshot()).toEqual(before);
    expect(await count(db, "SELECT 1 FROM pg_proc WHERE pronamespace = 'admin'::regnamespace AND proname IN ('receive_tube', 'receive_tube_label')")).toBe(2);
    await as(db, U.operator);
    expect(await place(r.visit_id)).toEqual({ box: 'MOTHER-0', position: 'A1', freezer_id: F1 });
  });
});

describe('risk 15: the mother tube has a place', () => {
  test('at reception: the tube goes into the box and position; a new box is recorded in the freezer chosen; audited', async () => {
    await as(db, U.operator);
    const r = await tube('P-71', 2, { p_freezer_id: F1, p_box: ' MOTHER-1 ', p_position: ' B3 ' });
    expect(r.visit_created).toBe(true);
    expect(await place(r.visit_id)).toEqual({ box: 'MOTHER-1', position: 'B3', freezer_id: F1 });
    await as(db, null);
    expect(await one("SELECT actor, client_id, action, after->>'box' AS box FROM admin.audit_event WHERE entity = 'visit_box_position' AND after->>'visit_id' = $1", [r.visit_id]))
      .toEqual({ actor: U.operator, client_id: C.A, action: 'INSERT', box: 'MOTHER-1' });
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'storage_box_location' AND after->>'box' = 'MOTHER-1'")).toBe(1);
  });

  test('a box already in the freezer chosen (BOX-1 in F1) takes the tube in a free position; through receive_tube_label too', async () => {
    await as(db, U.operator);
    const r = await receive({ p_label: 'P-72-D1', p_client_id: C.A, p_code: 'P-72', p_day: 1, p_received_on: date,
      p_freezer_id: F1, p_box: 'BOX-1', p_position: 'A2' }, 'receive_tube_label');
    expect(await place(r.visit_id)).toEqual({ box: 'BOX-1', position: 'A2', freezer_id: F1 });
    await as(db, null);
    // The box keeps its rack (it already had a place).
    expect(await one("SELECT rack_id FROM admin.storage_box_location WHERE box = 'BOX-1'")).toEqual({ rack_id: id(951) });
  });

  test('a reception without a place works exactly as before: same answer, no place, nothing in the box catalog', async () => {
    await as(db, U.operator);
    const boxes = await count(db, 'SELECT 1 FROM admin.storage_box_location');
    const r = await tube('P-73', 0);
    expect(Object.keys(r).sort()).toEqual(['patient_created', 'patient_id', 'received_on', 'tube_issue', 'tube_token', 'visit_created', 'visit_id']);
    expect(r).toMatchObject({ patient_created: true, visit_created: true, received_on: date });
    expect(await place(r.visit_id)).toBeNull();
    expect(await count(db, 'SELECT 1 FROM admin.storage_box_location')).toBe(boxes);
    // Positional calls of the old thirteen arguments still resolve.
    const old = (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS t', [C.A, 'P-74', 1, [], date])).t;
    expect(old.visit_created).toBe(true);
  });

  test('a repeated reception (same request key) does not move the tube, even with another place', async () => {
    await as(db, U.operator);
    const key = id(7801);
    const first = await tube('P-75', 3, { p_request_key: key, p_freezer_id: F1, p_box: 'MOTHER-2', p_position: 'A1' });
    expect(await tube('P-75', 3, { p_request_key: key, p_freezer_id: F1, p_box: 'MOTHER-2', p_position: 'C9' })).toEqual(first);
    expect(await tube('P-75', 3, { p_request_key: key })).toEqual(first);
    expect(await place(first.visit_id)).toEqual({ box: 'MOTHER-2', position: 'A1', freezer_id: F1 });
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.visit_box_position WHERE visit_id = $1', [first.visit_id])).toBe(1);
  });

  test('a taken position is refused (an aliquot in Storage, another tube, any case) and nothing is recorded', async () => {
    await as(db, U.operator);
    const patients = await count(db, 'SELECT 1 FROM admin.patient');
    const a = await fail(tube('P-76', 1, { p_freezer_id: F1, p_box: 'BOX-1', p_position: 'a1' }));
    expect(a).toMatchObject({ code: 'PT409', message: expect.stringMatching(/already holds aliquot ORD\d+-S\d+-A1 in Storage/) });
    // TUBE-2 has no place in the catalog yet: F1 is recorded for it, then A1 is found taken by client B's seeded tube.
    const b = await fail(tube('P-76', 1, { p_freezer_id: F1, p_box: 'tube-2', p_position: 'a1' }));
    expect(b).toMatchObject({ code: 'PT409', message: expect.stringMatching(/holds a received tube \(Receive a tube\)/) });
    expect(b.message).not.toMatch(/SYN-00/);
    expect(await count(db, 'SELECT 1 FROM admin.patient')).toBe(patients);
    // The other way round: Storage and Receive shipment refuse a slot a received tube holds.
    const aliquot = id(105);
    await db.query("SELECT admin.remove_aliquot($1, 'Synthetic move for the test')", [aliquot]);
    expect(await fail(db.query("SELECT admin.place_aliquot($1, 'TUBE-2', 'A1')", [aliquot]))).toMatchObject({ code: 'PT409' });
  });

  test('an archived freezer is refused, and a box kept in another freezer (0041 boxes have no archived state)', async () => {
    const f2 = await newFreezer('Freezer F2');
    await as(db, U.admin);
    await db.query("SELECT admin.archive_freezer($1, 'Synthetic freezer retired')", [f2]);
    await as(db, U.operator);
    expect(await fail(tube('P-77', 1, { p_freezer_id: f2, p_box: 'MOTHER-3', p_position: 'A1' })))
      .toMatchObject({ code: '55000', message: 'Freezer Freezer F2 is archived; choose another one' });
    const f3 = await newFreezer('Freezer F3');
    expect(await fail(tube('P-77', 1, { p_freezer_id: f3, p_box: 'BOX-1', p_position: 'B1' })))
      .toMatchObject({ code: '22023', message: 'Box BOX-1 is in freezer Freezer F1; choose that freezer or another box' });
    expect(await fail(tube('P-77', 1, { p_freezer_id: F1, p_box: 'BOX-1' })))
      .toMatchObject({ code: '22023', message: 'Choose the freezer, the box and the position, or none of them' });
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.patient WHERE code = 'P-77'")).toBe(0);
  });

  test("the tube's page: set, change (old place archived 'moved'), clear with a reason; archived tubes and other roles refused", async () => {
    await as(db, U.operator);
    const r = await tube('P-78', 4);
    await setPlace(r.visit_id, F1, 'MOTHER-4', 'A1');
    expect(await place(r.visit_id)).toEqual({ box: 'MOTHER-4', position: 'A1', freezer_id: F1 });
    // The same place again writes nothing.
    await setPlace(r.visit_id, F1, 'mother-4', 'a1');
    await setPlace(r.visit_id, F1, 'MOTHER-4', 'A2');
    await as(db, null);
    expect((await db.query('SELECT position, archived_reason FROM admin.visit_box_position WHERE visit_id = $1 ORDER BY created_at, position', [r.visit_id])).rows)
      .toEqual([{ position: 'A1', archived_reason: 'moved' }, { position: 'A2', archived_reason: null }]);
    await as(db, U.operator);
    // The freed slot can take another tube.
    const other = await tube('P-79', 1, { p_freezer_id: F1, p_box: 'MOTHER-4', p_position: 'A1' });
    expect(await place(other.visit_id)).toMatchObject({ position: 'A1' });
    expect(await fail(db.query("SELECT admin.clear_visit_location($1, 'short')", [r.visit_id]))).toMatchObject({ code: '22023' });
    expect(await fail(db.query('SELECT admin.clear_visit_location($1, $2)', [r.visit_id, 'Synthetic note 1234567']))).toMatchObject({ code: '22023' });
    await db.query('SELECT admin.clear_visit_location($1, $2)', [r.visit_id, REASON]);
    expect(await place(r.visit_id)).toBeNull();
    expect(await fail(db.query('SELECT admin.clear_visit_location($1, $2)', [r.visit_id, REASON]))).toMatchObject({ code: '55000', message: 'This tube is not in a box' });
    expect(await fail(setPlace(r.visit_id, F1, 'MOTHER-4', null))).toMatchObject({ code: '22023' });
    for (const u of [U.member, U.aAdmin, U.bReq]) {
      await as(db, u);
      expect(await fail(setPlace(r.visit_id, F1, 'MOTHER-4', 'B1')), u).toMatchObject({ code: '42501' });
    }
    await as(db, null);
    await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [r.visit_id]);
    await as(db, U.operator);
    expect(await fail(setPlace(r.visit_id, F1, 'MOTHER-4', 'B1'))).toMatchObject({ code: '55000', message: 'This tube is archived: it cannot change' });
  });

  test('client members never read a place; lab staff do', async () => {
    for (const u of [U.aAdmin, U.aReq, U.aView, U.bReq, U.member]) {
      await as(db, u);
      expect(await count(db, 'SELECT 1 FROM admin.visit_box_position'), u).toBe(0);
    }
    await as(db, U.operator);
    expect(await count(db, 'SELECT 1 FROM admin.visit_box_position')).toBe(2);
  });
});

describe('risk 16: shipments to the partner centre', () => {
  const create = (params) => db.query(named('create_partner_shipment', params), Object.values(params)).then((r) => r.rows[0].r);
  const base = () => ({ p_partner: '  Synthetic Centre South ', p_sent_on: '2026-03-02', p_carrier: ' Synthetic Courier ',
    p_tracking_number: '1Z 999 AA1 01234 56784', p_packed_by: U.admin });
  const confirm = (s, on, by) => db.query('SELECT admin.confirm_partner_shipment_receipt($1, $2, $3)', [s, on, by]);
  const unconfirmed = async () => (await db.query(
    'SELECT partner FROM admin.partner_shipment WHERE receipt_confirmed_on IS NULL AND archived_at IS NULL ORDER BY sent_on, partner')).rows.map((r) => r.partner);

  test('a shipment is recorded with its contents (tubes and aliquots of any client), who packed it and who recorded it; audited', async () => {
    await as(db, U.operator);
    const t1 = await tube('P-80', 1);
    const t2 = await tube('P-81', 1);
    const s = await create({ ...base(), p_visit_ids: [t1.visit_id, t2.visit_id, t1.visit_id], p_aliquot_ids: [id(105)] });
    expect(await one(`SELECT partner, sent_on::text, carrier, tracking_number, packed_by, created_by, receipt_confirmed_on, receipt_confirmed_by
      FROM admin.partner_shipment WHERE id = $1`, [s])).toEqual({ partner: 'Synthetic Centre South', sent_on: '2026-03-02', carrier: 'Synthetic Courier',
      tracking_number: '1Z 999 AA1 01234 56784', packed_by: U.admin, created_by: U.operator, receipt_confirmed_on: null, receipt_confirmed_by: null });
    const items = (await db.query('SELECT client_id, visit_id, aliquot_id FROM admin.partner_shipment_item WHERE shipment_id = $1 ORDER BY aliquot_id NULLS FIRST, visit_id', [s])).rows;
    expect(items).toEqual([
      ...[t1.visit_id, t2.visit_id].sort().map((v) => ({ client_id: C.A, visit_id: v, aliquot_id: null })),
      { client_id: C.A, visit_id: null, aliquot_id: id(105) },
    ]);
    await as(db, null);
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'partner_shipment' AND entity_id = $1 AND actor = $2", [s, U.operator])).toBe(1);
    expect(await count(db, "SELECT 1 FROM admin.audit_event WHERE entity = 'partner_shipment_item' AND after->>'shipment_id' = $1", [s])).toBe(3);
  });

  test('the receipt is confirmed once (date and who confirmed); the list of shipments not confirmed yet', async () => {
    await as(db, U.operator);
    const t1 = await tube('P-82', 1);
    const s = await create({ ...base(), p_visit_ids: [t1.visit_id] });
    expect(await unconfirmed()).toEqual(['Synthetic Centre North', 'Synthetic Centre South']);
    expect(await fail(confirm(s, '2026-03-01', 'Reception desk'))).toMatchObject({ code: '22023', message: 'The date received is before the date sent (2026-03-02)' });
    expect(await fail(confirm(s, '2026-03-04', '  '))).toMatchObject({ code: '22023', message: 'Enter who confirmed the receipt' });
    expect(await fail(confirm(s, '2999-01-01', 'Reception desk'))).toMatchObject({ code: '22023' });
    await confirm(s, '2026-03-04', ' Reception desk, Synthetic Centre South ');
    expect(await one('SELECT receipt_confirmed_on::text AS on, receipt_confirmed_by AS by, receipt_recorded_by AS recorder FROM admin.partner_shipment WHERE id = $1', [s]))
      .toEqual({ on: '2026-03-04', by: 'Reception desk, Synthetic Centre South', recorder: U.operator });
    expect(await unconfirmed()).toEqual(['Synthetic Centre North']);
    expect(await fail(confirm(s, '2026-03-05', 'Someone else'))).toMatchObject({ code: '55000', message: 'The receipt of this shipment was already confirmed on 2026-03-04' });
  });

  test('client members (and a lab member) read nothing and write nothing', async () => {
    for (const u of [U.aAdmin, U.aReq, U.aView, U.bReq, U.both, U.member]) {
      await as(db, u);
      expect(await count(db, 'SELECT 1 FROM admin.partner_shipment'), u).toBe(0);
      expect(await count(db, 'SELECT 1 FROM admin.partner_shipment_item'), u).toBe(0);
      expect(await fail(create({ ...base(), p_aliquot_ids: [id(105)] })), u).toMatchObject({ code: '42501' });
      expect(await fail(confirm(id(960), '2026-01-03', 'Reception desk')), u).toMatchObject({ code: '42501' });
    }
    await as(db, U.operator);
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment')).toBe(1);
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment_item')).toBe(2);
  });

  test('record-number-shaped free text is refused (partner, carrier, who confirmed), without repeating it', async () => {
    await as(db, U.operator);
    for (const [field, label] of [['p_partner', 'The partner centre'], ['p_carrier', 'The carrier']]) {
      const e = await fail(create({ ...base(), [field]: 'Synthetic 1234567', p_aliquot_ids: [id(105)] }));
      expect(e, field).toMatchObject({ code: '22023', message: `${label} must not contain a medical record number` });
      // Digits of any script count, as 0051's check (Arabic-Indic digits).
      expect(await fail(create({ ...base(), [field]: 'Synthetic ١٢٣٤٥٦٧', p_aliquot_ids: [id(105)] })), field).toMatchObject({ code: '22023' });
    }
    const e = await fail(confirm(id(960), '2026-01-03', 'MRN 12-345-67'));
    expect(e).toMatchObject({ code: '22023', message: 'Who confirmed it must not contain a medical record number' });
    expect(e.message).not.toMatch(/12-345-67/);
    // The tracking number: letters, digits, spaces and hyphens only (it has seven digits or more by nature).
    expect(await fail(create({ ...base(), p_tracking_number: 'track#1; DROP', p_aliquot_ids: [id(105)] }))).toMatchObject({ code: '22023' });
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment')).toBe(1);
  });

  test('refused: a tube already in another shipment, an archived tube, nothing chosen, a packer who is not lab staff, a future date', async () => {
    await as(db, U.operator);
    expect(await fail(create({ ...base(), p_visit_ids: [id(117)] })))
      .toMatchObject({ code: '23505', message: 'Tube SYN-001 day 0 already left in the shipment sent on 2026-01-02' });
    // Client B's aliquot 205: its line in shipment 960 was withdrawn, so it may leave; once it left, it is refused.
    await create({ ...base(), p_aliquot_ids: [id(205)] });
    expect(await fail(create({ ...base(), p_aliquot_ids: [id(205)] }))).toMatchObject({ code: '23505' });
    // 0083 (ASTR9): a tube received on 2099-03-01 cannot have left on 2026-03-02.
    const late = await tube('P-85', 1, { p_received_on: '2099-03-01' });
    expect(await fail(create({ ...base(), p_visit_ids: [late.visit_id] })))
      .toMatchObject({ code: '22023', message: 'Tube P-85 day 1 was received on 2099-03-01: the date sent cannot be before it' });
    const t = await tube('P-83', 1);
    await as(db, null);
    await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [t.visit_id]);
    await as(db, U.operator);
    expect(await fail(create({ ...base(), p_visit_ids: [t.visit_id] }))).toMatchObject({ code: '55000' });
    expect(await fail(create({ ...base(), p_visit_ids: [id(9999)] }))).toMatchObject({ code: 'P0002' });
    expect(await fail(create(base()))).toMatchObject({ code: '22023', message: 'Choose the tubes or aliquots it contained' });
    expect(await fail(create({ ...base(), p_packed_by: U.aReq, p_aliquot_ids: [id(105)] }))).toMatchObject({ code: '22023', message: 'Choose who packed it from the lab staff' });
    expect(await fail(create({ ...base(), p_sent_on: '2999-01-01', p_aliquot_ids: [id(105)] }))).toMatchObject({ code: '22023', message: 'The date sent cannot be in the future' });
    await as(db, null);
    expect(await count(db, 'SELECT 1 FROM admin.partner_shipment')).toBe(2);
  });

  test('what the Atlas bridge exports does not change when a tube gets a place or leaves in a shipment', async () => {
    await as(db, U.operator);
    const t = await tube('P-84', 2, { p_requested_for: ['behaviour_atlas', 'partner_centre'], p_partner_recipient: 'Synthetic Centre South' });
    await as(db, null);
    const before = (await one('SELECT admin.atlas_expectations() AS r')).r;
    await as(db, U.operator);
    await setPlace(t.visit_id, F1, 'MOTHER-5', 'A1');
    // 0084 (ASTR13): also while the tube holds its place (before it leaves), not only after the shipment.
    await as(db, null);
    expect(await one('SELECT count(*)::int AS n FROM admin.visit_box_position WHERE visit_id = $1 AND archived_at IS NULL', [t.visit_id]))
      .toEqual({ n: 1 });
    const placed = (await one('SELECT admin.atlas_expectations() AS r')).r;
    expect(placed).toEqual(before);
    await as(db, U.operator);
    await create({ ...base(), p_visit_ids: [t.visit_id] });
    await as(db, null);
    const after = (await one('SELECT admin.atlas_expectations() AS r')).r;
    // 0083 (ASTR13): the tube is in the export (so the comparison is not of two empty exports), then the whole export,
    // revision included, is the same.
    expect(t.tube_token).toMatch(/\S/);
    expect(JSON.stringify(before)).toContain(t.tube_token);
    expect(after).toEqual(before);
  });
});
