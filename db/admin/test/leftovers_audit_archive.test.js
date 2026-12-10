// 0089 and 0090 (its review): leftovers of the campaign "sample sync risks". Synthetic data only.
// 1. No address in the audit trail: invitations (0015's trigger) and activation emails (0029's function); rows written
//    before 0089 are not touched (audit_event stays append-only). The invitation side of create, accept and revoke is
//    also checked in people.test.js ('0015: the audit log holds no token digest').
// 2. admin.archive_partner_shipment: a shipment recorded by mistake. Seed (helpers.js): shipment 960 to Synthetic
//    Centre North, not confirmed, holds client A's tube 117 (line 961; the tube's place TUBE-1 A1 archived 'shipped').
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const REASON = 'Synthetic shipment recorded twice';
const fail = (p) => p.then(() => ({ code: 'ok' }), (e) => ({ code: e.code, message: e.message }));
const archive = (shipment, reason = REASON) => db.query('SELECT admin.archive_partner_shipment($1, $2)', [shipment, reason]);
const owner = async (sql, params) => {
  await as(db, null);
  try { return (await db.query(sql, params)).rows; } finally { await as(db, U.operator); }
};
const shipmentRow = async (shipment) => (await owner('SELECT archived_at, archived_reason, receipt_confirmed_on FROM admin.partner_shipment WHERE id = $1', [shipment]))[0];
const liveLines = async (shipment) => (await owner('SELECT count(*)::int AS n FROM admin.partner_shipment_item WHERE shipment_id = $1 AND archived_at IS NULL', [shipment]))[0].n;
const place = (visit) => db.query("SELECT admin.set_visit_location($1, $2, 'TUBE-9', 'B2')", [visit, id(950)]);
const newShipment = (visits) => db.query(`SELECT admin.create_partner_shipment(p_partner => 'Synthetic Centre North', p_sent_on => DATE '2026-03-02',
  p_carrier => 'Synthetic Courier', p_tracking_number => NULL, p_packed_by => $1, p_visit_ids => $2) AS id`, [U.admin, visits]).then(r => r.rows[0].id);

describe('0089: no address in the audit trail', () => {
  test('rows written before 0089 keep what they had; rows written after it name no address', async () => {
    db = await freshDb({ before: '0089' });
    await seedAll(db); // the seeded invitation's audit row is written by 0015's trigger, with its email
    await as(db, null);
    const before = (await db.query("SELECT id, after FROM admin.audit_event WHERE entity = 'invitation' ORDER BY id")).rows;
    expect(before.length).toBe(1);
    expect(before[0].after).toMatchObject({ email: 'invitee@example.test' });
    await applyMigrations(db, '0089');
    await as(db, null);
    expect((await db.query('SELECT id, after FROM admin.audit_event WHERE id = $1', [before[0].id])).rows).toEqual(before);

    await as(db, U.owner);
    await db.query("SELECT admin.create_invitation('later.invitee@example.test', 'operator', NULL, NULL)");
    await db.query('SELECT admin.revoke_invitation($1)', [id(600)]);
    await db.query('SELECT admin.record_activation_email($1)', [U.aReq]);
    await as(db, null);
    const after = (await db.query("SELECT entity, action, before, after FROM admin.audit_event WHERE id > $1 AND entity IN ('invitation', 'activation_email') ORDER BY id", [before[0].id])).rows;
    expect(after.map(row => [row.entity, row.action])).toEqual([['invitation', 'INSERT'], ['invitation', 'UPDATE'], ['activation_email', 'INSERT']]);
    for (const row of after) expect(JSON.stringify([row.before, row.after])).not.toMatch(/@example\.test/);
    expect(after[1].after).toMatchObject({ id: id(600), client_id: C.A, client_role: 'viewer' });
    expect(after[1].after.revoked_at).not.toBeNull();
    expect(after[2].after).toEqual({ user_id: U.aReq, name: null });
  });

  test('the two functions keep their attributes: SECURITY DEFINER, path pinned with pg_temp', async () => {
    db = await freshDb({ seed: false });
    const rows = (await db.query(`SELECT p.proname, p.prosecdef, p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'admin' AND p.proname IN ('record_invitation_audit', 'record_activation_email', 'archive_partner_shipment') ORDER BY p.proname`)).rows;
    expect(rows.map(row => row.proname)).toEqual(['archive_partner_shipment', 'record_activation_email', 'record_invitation_audit']);
    for (const row of rows) {
      expect(row.prosecdef, row.proname).toBe(true);
      expect(row.proconfig.join(','), row.proname).toMatch(/^search_path=pg_catalog, ?admin, pg_temp$/);
    }
    // Effective privileges (a PUBLIC grant would show here too, through anon and service_role).
    const may = (await db.query(`SELECT r AS role, has_function_privilege(r, 'admin.archive_partner_shipment(uuid, text)', 'EXECUTE') AS ok
      FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`)).rows;
    expect(may).toEqual([{ role: 'anon', ok: false }, { role: 'authenticated', ok: true }, { role: 'service_role', ok: false }]);
  });

  test('0090: a member named from the invited email (0023) is written with no name, as a person without one', async () => {
    db = await freshDb();
    await as(db, null);
    await db.query("UPDATE admin.client_member SET display_name = 'aview@example.test' WHERE user_id = $1", [U.aView]);
    await db.query("UPDATE admin.lab_staff SET display_name = 'op.name@example.test' WHERE user_id = $1", [U.operator]);
    await as(db, U.owner);
    await db.query('SELECT admin.record_activation_email($1)', [U.aView]);
    await db.query('SELECT admin.record_activation_email($1)', [U.operator]);
    await as(db, null);
    expect((await db.query("SELECT after FROM admin.audit_event WHERE entity = 'activation_email' ORDER BY id")).rows.map(row => row.after))
      .toEqual([{ user_id: U.aView, name: null }, { user_id: U.operator, name: null }]);
  });
});

