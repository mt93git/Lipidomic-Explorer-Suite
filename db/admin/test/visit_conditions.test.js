// 0065: a tube's conditions (Receive a tube, step 4), in their own lab-only table (admin.visit_condition), written only
// by admin.set_visit_conditions for the roles that receive tubes. The first conditions of a visit stay (a second
// reception of the same draw keeps them). Synthetic data only.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const VISIT_A = id(117); // client A's seeded visit
const VISIT_B = id(217); // client B's seeded visit
const set = (visit, conditions) => db.query('SELECT admin.set_visit_conditions($1, $2) AS saved', [visit, conditions]).then(r => r.rows[0].saved);
const stored = async (visit) => {
  await as(db, null);
  return (await db.query('SELECT conditions, set_by, set_at IS NOT NULL AS dated FROM admin.visit_condition WHERE visit_id = $1', [visit])).rows[0];
};

test('a lab writer saves the conditions with who and when, and the answer says what was stored', async () => {
  await as(db, U.operator);
  expect(await set(VISIT_A, ['Vehicle', 'TL0259'])).toEqual({ conditions: ['Vehicle', 'TL0259'] });
  expect(await stored(VISIT_A)).toEqual({ conditions: ['Vehicle', 'TL0259'], set_by: U.operator, dated: true });
});

test('the first conditions stay: a second reception of the draw keeps them, and the answer says so', async () => {
  await as(db, U.operator);
  await set(VISIT_A, ['Vehicle']);
  await as(db, U.admin);
  expect(await set(VISIT_A, ['LPS+IFN'])).toEqual({ conditions: ['Vehicle'] });
  expect(await stored(VISIT_A)).toMatchObject({ conditions: ['Vehicle'], set_by: U.operator });
});

test('refuses none, more than six, a long one, a hyphen or another sign, and a record-number-like run', async () => {
  await as(db, U.operator);
  const refused = [[[], 'Type at least one condition'], [['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'Six conditions at most'],
    [['A'.repeat(31)], 'A condition is 30 characters at most'], [['Vehicle-TL'], 'A condition is letters, digits and + only'],
    [['Vehicle', ''], 'A condition is letters, digits and + only'], [['Vehicle', '12345678'], 'The conditions must not contain a medical record number']];
  for (const [conditions, message] of refused) {
    await expect(set(VISIT_A, conditions), JSON.stringify(conditions)).rejects.toMatchObject({ code: '22023', message });
  }
  await expect(set(VISIT_A, null)).rejects.toMatchObject({ code: '22023' });
  expect(await stored(VISIT_A)).toBeUndefined();
});

test('only lab writers set them, and nobody writes the table directly', async () => {
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView]) {
    await as(db, user);
    await expect(set(VISIT_A, ['Vehicle'])).rejects.toMatchObject({ code: '42501' });
  }
  for (const user of [U.owner, U.operator, U.aAdmin]) {
    await as(db, user);
    await expect(db.query("INSERT INTO admin.visit_condition(visit_id, conditions, set_at) VALUES ($1, '{Vehicle}', now())", [VISIT_A])).rejects.toMatchObject({ code: '42501' });
  }
  expect(await stored(VISIT_A)).toBeUndefined();
});

test('an unknown or archived visit is refused', async () => {
  await as(db, U.operator);
  await expect(set(id(999), ['Vehicle'])).rejects.toMatchObject({ code: 'P0002' });
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [VISIT_B]);
  await as(db, U.operator);
  await expect(set(VISIT_B, ['Vehicle'])).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: its conditions cannot change' });
});

test('the conditions are lab-only, the table refuses a bad row and is never deleted', async () => {
  await as(db, U.operator);
  await set(VISIT_A, ['Vehicle']);
  for (const user of [U.owner, U.admin, U.operator]) {
    await as(db, user);
    expect((await db.query('SELECT conditions FROM admin.visit_condition WHERE visit_id = $1', [VISIT_A])).rows, user).toEqual([{ conditions: ['Vehicle'] }]);
  }
  for (const user of [U.aAdmin, U.aReq, U.aView, U.member]) {
    await as(db, user);
    expect((await db.query('SELECT * FROM admin.visit_condition')).rows, user).toEqual([]);
  }
  await as(db, null);
  await expect(db.query("INSERT INTO admin.visit_condition(visit_id, conditions, set_at) VALUES ($1, '{Vehicle-TL}', now())", [VISIT_B])).rejects.toThrow(/visit_condition_text/);
  await expect(db.query('DELETE FROM admin.visit_condition WHERE visit_id = $1', [VISIT_A])).rejects.toThrow();
});
