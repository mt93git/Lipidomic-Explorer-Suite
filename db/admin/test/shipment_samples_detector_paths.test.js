// 0092: the review of 0091, round 2. The address detector no longer counts a file path with an at sign and a dotted
// number ("LC@run/QC.2.csv"); a note for the Atlas that 0091 hid for that reason is shown again and moves the revision
// once. The detector's cases are in shipment_dates_email_detector.test.js (shared file); the shipment's locks in
// tube_location_partner_shipments_two_sessions.sh. Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const owner = async (sql, params) => {
  await as(db, null);
  try { return (await db.query(sql, params)).rows; } finally { await as(db, U.operator); }
};
const revision = async () => (await owner('SELECT revision, export_definition FROM admin.atlas_registry_revision WHERE singleton'))[0];
const noteOf = async (token) => (await owner('SELECT admin.atlas_expectations() AS r'))[0].r.rows.find(row => row.token === token).admin_exclusion.note;
const NOTE = 'Synthetic: rerun from LC@run/QC.2.csv';

describe('0092 and the Atlas', () => {
  test('a note 0091 hid as an address and 0092 shows moves the revision once (not again when applied again)', async () => {
    db = await freshDb({ before: '0092' });
    await seedAll(db);
    await as(db, U.operator);
    const tube = (await one(`SELECT admin.receive_tube(p_client_id => $1, p_code => 'P-98', p_day => 2, p_requested_for => $2,
      p_received_on => DATE '2026-03-01') AS tube`, [C.A, ['behaviour_atlas']])).tube;
    // 0091's rule refuses this note at the exclusion; a mark of the lab's own (written as the owner) carries it.
    await owner(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note, note_for_atlas)
      VALUES ($1, $2, 1, true, 'other', $3, true)`, [C.A, tube.visit_id, NOTE]);
    expect(await noteOf(tube.tube_token)).toBeNull();
    const before = await revision();
    await as(db, null);
    await applyMigrations(db, '0092');
    const after = await revision();
    expect(BigInt(after.revision)).toBeGreaterThan(BigInt(before.revision));
    expect(after.export_definition).not.toBe(before.export_definition);
    expect(await noteOf(tube.tube_token)).toBe(NOTE);
    await as(db, null);
    await applyMigrations(db, '0092');
    expect(await revision()).toEqual(after);
  });

  test('without such a note the revision does not move; the digest follows the code', async () => {
    db = await freshDb({ before: '0092' });
    await seedAll(db);
    const before = await revision();
    await as(db, null);
    await applyMigrations(db, '0092');
    const after = await revision();
    expect(after.revision).toBe(before.revision);
    expect(after.export_definition).not.toBe(before.export_definition);
  });

  test('a shipment\'s reason with such a path is accepted again; an address is still refused', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const fail = (p) => p.then(() => ({ code: 'ok' }), (e) => ({ code: e.code, message: e.message }));
    expect(await fail(db.query("SELECT admin.archive_partner_shipment($1, 'Synthetic staff@lab.2.example')", ['00000000-0000-4000-8000-000000000960'])))
      .toMatchObject({ code: '22023', message: 'The reason must not contain an email address' });
    await db.query("SELECT admin.archive_partner_shipment($1, $2)", ['00000000-0000-4000-8000-000000000960', 'Recorded twice, see LC@run/QC.2.csv']);
    expect(await owner("SELECT archived_reason FROM admin.partner_shipment WHERE id = '00000000-0000-4000-8000-000000000960'"))
      .toEqual([{ archived_reason: 'Recorded twice, see LC@run/QC.2.csv' }]);
  });
});