describe('0089: archive a shipment recorded by mistake', () => {
  beforeEach(async () => { db = await freshDb(); await as(db, U.operator); });

  test('a lab writer archives it with a reason: its lines are released, the tube may leave again and be placed again', async () => {
    // While the shipment is live, the tube can neither leave again nor be placed (0084, ASTR1 and ASTR5).
    expect(await fail(newShipment([id(117)]))).toMatchObject({ code: '23505' });
    expect(await fail(place(id(117)))).toMatchObject({ code: '55000' });

    await archive(id(960), `  ${REASON}  `);
    expect(await shipmentRow(id(960))).toMatchObject({ archived_reason: REASON, receipt_confirmed_on: null });
    expect((await shipmentRow(id(960))).archived_at).not.toBeNull();
    expect(await liveLines(id(960))).toBe(0);
    expect((await owner('SELECT archived_reason FROM admin.partner_shipment_item WHERE id = $1', [id(961)]))[0].archived_reason).toBe('shipment archived');
    // The audit trail records who archived it and why (record_audit on partner_shipment).
    const audit = await owner("SELECT actor, after->>'archived_reason' AS reason FROM admin.audit_event WHERE entity = 'partner_shipment' AND entity_id = $1 AND action = 'UPDATE'", [id(960)]);
    expect(audit).toEqual([{ actor: U.operator, reason: REASON }]);
    // Its place is not restored: the tube waits for a box, and may be placed again.
    expect(await owner('SELECT count(*)::int AS n FROM admin.visit_box_position WHERE visit_id = $1 AND archived_at IS NULL', [id(117)])).toEqual([{ n: 0 }]);
    await place(id(117));
    expect(await owner('SELECT box, position FROM admin.visit_box_position WHERE visit_id = $1 AND archived_at IS NULL', [id(117)])).toEqual([{ box: 'TUBE-9', position: 'B2' }]);
  });

  test('the tube released may leave in a new shipment', async () => {
    await archive(id(960));
    const again = await newShipment([id(117)]);
    expect(await liveLines(again)).toBe(1);
  });

  test('refusals change nothing: a reader, an empty or private reason, an unknown, archived or confirmed shipment', async () => {
    for (const who of [U.member, U.aAdmin, U.aReq]) {
      await as(db, who);
      expect(await fail(archive(id(960))), who).toMatchObject({ code: '42501' });
    }
    await as(db, U.operator);
    for (const reason of ['', '   ', null]) expect(await fail(archive(id(960), reason)), String(reason)).toMatchObject({ code: '22023' });
    for (const reason of ['Sent to someone@example.test by mistake', 'MRN 0042 tube', 'Patient 12', 'Record 1234567', 'x'.repeat(201)]) {
      expect(await fail(archive(id(960), reason)), reason).toMatchObject({ code: '22023' });
    }
    expect(await fail(archive(id(999)))).toMatchObject({ code: 'P0002', message: 'Shipment not found' });
    expect(await shipmentRow(id(960))).toMatchObject({ archived_at: null, archived_reason: null });
    expect(await liveLines(id(960))).toBe(1);

    await archive(id(960));
    expect(await fail(archive(id(960)))).toMatchObject({ code: '55000', message: 'This shipment is already archived' });

    await owner("UPDATE admin.partner_shipment SET archived_at = NULL, archived_reason = NULL WHERE id = $1", [id(960)]);
    await owner("UPDATE admin.partner_shipment_item SET archived_at = NULL, archived_reason = NULL WHERE id = $1", [id(961)]);
    await db.query("SELECT admin.confirm_partner_shipment_receipt($1, DATE '2026-01-05', 'Synthetic desk')", [id(960)]);
    expect(await fail(archive(id(960)))).toMatchObject({ code: '55000' });
    expect((await fail(archive(id(960)))).message).toBe('The partner confirmed the receipt of this shipment: it cannot be archived');
    expect(await shipmentRow(id(960))).toMatchObject({ archived_at: null });
    expect(await liveLines(id(960))).toBe(1);
  });

  test('an archived shipment can no longer be confirmed (0082), so one shipment is never both', async () => {
    await archive(id(960));
    expect(await fail(db.query("SELECT admin.confirm_partner_shipment_receipt($1, DATE '2026-01-05', 'Synthetic desk')", [id(960)])))
      .toMatchObject({ code: '55000', message: 'This shipment is archived' });
  });
});
