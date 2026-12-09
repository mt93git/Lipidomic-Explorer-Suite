// W2 round 2, ASTR45 (required before W2 ships): a clinical workbook row is never applied to the WRONG patient, through
// the manual import (the page's preview, its rows sent back through applyRowsFrom, admin.apply_clinical) and through
// the hourly sync (admin.clinical_sync_snapshot, the same preview, admin.sync_clinical_workbook). The workbook is read
// by the Admin app's own pure reader (frontends/admin/src/lib/clinical-sheet.ts), as data/clinical-import.ts and
// data/clinical-sync.ts read it; only the database is real (PGlite). Synthetic codes and values only.
// Covered: similar codes (P-09 / P-9, a legacy P31 beside P-31, Yale-099 / Yale99 beside Yale-9), the same code in two
// clients, a row that names another client's patient, and old or repeated rows (a preview applied after its patient was
// archived and the code given to another person, a workbook naming one patient twice, an old workbook synced again).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyRowsFrom, parseClinicalSheet, planClinicalImport } from '../../../frontends/admin/src/lib/clinical-sheet.ts';
import { as, C, freshDb, U } from './helpers.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
let db;
const P = {};
beforeEach(async () => {
  db = await freshDb();
  await as(db, null);
  const add = async (client, code) => (await db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2) RETURNING id', [client, code])).rows[0].id;
  // Client A: a legacy pair 0061 keeps live (P31 beside P-31), P-9, a legacy study code without its hyphen (Yale99) and
  // a neighbour that differs by one digit (Yale-9). Client B: its own P-31.
  P.a31 = await add(C.A, 'P31');
  P.aP31 = await add(C.A, 'P-31');
  P.a9 = await add(C.A, 'P-9');
  P.yale99 = await add(C.A, 'Yale99');
  P.yale9 = await add(C.A, 'Yale-9');
  P.bP31 = await add(C.B, 'P-31');
});
afterEach(async () => { await db?.close(); db = undefined; });

const FIELDS = ['disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level', 'died_in_hospital', 'days_to_discharge'];
const named = async (fn, args) => {
  const keys = Object.keys(args);
  return (await db.query(`SELECT admin.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`, keys.map((k) => args[k]))).rows[0].r;
};
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
const diagnosis = async (pid) => { await as(db, null); return (await db.query('SELECT diagnosis FROM admin.patient WHERE id = $1', [pid])).rows[0].diagnosis; };
const diagnoses = async () => Object.fromEntries(await Promise.all(Object.entries(P).map(async ([k, pid]) => [k, await diagnosis(pid)])));
// StoredPatient as data/clinical-import.ts snapshotOf builds it (no visits needed here).
const stored = (rows, held = new Map()) => rows.map((row) => ({
  id: row.id, code: row.code, complete: row.status === 'complete', ...Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null])),
  held: row.held ?? held.get(row.id) ?? [], visits: [],
}));
const tsv = (rows) => ['Patient ID\tDiagnosis', ...rows.map(([code, value]) => `${code}\t${value}`)].join('\n');

// The manual import: the page's preview (liveSnapshot reads through the signed-in user's client), then Apply sends the
// preview's rows back; the server reads them again with applyRowsFrom and calls admin.apply_clinical.
async function importPreview(client, workbook) {
  await as(db, U.operator);
  const rows = (await db.query(`SELECT id, code, status, ${FIELDS.join(', ')} FROM admin.patient WHERE client_id = $1 AND archived_at IS NULL ORDER BY id`, [client])).rows;
  const held = new Map();
  if ((await db.query("SELECT to_regprocedure('admin.clinical_holds(uuid)') IS NOT NULL AS present")).rows[0].present) {
    for (const h of await named('clinical_holds', { p_client_id: client })) held.set(h.patient_id, [...(held.get(h.patient_id) ?? []), h.field]);
  }
  return planClinicalImport(parseClinicalSheet(workbook), stored(rows, held));
}
async function importApply(client, preview) {
  const rows = applyRowsFrom(JSON.parse(JSON.stringify(preview.rows)));
  if (!rows) return { refused: 'The preview is not valid any more. Preview the workbook again.' };
  await as(db, U.operator);
  return named('apply_clinical', { p_client_id: client, p_rows: JSON.stringify(rows), p_sha256: null });
}
const importWorkbook = async (client, workbook) => importApply(client, await importPreview(client, workbook));

