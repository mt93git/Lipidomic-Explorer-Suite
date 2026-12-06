// 0062_pulled_version_files.sql (revisión u21b, hallazgo 1): un archivo unido a una versión del dataset (dataset_id
// puesto) solo lo ve el cliente mientras esa versión está publicada y sin archivar. La regla vive en
// admin.client_sees_deliverable, así que la fila (deliverable_read) la sigue aunque la app no llegue a retirar el archivo.
// Desde 0063 ningún cliente lee el objeto de Storage directamente (object: false siempre para el cliente): sus bytes los
// sirve la ruta de descarga solo para una fila que RLS le deja leer. Un archivo del
// pedido (sin versión) sigue como hoy; el personal del lab lo lee todo. withdraw_dataset y supersede_dataset se llaman
// directamente en SQL, sin la app. También: el escritor clínico nunca pone día a la visita de un donante. Solo datos
// sintéticos.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, markPrivacy, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
const path = (digest, name) => `${C.A}/ORD001/deliverables/${digest}/${name}`;

// Un archivo del cliente A en su pedido k01, visible, escrito como dueño de la migración, con su objeto en admin-files.
// dataset: la versión a la que va unido (null: archivo del pedido); confirmed: la confirmación del lab (0059).
async function addFile({ dataset = null, digest, name, confirmed = true }) {
  await as(db, null);
  const type = name.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf';
  const row = (await db.query(`INSERT INTO admin.deliverable(client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256,
      storage_path, visible_to_client, added_by, confirmed_by, confirmed_at)
    VALUES ($1, $2, $3, 'Synthetic file', 'table', $4, $5, 10, $6, $7, true, $8, $9, $10) RETURNING id`,
  [C.A, id(101), dataset, name, type, digest, path(digest, name), U.operator, confirmed ? U.operator : null, confirmed ? new Date() : null])).rows[0].id;
  await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}'::jsonb) ON CONFLICT DO NOTHING", [path(digest, name)]);
  return { id: row, object: path(digest, name) };
}

// Lo que un usuario lee: las filas de deliverable y los objetos de admin-files bajo deliverables/.
async function reads(user) {
  await as(db, user);
  try {
    return {
      rows: (await db.query('SELECT id FROM admin.deliverable')).rows.map((r) => r.id),
      objects: (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' AND name LIKE '%/deliverables/%'")).rows.map((r) => r.name),
    };
  } finally { await as(db, null); }
}
const sees = async (user, file) => {
  const r = await reads(user);
  return { row: r.rows.includes(file.id), object: r.objects.includes(file.object) };
};

// Versión 2 del pedido k01, publicada con dos firmas y construida con seudónimos, como la deja release_dataset.
async function releasedVersion2() {
  await as(db, null);
  const ds = id(6201);
  await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)",
    [ds, C.A, id(101), id(405), sha('c'), sha('d'), sha('e')]);
  await markPrivacy(db, { dataset: ds, pseudonymised: true });
  await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared'), ($5, $2, $3, $6, 'approved')",
    [id(6202), C.A, ds, U.owner, id(6203), U.admin]);
  await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  return ds;
}

