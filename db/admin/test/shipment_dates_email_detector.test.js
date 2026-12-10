// 0091: a sample never moves to a tube received after one of its aliquots left for the partner centre; the address
// detector finds domains with more labels. Synthetic data only.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const fail = (p) => p.then(() => ({ code: 'ok' }), (e) => ({ code: e.code, message: e.message }));
const owner = async (sql, params) => {
  await as(db, null);
  try { return (await db.query(sql, params)).rows; } finally { await as(db, U.operator); }
};
const REFUSED = 'An aliquot of this sample left for the partner centre before this tube was received: correct the tube\'s reception date or the shipment first';

// Patient P (id n) with tube K (id n+1, day 1, received keptOn) and tube D (id n+2, no day, received 2026-03-01); a
// sample of order 101 drawn at D (id n+3) and its aliquot, sent to the partner centre on 2026-03-02.
async function setup(n, keptOn) {
  await as(db, null);
  await db.query("INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)", [id(n), C.A, `P-9${n}`]);
  await db.query('INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ($1, $2, $3, 1, $4)', [id(n + 1), C.A, id(n), keptOn]);
  await db.query("INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ($1, $2, $3, DATE '2026-03-01')", [id(n + 2), C.A, id(n)]);
  await db.query("INSERT INTO admin.sample(id, client_id, order_id, full_name, visit_id) VALUES ($1, $2, $3, $5, $4)", [id(n + 3), C.A, id(101), id(n + 2), `Synthetic drawn sample ${n}`]);
  const [a] = (await db.query('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id', [C.A, id(n + 3)])).rows;
  await as(db, U.operator);
  const shipment = (await one(`SELECT admin.create_partner_shipment(p_partner => 'Synthetic Centre South', p_sent_on => DATE '2026-03-02',
    p_carrier => 'Synthetic Courier', p_tracking_number => NULL, p_packed_by => $1, p_aliquot_ids => $2) AS id`, [U.admin, [a.id]])).id;
  return { kept: id(n + 1), dropped: id(n + 2), sample: id(n + 3), aliquot: a.id, shipment };
}
const merge = (kept, dropped) => db.query('SELECT admin.merge_visits($1, $2, $3)', [kept, dropped, 'Synthetic duplicate of the same draw']);
const sampleTube = async (sample) => (await owner('SELECT visit_id FROM admin.sample WHERE id = $1', [sample]))[0].visit_id;