// The hourly sync: the service role's snapshot, the same preview, admin.sync_clinical_workbook with the preview's rows.
let shaSeq = 0;
async function syncWorkbook(client, workbook) {
  await asService();
  const snapshot = await named('clinical_sync_snapshot', { p_client_id: client });
  const preview = planClinicalImport(parseClinicalSheet(workbook), stored(snapshot.patients));
  await asService();
  const sha = (++shaSeq).toString(16).padStart(64, '0');
  return named('sync_clinical_workbook', { p_client_id: client, p_rows: JSON.stringify(preview.rows), p_sha256: sha, p_force: true });
}

const PATHS = [['the manual import', importWorkbook], ['the hourly sync', syncWorkbook]];

describe.each(PATHS)('a workbook row reaches only its own patient, through %s', (_, send) => {
  test('similar codes: P31 is the legacy P31 (never P-31), P-031 is P-31, Patient-31 names both and fills neither', async () => {
    await send(C.A, tsv([['P31', 'Alpha']]));
    expect(await diagnoses()).toMatchObject({ a31: 'Alpha', aP31: null, bP31: null });
    await send(C.A, tsv([['P-031', 'Beta']]));
    expect(await diagnoses()).toMatchObject({ a31: 'Alpha', aP31: 'Beta', bP31: null });
    await as(db, null);
    await db.query('UPDATE admin.patient SET diagnosis = NULL WHERE id = ANY($1)', [[P.a31, P.aP31]]);
    await send(C.A, tsv([['Patient-31', 'Gamma']]));
    expect(await diagnoses()).toMatchObject({ a31: null, aP31: null, bP31: null });
  });

  test('leading zeros: P-09 is P-9; Yale-099 and Yale 99 are the legacy Yale99, never Yale-9', async () => {
    await send(C.A, tsv([['P-09', 'Delta']]));
    expect(await diagnoses()).toMatchObject({ a9: 'Delta', yale9: null, yale99: null });
    await send(C.A, tsv([['Yale-099', 'Epsilon']]));
    expect(await diagnoses()).toMatchObject({ yale99: 'Epsilon', yale9: null, a9: 'Delta' });
  });

  test('the same code in two clients: client A\'s workbook fills only client A\'s P-31', async () => {
    await send(C.A, tsv([['P-31', 'Zeta']]));
    expect(await diagnoses()).toMatchObject({ aP31: 'Zeta', bP31: null, a31: null });
    await send(C.B, tsv([['P-31', 'Eta']])).catch(() => null); // client B has no workbook source: the sync refuses it
    expect(await diagnosis(P.aP31)).toBe('Zeta');
  });

  test('a repeated row: one patient written twice with two values is a conflict and fills nothing', async () => {
    const result = await send(C.A, tsv([['P-9', 'Theta'], ['P-09', 'Iota']]));
    expect(await diagnoses()).toMatchObject({ a9: null, yale9: null });
    expect(result.patients_updated ?? 0).toBe(0);
  });
});

describe('old rows', () => {
  // An archived patient keeps its code (patient_client_code): the new person is recorded as P-09.
  test('an import preview applied after its patient was archived and another person recorded as P-09 fills nobody', async () => {
    const preview = await importPreview(C.A, tsv([['P-9', 'Kappa']]));
    await as(db, null);
    await db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'synthetic: entered twice' WHERE id = $1", [P.a9]);
    const other = (await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P-09') RETURNING id", [C.A])).rows[0].id;
    const result = await importApply(C.A, preview);
    expect(await diagnosis(other)).toBeNull();
    expect(await diagnosis(P.a9)).toBeNull();
    expect(result.unknown ?? (result.refused ? 1 : 0)).toBe(1);
  });

  test('a row that names client B\'s patient is refused in client A, whatever its code says', async () => {
    const preview = await importPreview(C.A, tsv([['P-31', 'Lambda']]));
    const forged = { ...preview, rows: preview.rows.map((row) => ({ ...row, patient_id: P.bP31 })) };
    await importApply(C.A, forged);
    expect(await diagnoses()).toMatchObject({ aP31: null, bP31: null });
  });

  test('an old workbook synced again after a lab Owner cleared its value does not fill it back', async () => {
    await syncWorkbook(C.A, tsv([['P-9', 'Mu']]));
    expect(await diagnosis(P.a9)).toBe('Mu');
    await as(db, U.owner);
    await named('correct_patient_clinical', { p_patient: P.a9, p_field: 'diagnosis', p_value: '', p_reason: 'Entered for the wrong person' });
    await syncWorkbook(C.A, tsv([['P-9', 'Mu']]));
    await importWorkbook(C.A, tsv([['P-9', 'Mu']]));
    expect(await diagnosis(P.a9)).toBeNull();
  });
});
