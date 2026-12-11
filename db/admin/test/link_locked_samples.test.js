// 0093: the order's link (admin.assign_order_visits) reads and writes only the samples it locked first. Run alone, it
// answers and links exactly as 0070's did. The case it fixes needs two sessions (a sample restored while the link
// resolves its patients, and a shipment waiting for it): tube_location_partner_shipments_two_sessions.sh. Synthetic
// data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const ORDER = id(9301);
const SHIPPED = id(9303);
const REFUSED = 'An aliquot of this sample left for the partner centre before this tube was received: correct the tube\'s reception date or the shipment first';

// An order of study 115 (client A): P-931 day 1 (a new patient), two samples of P-932 day 2 (its tube was received on
// 2026-03-03; one of them has an aliquot sent on 2026-03-02), an archived sample of P-933 and one of P-934 whose time
// point names no day. Returns the shipment.
async function setupOrder() {
  await as(db, null);
  await db.query("INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, 'P-932')", [id(9310), C.A]);
  await db.query("INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ($1, $2, $3, 2, DATE '2026-03-03')", [id(9311), C.A, id(9310)]);
  await db.query('INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ($1, $2, $3, \'Synthetic order\')', [ORDER, C.A, id(115)]);
  for (const [n, patient, point] of [[9302, 'P-931', 'D1'], [9303, 'P-932', 'D2'], [9304, 'P-932', 'D2'], [9305, 'P-933', 'D1'], [9306, 'P-934', 'Pre-op']]) {
    await db.query('INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term) VALUES ($1, $2, $3, $4, $5, $6)',
      [id(n), C.A, ORDER, `Synthetic sample ${n}`, patient, point]);
  }
  await db.query("UPDATE admin.sample SET archived_at = now(), archived_reason = 'Synthetic duplicate' WHERE id = $1", [id(9305)]);
  await db.query('INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ($1, $2, $3)', [id(9307), C.A, SHIPPED]);
  await as(db, U.operator);
  return (await db.query(`SELECT admin.create_partner_shipment(p_partner => 'Synthetic Centre South', p_sent_on => DATE '2026-03-02',
    p_carrier => 'Synthetic Courier', p_tracking_number => NULL, p_packed_by => $1, p_aliquot_ids => $2) AS id`, [U.admin, [id(9307)]])).rows[0].id;
}

// The link as the operator, then every sample of the order as the lab sees it (its tube by patient and day, and its open
// refusal), read as the migration owner.
async function link() {
  await as(db, U.operator);
  const { result } = (await db.query('SELECT admin.assign_order_visits($1) AS result', [ORDER])).rows[0];
  await as(db, null);
  const rows = (await db.query(`SELECT x.sample_code, x.archived_at IS NOT NULL AS archived, p.code AS patient, v.day,
      (SELECT r.reason FROM admin.sample_link_refusal r WHERE r.sample_id = x.id AND r.cleared_at IS NULL) AS refusal
    FROM admin.sample x LEFT JOIN admin.visit v ON v.id = x.visit_id LEFT JOIN admin.patient p ON p.id = v.patient_id
    WHERE x.order_id = $1 ORDER BY x.sample_number`, [ORDER])).rows;
  await as(db, U.operator);
  return { result, rows };
}

describe('0093: the order\'s link works on the samples it locked', () => {
  test('alone, it answers and links as 0070\'s did (the same data, before and after 0093)', async () => {
    db = await freshDb({ before: '0093' });
    await seedAll(db);
    await setupOrder();
    await as(db, U.operator);
    await db.exec('BEGIN');
    const before = await link();
    await db.exec('ROLLBACK');
    await as(db, null);
    await applyMigrations(db, '0093');
    const after = await link();
    expect(after).toEqual(before);
    // The case covers each part of the answer: a patient created, a sample linked to an existing tube, the shipped
    // sample refused and kept for the lab, the archived sample left alone.
    expect(after.result).toMatchObject({ patients_created: 1, refused: [{ reason: REFUSED }] });
    const bySample = Object.fromEntries(after.rows.map((r) => [r.sample_code, r]));
    expect(after.rows.map(({ sample_code, ...r }) => r)).toEqual([
      { archived: false, patient: 'P-931', day: 1, refusal: null },
      { archived: false, patient: null, day: null, refusal: REFUSED },
      { archived: false, patient: 'P-932', day: 2, refusal: null },
      { archived: true, patient: null, day: null, refusal: null },
      expect.objectContaining({ archived: false, patient: null, day: null }),
    ]);
    expect(Object.keys(bySample)).toHaveLength(5);
  });

  test('a refusal stays open until a later link takes the sample, then it is cleared', async () => {
    db = await freshDb();
    const shipment = await setupOrder();
    await link();
    await db.query("SELECT admin.archive_partner_shipment($1, 'Synthetic shipment recorded by mistake')", [shipment]);
    const again = await link();
    expect(again.result.refused).toBeUndefined();
    expect(again.rows[1]).toMatchObject({ patient: 'P-932', day: 2, refusal: null });
    await as(db, null);
    const rows = (await db.query('SELECT reason, cleared_at IS NOT NULL AS cleared FROM admin.sample_link_refusal WHERE sample_id = $1', [SHIPPED])).rows;
    expect(rows).toEqual([{ reason: REFUSED, cleared: true }]);
  });

  test('the Atlas\' code digest and revision do not move; the grants are kept', async () => {
    db = await freshDb({ before: '0093' });
    await seedAll(db);
    const atlas = async () => (await db.query(`SELECT admin.atlas_export_definition() AS digest, r.revision, r.export_definition
      FROM admin.atlas_registry_revision r WHERE r.singleton`)).rows[0];
    const was = await atlas();
    await applyMigrations(db, '0093');
    expect(await atlas()).toEqual(was);
    const may = (await db.query(`SELECT r AS role, has_function_privilege(r, 'admin.assign_order_visits(uuid)', 'EXECUTE') AS ok
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`)).rows;
    expect(may).toEqual([{ role: 'anon', ok: false }, { role: 'authenticated', ok: true }, { role: 'service_role', ok: false }]);
  });
});