describe('0091: a sample follows the dates of its shipped aliquots', () => {
  test('merging a tube into one received after its aliquot left is refused; nothing moves', async () => {
    db = await freshDb();
    const t = await setup(1500, '2026-03-03');
    expect(await fail(merge(t.kept, t.dropped))).toMatchObject({ code: '22023', message: REFUSED });
    expect(await sampleTube(t.sample)).toBe(t.dropped);
    expect(await owner('SELECT archived_at FROM admin.visit WHERE id = $1', [t.dropped])).toEqual([{ archived_at: null }]);
  });

  test('received the day it left, or after the shipment is archived: the merge goes through', async () => {
    db = await freshDb();
    const same = await setup(1520, '2026-03-02');
    await merge(same.kept, same.dropped);
    expect(await sampleTube(same.sample)).toBe(same.kept);

    const later = await setup(1540, '2026-03-03');
    await db.query("SELECT admin.archive_partner_shipment($1, 'Synthetic shipment recorded by mistake')", [later.shipment]);
    await merge(later.kept, later.dropped);
    expect(await sampleTube(later.sample)).toBe(later.kept);
  });

  test('any writer of the sample\'s tube is checked (the order\'s link moves samples the same way); a tube without a date is not', async () => {
    db = await freshDb();
    const t = await setup(1560, '2026-03-03');
    expect(await fail(owner('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [t.kept, t.sample]))).toMatchObject({ code: '22023', message: REFUSED });
    await owner("INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ($1, $2, $3, 2)", [id(1569), C.A, id(1560)]);
    await owner('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [id(1569), t.sample]);
    expect(await sampleTube(t.sample)).toBe(id(1569));
    // That tube's reception date is then checked by 0084's rule (ASTR9) against the aliquot that left.
    expect(await fail(owner("UPDATE admin.visit SET received_on = DATE '2026-03-03' WHERE id = $1", [id(1569)]))).toMatchObject({ code: '22023' });
  });

  test('the order\'s link (admin.assign_order_visits): the shipped sample is refused and stays; its sibling is linked', async () => {
    db = await freshDb();
    await as(db, null);
    const patient = (await one("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P-171') RETURNING id", [C.A])).id;
    const target = (await one("INSERT INTO admin.visit(client_id, patient_id, day, received_on) VALUES ($1, $2, 8, DATE '2026-03-03') RETURNING id", [C.A, patient])).id;
    const shipped = (await one("INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term) VALUES ($1, $2, 'Synthetic shipped sample', 'P-171', 'D8') RETURNING id", [C.A, id(101)])).id;
    const sibling = (await one("INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term) VALUES ($1, $2, 'Synthetic sibling sample', 'P-171', 'D8') RETURNING id", [C.A, id(101)])).id;
    const aliquot = (await one('INSERT INTO admin.aliquot(client_id, sample_id) VALUES ($1, $2) RETURNING id', [C.A, shipped])).id;
    await db.query('UPDATE admin."order" SET study_id = $1 WHERE id = $2', [id(115), id(101)]);
    await as(db, U.operator);
    await db.query(`SELECT admin.create_partner_shipment(p_partner => 'Synthetic Centre South', p_sent_on => DATE '2026-03-02',
      p_carrier => 'Synthetic Courier', p_tracking_number => NULL, p_packed_by => $1, p_aliquot_ids => $2)`, [U.admin, [aliquot]]);
    const { result } = await one('SELECT admin.assign_order_visits($1) AS result', [id(101)]);
    const code = (await owner('SELECT sample_code FROM admin.sample WHERE id = $1', [shipped]))[0].sample_code;
    expect(result.refused).toEqual([{ sample_code: code, reason: REFUSED }]);
    // Kept for the lab until a later link succeeds (0067, ASTR9).
    expect(await owner('SELECT reason, refused_by FROM admin.sample_link_refusal WHERE sample_id = $1 AND cleared_at IS NULL', [shipped]))
      .toEqual([{ reason: REFUSED, refused_by: U.operator }]);
    expect(await sampleTube(shipped)).toBeNull();
    expect(await sampleTube(sibling)).toBe(target);
  });

  test('an aliquot stays with its sample: a lab writer cannot move it through the table (it skipped both date checks)', async () => {
    db = await freshDb();
    await as(db, U.operator);
    expect(await fail(db.query('UPDATE admin.aliquot SET sample_id = $1 WHERE id = $2', [id(104), id(105)])))
      .toMatchObject({ code: '55000', message: 'An aliquot stays with the sample it was taken from' });
    expect(await owner('SELECT sample_id FROM admin.aliquot WHERE id = $1', [id(105)])).toEqual([{ sample_id: id(103) }]);
  });

  test('the trigger function is not callable through the API', async () => {
    db = await freshDb({ seed: false });
    const may = (await db.query(`SELECT r AS role, has_function_privilege(r, 'admin.refuse_sample_after_shipment()', 'EXECUTE') AS ok
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`)).rows;
    expect(may.every(row => row.ok === false)).toBe(true);
  });
});

// The same cases as the browser's copy (frontends/admin/tests/email-detector.test.ts), measured on pg_c_utf8.
const CASES = JSON.parse(readFileSync(new URL('./email-detector-cases.json', import.meta.url), 'utf8')).cases;

describe('0091: the address detector', () => {
  test('finds domains with more labels before the one starting with a letter; plain text, numbers and file paths are not addresses', async () => {
    db = await freshDb({ seed: false });
    for (const { text, address } of CASES) expect((await one('SELECT admin.looks_like_email_address($1) AS r', [text])).r, text).toBe(address);
    expect((await one('SELECT admin.looks_like_email_address(NULL) AS r')).r).toBe(false);
  });

  test('every rule that uses it refuses more: a shipment\'s free text', async () => {
    db = await freshDb();
    await as(db, U.operator);
    expect(await fail(db.query("SELECT admin.archive_partner_shipment($1, 'Sent to staff@lab.2.example by mistake')", [id(960)])))
      .toMatchObject({ code: '22023', message: 'The reason must not contain an email address' });
  });
});

describe('0091 and the Atlas', () => {
  const revision = async () => (await owner('SELECT revision, export_definition FROM admin.atlas_registry_revision WHERE singleton'))[0];
  const logRows = async () => (await owner('SELECT count(*)::int AS n FROM admin.atlas_registry_revision_log'))[0].n;
  const receive = async (code) => (await one(`SELECT admin.receive_tube(p_client_id => $1, p_code => $2, p_day => 2, p_requested_for => $3,
    p_received_on => DATE '2026-03-01') AS tube`, [C.A, code, ['behaviour_atlas']])).tube;

  test('a note shown to the Atlas that the wider rule hides moves the revision once (not again when applied again)', async () => {
    db = await freshDb({ before: '0091' });
    await seedAll(db);
    await as(db, U.operator);
    const tube = await receive('P-95');
    await one("SELECT admin.set_visit_atlas_exclusion($1, true, 'other', 'Synthetic: ask staff@lab.2.example', true) AS saved", [tube.visit_id]);
    const before = await revision(); const logBefore = await logRows();
    await as(db, null);
    await applyMigrations(db, '0091', '0092');
    const after = await revision();
    expect(BigInt(after.revision)).toBeGreaterThan(BigInt(before.revision));
    expect(after.export_definition).not.toBe(before.export_definition);
    // As 0076's bump, not written to the log (only the bump trigger writes it: 0077, starts_once).
    expect(await logRows()).toBe(logBefore);
    const row = (await owner('SELECT admin.atlas_expectations() AS r'))[0].r.rows.find(r => r.token === tube.tube_token);
    expect(row.admin_exclusion).toMatchObject({ reason: 'other', note: null });
    await as(db, null);
    await applyMigrations(db, '0091', '0092');
    expect(await revision()).toEqual(after);
    expect(await logRows()).toBe(logBefore);
  });

  test('without such a note the revision does not move (a note already hidden stays hidden); the digest still follows the code', async () => {
    db = await freshDb({ before: '0091' });
    await seedAll(db);
    // Already hidden before 0091: an address the old rule found, and a note not written for the Atlas.
    await as(db, U.operator);
    const hidden = await receive('P-96');
    await one("SELECT admin.set_visit_atlas_exclusion($1, true, 'other', 'Synthetic note for the lab only, staff@lab.2.example', false) AS saved", [hidden.visit_id]);
    const other = await receive('P-97');
    await as(db, null);
    await db.query("INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note, note_for_atlas) VALUES ($1, $2, 1, true, 'other', 'Synthetic: owner@example.test', true)", [C.A, other.visit_id]);
    const before = await revision(); const logBefore = await logRows();
    await as(db, null);
    await applyMigrations(db, '0091', '0092');
    const after = await revision();
    expect(after.revision).toBe(before.revision);
    expect(after.export_definition).not.toBe(before.export_definition);
    expect(await logRows()).toBe(logBefore);
  });
});
