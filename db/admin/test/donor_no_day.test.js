// A3-18, revisión u21 (prueba del donante): el tubo de un donante se guarda sin día (day null) y, si pide el Atlas,
// recibe su token y su línea en el registro que lee el Atlas (admin.atlas_expectations), con la etiqueta sin día. Los
// donantes siguen llegando al Atlas por el token de su visita. Solo datos sintéticos.
import { afterEach, expect, test, vi } from 'vitest';
import { as, C, freshDb, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const atlas = 'behaviour_atlas';
const date = '2099-03-01';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

test('a no-day donor tube that asks for the Atlas gets its token and its registry line', async () => {
  db = await freshDb();
  await as(db, U.operator);
  const { tube } = await one(`SELECT admin.receive_tube(p_client_id => $1, p_code => $2, p_day => NULL, p_requested_for => $3, p_received_on => $4) AS tube`,
    [C.A, 'Donor-30', [atlas], date]);
  expect(tube.tube_token).toMatch(/^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/);
  await as(db, null);
  const visit = await one('SELECT day, tube_token, atlas_requested_at IS NOT NULL AS requested FROM admin.visit WHERE id = $1', [tube.visit_id]);
  expect(visit).toEqual({ day: null, tube_token: tube.tube_token, requested: true });
  const registry = (await one('SELECT admin.atlas_expectations() AS r')).r;
  expect(registry.rows).toContainEqual({ token: tube.tube_token, issue: expect.any(String), label: 'Donor-30', received_on: date, state: 'expected', reason: null, admin_exclusion: null, conditions: [] });
});
