// 0044_sample_destination.sql: a derived sample marked as going to the Behaviour Atlas, through
// admin.set_sample_destination only (lab writers). Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const mark = (sample, on) => db.query("SELECT admin.set_sample_destination($1, 'behaviour_atlas', $2)", [sample, on]);
const rows = async (sample) => (await db.query(
  "SELECT destination, marked_by, unmarked_at IS NOT NULL AS unmarked FROM admin.sample_destination WHERE sample_id = $1", [sample])).rows;

// The seed links client A's first sample (k03) to SYN-001's baseline visit (k17) and marks it; link the second (k04) too
// (Atlas code SYN-001-D0).
async function linkSeededSample() {
  await as(db, null);
  // A reception date (the Atlas needs one), on or before the seed's shipment of this tube (2026-01-02): 0084 (ASTR9)
  // refuses a tube received after it left.
  await db.query("UPDATE admin.visit SET received_on = '2026-01-01' WHERE id = $1", [id(117)]);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [id(117), id(104)]);
}

describe('0044: sample destination', () => {
  test('a lab writer marks a sample for the Atlas, unmarks it and marks it again (one row, audited)', async () => {
    db = await freshDb();
    await linkSeededSample();
    await as(db, U.operator);
    await mark(id(104), true);
    await mark(id(104), true); // marking twice changes nothing
    expect(await rows(id(104))).toEqual([{ destination: 'behaviour_atlas', marked_by: U.operator, unmarked: false }]);
    await mark(id(104), false);
    expect(await rows(id(104))).toEqual([{ destination: 'behaviour_atlas', marked_by: U.operator, unmarked: true }]);
    await as(db, U.admin);
    await mark(id(104), true);
    expect(await rows(id(104))).toEqual([{ destination: 'behaviour_atlas', marked_by: U.admin, unmarked: false }]);
    await as(db, null);
    expect((await db.query("SELECT count(*)::int AS n FROM admin.audit_event WHERE entity = 'sample_destination' AND client_id = $1", [C.A])).rows[0].n).toBeGreaterThanOrEqual(4);
    // The client's viewer reads the mark; client B's requester does not.
    await as(db, U.aView);
    expect(await rows(id(104))).toHaveLength(1);
    await as(db, U.bReq);
    expect(await rows(id(104))).toEqual([]);
  });

  test('refusals: client roles and a lab member, direct writes, a sample without a valid Atlas code', async () => {
    db = await freshDb();
    await as(db, U.operator);
    await expect(mark(id(104), true)).rejects.toThrow(/not linked to a visit/); // no visit: no patient and day
    await linkSeededSample();
    for (const user of [U.aAdmin, U.aReq, U.aView, U.member, U.bReq]) {
      await as(db, user);
      await expect(mark(id(104), true), String(user)).rejects.toThrow(/only lab staff/);
      await expect(db.query("INSERT INTO admin.sample_destination(client_id, sample_id, destination) VALUES ($1, $2, 'behaviour_atlas')", [C.A, id(104)]), String(user)).rejects.toThrow(/permission denied/);
    }
    await as(db, U.operator);
    await expect(db.query("SELECT admin.set_sample_destination($1, 'elsewhere', true)", [id(104)])).rejects.toThrow(/destination/);
    await as(db, null);
    await db.query("UPDATE admin.visit SET day = -3 WHERE id = $1", [id(117)]);
    await as(db, U.operator);
    await expect(mark(id(104), true)).rejects.toThrow(/Atlas code SYN-001-D-3/);
    // A row cannot point at another client's sample, even written directly.
    await as(db, null);
    await expect(db.query("INSERT INTO admin.sample_destination(client_id, sample_id, destination) VALUES ($1, $2, 'behaviour_atlas')", [C.B, id(104)])).rejects.toThrow(/foreign key/);
  });
});

test('0049: automatic marking is audited and skips invalid draws and staff unmarks', async () => {
  db = await freshDb();
  const autoMark = (...samples) => db.query('SELECT admin.auto_mark_atlas_samples($1::uuid[])', [samples]);
  await as(db, U.aAdmin);
  await expect(autoMark(id(104))).rejects.toThrow(/only lab staff/);
  await as(db, U.operator);
  await autoMark(id(104)); // unlinked
  expect(await rows(id(104))).toEqual([]);
  await linkSeededSample();
  await db.query('UPDATE admin.visit SET day = NULL WHERE id = $1', [id(117)]);
  await as(db, U.operator);
  await autoMark(id(104)); // pending day has no Atlas code
  expect(await rows(id(104))).toEqual([]);
  await as(db, null);
  await db.query('UPDATE admin.visit SET day = 0 WHERE id = $1', [id(117)]);
  await as(db, U.operator);
  await autoMark(id(104));
  expect(await rows(id(104))).toEqual([{ destination: 'behaviour_atlas', marked_by: U.operator, unmarked: false }]);
  await mark(id(104), false);
  await as(db, U.admin);
  await autoMark(id(104), id(103));
  expect(await rows(id(104))).toEqual([{ destination: 'behaviour_atlas', marked_by: U.operator, unmarked: true }]);
  await as(db, null);
  const audit = await db.query("SELECT count(*)::int AS n FROM admin.audit_event WHERE entity = 'sample_destination' AND entity_id = $1", [
    (await db.query("SELECT id FROM admin.sample_destination WHERE sample_id = $1", [id(104)])).rows[0].id,
  ]);
  expect(audit.rows).toEqual([{ n: 2 }]);
});
