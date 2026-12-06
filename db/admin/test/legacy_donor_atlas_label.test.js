// 0064: un donante guardado con una grafía antigua (D-7, Donor_008, donor 9) pide el Behaviour Atlas con UNA etiqueta
// derivada (admin.atlas_label): su forma estándar Donor-<n>. El código guardado y la persona no cambian nunca. Un código
// que ya es de puente (Donor-3, Yale-012, Dana-1, P-31) se envía tal cual, como hasta ahora. Dos pacientes vivos de un
// cliente nunca exportan la misma etiqueta. Solo datos sintéticos.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 120_000 });

let db;
beforeEach(async () => { db = await freshDb(); }, 120_000);
afterEach(async () => { await db?.close(); db = undefined; });

const date = '2099-03-01';
const tokenPattern = /^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/;
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const registry = async () => (await one('SELECT admin.atlas_expectations() AS r')).r;
const label = async (code) => (await one('SELECT admin.atlas_label($1) AS label', [code])).label;
// Un paciente guardado tal cual (como una fila heredada) y su tubo recibido, sin pedir aún el Atlas (dueño de la migración).
async function storedTube(client, code, day = null) {
  await as(db, null);
  const patient = await one('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2) RETURNING id', [client, code]);
  const visit = await one('INSERT INTO admin.visit(client_id, patient_id, day, received_on) VALUES ($1, $2, $3, $4) RETURNING id',
    [client, patient.id, day, date]);
  return { patient: patient.id, visit: visit.id };
}
const request = async (visit) => { await as(db, U.operator); return db.query('SELECT admin.set_visit_atlas_request($1, true)', [visit]); };
const visitRow = async (visit) => { await as(db, null); return one('SELECT tube_token, requested_for FROM admin.visit WHERE id = $1', [visit]); };
const codeOf = async (patient) => { await as(db, null); return (await one('SELECT code FROM admin.patient WHERE id = $1', [patient])).code; };

test('a donor stored with a legacy spelling gets a token and is exported with its standard spelling', async () => {
  const tubes = {};
  for (const code of ['D-7', 'Donor_008', 'donor 9']) {
    tubes[code] = await storedTube(C.A, code);
    await request(tubes[code].visit);
    expect((await visitRow(tubes[code].visit)).tube_token).toMatch(tokenPattern);
  }
  const rows = (await registry()).rows;
  for (const [code, expected] of [['D-7', 'Donor-7'], ['Donor_008', 'Donor-8'], ['donor 9', 'Donor-9']]) {
    const { tube_token: token } = await visitRow(tubes[code].visit);
    expect(rows).toContainEqual(expect.objectContaining({ token, label: expected, state: 'expected' }));
    expect(await codeOf(tubes[code].patient)).toBe(code);
    expect(await label(code)).toBe(expected);
  }
  // Recibir otra vez el tubo de D-7 por receive_tube (lo resuelve a la misma persona) no cambia su código.
  await as(db, U.operator);
  const again = (await one("SELECT admin.receive_tube($1, 'D-7', NULL, NULL, NULL, ARRAY['behaviour_atlas'], NULL, $2) AS t", [C.A, date])).t;
  expect(again).toMatchObject({ patient_id: tubes['D-7'].patient, visit_id: tubes['D-7'].visit });
  expect(await codeOf(tubes['D-7'].patient)).toBe('D-7');
});

test('receive_tube issues the first token of a legacy donor itself, with its standard label', async () => {
  const tube = await storedTube(C.A, 'Donor_010');
  await as(db, U.operator);
  const t = (await one("SELECT admin.receive_tube($1, 'Donor_010', NULL, NULL, NULL, ARRAY['behaviour_atlas'], NULL, $2) AS t", [C.A, date])).t;
  expect(t).toMatchObject({ patient_id: tube.patient, visit_id: tube.visit });
  const { tube_token: token } = await visitRow(tube.visit);
  expect(token).toMatch(tokenPattern);
  expect((await registry()).rows).toContainEqual(expect.objectContaining({ token, label: 'Donor-10', state: 'expected' }));
  expect(await codeOf(tube.patient)).toBe('Donor_010');
});

test('after a token is issued, no insert, rename, move or restore gives another live patient the same label', async () => {
  // Donor-7 con token, archivado; D-7 pide el Atlas (el archivado no cuenta) y recibe el suyo; restaurar Donor-7 choca.
  const standard = await storedTube(C.B, 'Donor-7');
  await request(standard.visit);
  await as(db, null);
  await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [standard.patient]);
  const legacy = await storedTube(C.B, 'D-7');
  await request(legacy.visit);
  expect((await visitRow(legacy.visit)).tube_token).toMatch(tokenPattern);
  await as(db, null);
  await expect(db.query('UPDATE admin.patient SET archived_at = NULL, archived_reason = NULL WHERE id = $1', [standard.patient]))
    .rejects.toThrow('Another patient of this client is sent to the Atlas as Donor-7');
  // Un paciente nuevo, uno renombrado o uno movido desde otro cliente con la misma etiqueta: rechazados.
  await expect(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Donor_7')", [C.B])).rejects.toThrow(/sent to the Atlas as Donor-7/);
  const plain = await one("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Yale-077') RETURNING id", [C.B]);
  await expect(db.query("UPDATE admin.patient SET code = 'donor 7' WHERE id = $1", [plain.id])).rejects.toThrow(/sent to the Atlas as Donor-7/);
  const moved = await one("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Donor_07') RETURNING id", [C.A]);
  await expect(db.query('UPDATE admin.patient SET client_id = $1 WHERE id = $2', [C.B, moved.id])).rejects.toThrow(/sent to the Atlas as Donor-7/);
  // Sin token en ninguno de los dos, nada cambia: otro cliente, o un par sin tokens, se guardan como antes.
  await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'Donor-11'), ($1, 'D-11')", [C.B]);
  expect(await codeOf(legacy.patient)).toBe('D-7');
});

