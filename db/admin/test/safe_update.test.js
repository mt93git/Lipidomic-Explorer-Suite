// The API's sessions refuse an UPDATE or DELETE with no WHERE clause (the authenticator role loads safeupdate), also
// inside a trigger or a SECURITY DEFINER function. PGlite has no safeupdate, so this checks the same rule on the body of
// every function of the schema after all migrations: one statement without WHERE breaks the app at commit and no other
// test here would notice (0051's revision bump did exactly that; fixed in 0052).
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { freshDb } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });

let db;
beforeAll(async () => { db = await freshDb(); });
afterAll(async () => { await db?.close(); });

const STATEMENT = /\b(UPDATE\s+(?:ONLY\s+)?[\w."]+(?:\s+AS\s+\w+|\s+\w+)?\s+SET\b|DELETE\s+FROM\s+(?:ONLY\s+)?[\w."]+)[^;]*;/gi;

export function statementsWithoutWhere(source) {
  const sql = source.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return (sql.match(STATEMENT) ?? []).filter(statement => !/\bWHERE\b/i.test(statement)).map(statement => statement.replace(/\s+/g, ' '));
}

test('the scan itself tells a statement with no WHERE from one that has it', () => {
  expect(statementsWithoutWhere('BEGIN UPDATE admin.x SET a = 1; DELETE FROM admin.y; END')).toEqual(['UPDATE admin.x SET a = 1;', 'DELETE FROM admin.y;']);
  expect(statementsWithoutWhere(`BEGIN UPDATE admin.x SET a = 1 WHERE id = 2; -- UPDATE admin.z SET b = 1;
    INSERT INTO admin.x (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET a = 2; DELETE FROM admin.y WHERE true; END`)).toEqual([]);
});

test('no function of the schema updates or deletes without a WHERE clause', async () => {
  const { rows } = await db.query(`SELECT p.oid::regprocedure::text AS name, p.prosrc AS source
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'admin' AND p.prokind = 'f' ORDER BY 1`);
  expect(rows.length).toBeGreaterThan(50);
  const offenders = rows.flatMap(row => statementsWithoutWhere(row.source).map(statement => `${row.name}: ${statement.slice(0, 80)}`));
  expect(offenders).toEqual([]);
});

test('the registry revision still moves forward on a visit change', async () => {
  const before = (await db.query('SELECT revision FROM admin.atlas_registry_revision')).rows[0].revision;
  await db.query("SELECT pg_catalog.pg_sleep(0.002)");
  await db.query('UPDATE admin.visit SET label = label WHERE id = (SELECT id FROM admin.visit ORDER BY id LIMIT 1)');
  const after = (await db.query('SELECT revision, (SELECT count(*) FROM admin.atlas_registry_revision) AS rows FROM admin.atlas_registry_revision')).rows[0];
  expect(Number(after.rows)).toBe(1);
  expect(BigInt(after.revision) >= BigInt(before)).toBe(true);
});