describe('0062: files of a pulled dataset version are never visible to the client', () => {
  test('withdraw_dataset (directly in SQL): the version\'s workbook leaves the client, row and object; the order file stays; staff read all', async () => {
    db = await freshDb();
    const workbook = await addFile({ dataset: id(109), digest: sha('a'), name: 'analysis-v1.xlsx' });
    const orderFile = await addFile({ digest: sha('f'), name: 'quote.pdf' });
    expect(await sees(U.aView, workbook)).toEqual({ row: true, object: false });
    expect(await sees(U.aView, orderFile)).toEqual({ row: true, object: false });

    await as(db, U.owner); // un firmante de publicación (política sembrada: Owner o Admin)
    await db.query("SELECT admin.withdraw_dataset($1, 'Synthetic withdrawal reason')", [id(109)]);
    await as(db, null);
    // El archivo sigue visible y confirmado, sin retirar: la base de datos sola lo esconde.
    expect((await db.query('SELECT visible_to_client, archived_at, confirmed_at IS NOT NULL AS confirmed FROM admin.deliverable WHERE id = $1', [workbook.id])).rows)
      .toEqual([{ visible_to_client: true, archived_at: null, confirmed: true }]);
    for (const u of [U.aView, U.aAdmin, U.aReq]) {
      expect(await sees(u, workbook), u).toEqual({ row: false, object: false });
      expect(await sees(u, orderFile), u).toEqual({ row: true, object: false });
    }
    // El informe sembrado en la misma versión (k13) tampoco.
    expect((await reads(U.aView)).rows).not.toContain(id(113));
    for (const u of [U.owner, U.operator]) {
      expect(await sees(u, workbook), u).toEqual({ row: true, object: true });
      expect(await sees(u, orderFile), u).toEqual({ row: true, object: true });
    }
  });

  test('supersede_dataset (directly in SQL): v1\'s files leave the client, v2\'s confirmed files are read; a late v1 copy confirmed afterwards stays hidden', async () => {
    db = await freshDb();
    const v1 = await addFile({ dataset: id(109), digest: sha('a'), name: 'analysis-v1.xlsx' });
    const orderFile = await addFile({ digest: sha('f'), name: 'quote.pdf' });
    const ds2 = await releasedVersion2();
    const v2 = await addFile({ dataset: ds2, digest: sha('2'), name: 'analysis-v2.xlsx' });
    expect(await sees(U.aView, v1)).toEqual({ row: true, object: false });
    expect(await sees(U.aView, v2)).toEqual({ row: true, object: false });

    await as(db, U.admin);
    await db.query('SELECT admin.supersede_dataset($1, $2)', [id(109), ds2]);
    await as(db, null);
    expect(await sees(U.aView, v1)).toEqual({ row: false, object: false });
    expect(await sees(U.aView, v2)).toEqual({ row: true, object: false });
    expect(await sees(U.aView, orderFile)).toEqual({ row: true, object: false });

    // Una copia de v1 que llega tarde (escrita después de la sustitución) y que el personal confirma y muestra: nada.
    const late = await addFile({ dataset: id(109), digest: sha('b'), name: 'analysis-v1-late.xlsx', confirmed: false });
    await as(db, U.operator);
    await db.query('SELECT admin.confirm_deliverable($1)', [late.id]);
    await as(db, null);
    expect(await sees(U.aView, late)).toEqual({ row: false, object: false });
    expect(await sees(U.operator, late)).toEqual({ row: true, object: true });
    expect(await sees(U.operator, v1)).toEqual({ row: true, object: true });
  });

  test('a built version not released yet: its files stay away from the client, even confirmed and visible', async () => {
    db = await freshDb();
    await as(db, null);
    const ds = id(6211);
    await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)",
      [ds, C.A, id(101), id(405), sha('c'), sha('d'), sha('e')]);
    await markPrivacy(db, { dataset: ds, pseudonymised: true });
    const file = await addFile({ dataset: ds, digest: sha('3'), name: 'draft.xlsx' });
    expect(await sees(U.aView, file)).toEqual({ row: false, object: false });
    expect(await sees(U.operator, file)).toEqual({ row: true, object: true });
  });

  test('0062 is replay-safe: applied twice, the rule and the grants stay', async () => {
    db = await freshDb();
    const workbook = await addFile({ dataset: id(109), digest: sha('a'), name: 'analysis-v1.xlsx' });
    await applyMigrations(db, '0062');
    expect(await sees(U.aView, workbook)).toEqual({ row: true, object: false });
    const grants = (await db.query("SELECT has_function_privilege('authenticated', 'admin.client_sees_deliverable(admin.deliverable)', 'EXECUTE') AS auth, has_function_privilege('anon', 'admin.client_sees_deliverable(admin.deliverable)', 'EXECUTE') AS anon")).rows[0];
    expect(grants).toEqual({ auth: true, anon: false });
    await as(db, U.owner);
    await db.query("SELECT admin.withdraw_dataset($1, 'Synthetic withdrawal reason')", [id(109)]);
    expect(await sees(U.aView, workbook)).toEqual({ row: false, object: false });
  });
});

describe('0062: the clinical writer never sets a day on a donor visit', () => {
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  test('a dated donor row passed straight to apply_clinical leaves the donor tube without a day; a patient tube still gets its day', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const receive = async (code) => (await one('SELECT admin.receive_tube(p_client_id => $1, p_code => $2, p_day => NULL, p_received_on => $3) AS tube', [C.A, code, '2099-03-01'])).tube;
    const donor = await receive('Donor-62');
    const patient = await receive('P-162');
    const rows = [
      { patient: 'Donor-62', visit_days: [{ visit_id: donor.visit_id, day: 3 }] },
      { patient: 'P-162', visit_days: [{ visit_id: patient.visit_id, day: 3 }] },
    ];
    const result = (await one('SELECT admin.apply_clinical($1, $2) AS result', [C.A, JSON.stringify(rows)])).result;
    expect(result).toMatchObject({ visits_dated: 1 });
    await as(db, null);
    expect((await one('SELECT day FROM admin.visit WHERE id = $1', [donor.visit_id])).day).toBeNull();
    expect((await one('SELECT day FROM admin.visit WHERE id = $1', [patient.visit_id])).day).toBe(3);
  });

  test('a patient code that only starts with donor text (Donor:case-7) still gets its day', async () => {
    db = await freshDb();
    await as(db, null);
    await db.query('INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)', [id(6250), C.A, 'Donor:case-7']);
    await db.query('INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ($1, $2, $3, NULL)', [id(6251), C.A, id(6250)]);
    await as(db, U.operator);
    const rows = [{ patient: 'Donor:case-7', visit_days: [{ visit_id: id(6251), day: 4 }] }];
    const result = (await one('SELECT admin.apply_clinical($1, $2) AS result', [C.A, JSON.stringify(rows)])).result;
    expect(result).toMatchObject({ visits_dated: 1 });
    await as(db, null);
    expect((await one('SELECT day FROM admin.visit WHERE id = $1', [id(6251)])).day).toBe(4);
  });

  test('a donor stored in an older spelling (D-7, Donor_008, d 9) is recognised as the app does (patientKind)', async () => {
    db = await freshDb();
    await as(db, null);
    const donors = [];
    for (const [n, code] of [[1, 'D-7'], [2, 'Donor_008'], [3, 'd 9']]) {
      await db.query('INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)', [id(6230 + n), C.A, code]);
      await db.query('INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ($1, $2, $3, NULL)', [id(6240 + n), C.A, id(6230 + n)]);
      donors.push({ patient: code, visit_days: [{ visit_id: id(6240 + n), day: 5 }] });
    }
    await as(db, U.operator);
    const result = (await one('SELECT admin.apply_clinical($1, $2) AS result', [C.A, JSON.stringify(donors)])).result;
    expect(result).toMatchObject({ visits_dated: 0 });
    await as(db, null);
    expect((await db.query('SELECT day FROM admin.visit WHERE id = ANY($1::uuid[])', [[id(6241), id(6242), id(6243)]])).rows).toEqual([{ day: null }, { day: null }, { day: null }]);
  });
});