test('a code that already is a bridge code is its own label, exactly as before', async () => {
  for (const [code, day, expected] of [['Donor-3', null, 'Donor-3'], ['Yale-012', 5, 'Yale-012-D5'], ['Dana-1', 0, 'Dana-1-D0'], ['P-31', 2, 'P-31-D2']]) {
    const tube = await storedTube(C.A, code, day);
    await request(tube.visit);
    const { tube_token: token } = await visitRow(tube.visit);
    expect(token).toMatch(tokenPattern);
    expect((await registry()).rows).toContainEqual(expect.objectContaining({ token, label: expected }));
    expect(await label(code)).toBe(code);
    expect(await codeOf(tube.patient)).toBe(code);
  }
});

test('a code with no standard bridge spelling gets no token', async () => {
  // Una fila heredada con forma de número de historia (anterior a la restricción de 0050).
  await as(db, null);
  await db.exec('ALTER TABLE admin.patient DROP CONSTRAINT patient_code_not_mrn');
  for (const code of ['Donor:case-7', 'D7x', '42', 'D-1234567', 'SYN-1234567']) {
    expect(await label(code)).toBeNull();
    const tube = await storedTube(C.A, code);
    await expect(request(tube.visit)).rejects.toThrow(/bridge code/i);
    expect(await visitRow(tube.visit)).toEqual({ tube_token: null, requested_for: [] });
  }
  expect(await label('Donor-1234567')).toBeNull(); // la forma estándar tampoco es un código de puente (más de 6 cifras)
  expect(await label(null)).toBeNull();
  await as(db, null);
  expect((await registry()).rows.map((row) => row.label)).toEqual([]);
});

test('two live patients of one client never export the same label', async () => {
  const legacy = await storedTube(C.B, 'D-7');
  const standard = await storedTube(C.B, 'Donor-7');
  await expect(request(legacy.visit)).rejects.toThrow('Another patient of this client is sent to the Atlas as Donor-7');
  expect(await visitRow(legacy.visit)).toEqual({ tube_token: null, requested_for: [] });
  await request(standard.visit);
  const { tube_token: token } = await visitRow(standard.visit);
  expect(token).toMatch(tokenPattern);
  expect((await registry()).rows).toEqual([expect.objectContaining({ token, label: 'Donor-7' })]);

  // Dos grafías antiguas del mismo donante también chocan entre sí; otro cliente no cuenta, ni un paciente archivado.
  const other = await storedTube(C.B, 'Donor_9');
  await storedTube(C.B, 'd 9');
  await expect(request(other.visit)).rejects.toThrow('Another patient of this client is sent to the Atlas as Donor-9');
  const elsewhere = await storedTube(C.A, 'D-7');
  await request(elsewhere.visit);
  expect((await visitRow(elsewhere.visit)).tube_token).toMatch(tokenPattern);
  await as(db, null);
  await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE client_id = $1 AND code = 'd 9'", [C.B]);
  await request(other.visit);
  expect((await visitRow(other.visit)).tube_token).toMatch(tokenPattern);
});

test('a moved marked sample requests the Atlas for a legacy donor, and is left alone on a collision', async () => {
  const legacy = await storedTube(C.A, 'D-7');
  await as(db, null);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [legacy.visit, id(103)]);
  expect((await visitRow(legacy.visit)).tube_token).toMatch(tokenPattern);

  const clash = await storedTube(C.B, 'D-7');
  await storedTube(C.B, 'Donor-7');
  await as(db, null);
  await db.query('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [clash.visit, id(203)]);
  expect(await visitRow(clash.visit)).toEqual({ tube_token: null, requested_for: [] });
});

test('a tokened legacy donor may take its standard spelling but never a code with no label', async () => {
  const legacy = await storedTube(C.A, 'D-7');
  await request(legacy.visit);
  await as(db, null);
  for (const code of ['Donor:case-7', 'D7x', '7']) {
    await expect(db.query('UPDATE admin.patient SET code = $1 WHERE id = $2', [code, legacy.patient])).rejects.toThrow(/bridge code/i);
  }
  await db.query("UPDATE admin.patient SET code = 'Donor-7' WHERE id = $1", [legacy.patient]);
  expect(await codeOf(legacy.patient)).toBe('Donor-7');
  const { tube_token: token } = await visitRow(legacy.visit);
  expect((await registry()).rows).toEqual([expect.objectContaining({ token, label: 'Donor-7' })]);
});

test('atlas_label and its collision check are internal, with a pinned search path', async () => {
  await as(db, null);
  const rows = (await db.query(`SELECT p.proname, p.provolatile, p.proconfig, p.prosecdef,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
    FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.proname IN ('atlas_label', 'atlas_label_collision')
    ORDER BY p.proname`)).rows;
  expect(rows.map((row) => row.proname)).toEqual(['atlas_label', 'atlas_label_collision']);
  for (const row of rows) {
    expect(row).toMatchObject({ prosecdef: false, authenticated: false, anon: false, service_role: false });
    expect(row.proconfig).toEqual(['search_path=pg_catalog, admin, pg_temp']);
  }
  expect(rows[0].provolatile).toBe('i');
});
