// 0057_nexo_dataset_client.sql: admin.nexo_dataset (0009, 0048) also answers the dataset's client, so the Nexo API can
// refuse a collaboration project of one client's workspace a dataset of another (frontends/nexo-api/datasets.R).
// Same rows, same grants otherwise. Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
async function asNexo() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE nexo_reader');
}
const nexoDataset = async (ds) => { await asNexo(); const rows = (await db.query('SELECT * FROM admin.nexo_dataset($1)', [ds])).rows; await as(db, null); return rows; };

// One order of `client` with a released dataset and a built one, as the migration owner.
async function order(client, digit) {
  await as(db, null);
  const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title) VALUES ($1, 'Nexo client synthetic') RETURNING id, code", [client])).rows[0];
  const ids = [];
  for (const [version, released] of [[1, true], [2, false]]) {
    const digest = sha(String(Number(digit) + version - 1));
    const ds = (await db.query(`INSERT INTO admin.dataset(client_id, order_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
      VALUES ($1, $2, $3, $4, $5, $6, 100, $7, 50) RETURNING id`, [client, o.id, version, `${client}/${o.code}/datasets/${digest}/dataset-v1.xlsx`, digest, sha('9'), sha('7')])).rows[0].id;
    if (released) {
      await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [client, ds, U.owner, U.admin]);
      await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
    }
    ids.push(ds);
  }
  return { code: o.code, released: ids[0], built: ids[1] };
}

describe('0057: admin.nexo_dataset answers the dataset\'s client', () => {
  beforeEach(async () => { db = await freshDb(); });

  test('a released order dataset of each client answers with that client; built and unknown ids give no row', async () => {
    const a = await order(C.A, '1'), b = await order(C.B, '3');
    expect(await nexoDataset(a.released)).toEqual([{ dataset_id: a.released, order_code: a.code, version: 1,
      storage_path: `${C.A}/${a.code}/datasets/${sha('1')}/dataset-v1.xlsx`, sha256: sha('1'), client_id: C.A }]);
    expect(await nexoDataset(b.released)).toMatchObject([{ dataset_id: b.released, client_id: C.B }]);
    for (const ds of [a.built, b.built, id(799), null]) expect(await nexoDataset(ds), String(ds)).toEqual([]);
  });

  test('every dataset and study dataset answers as before plus its own client', async () => {
    await order(C.A, '1'); await order(C.B, '3');
    await as(db, null);
    // 0048's two branches, verbatim, with the table's client: what nexo_dataset must answer for each id.
    const expected = async (ds) => (await db.query(`
      SELECT d.id AS dataset_id, o.code AS order_code, d.version, d.storage_path, d.sha256, d.client_id
        FROM admin.dataset d JOIN admin."order" o ON o.id = d.order_id
       WHERE d.id = $1 AND d.status = 'released' AND d.archived_at IS NULL
      UNION ALL
      SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256, sd.client_id
        FROM admin.study_dataset sd JOIN admin.study s ON s.id = sd.study_id
       WHERE sd.id = $1 AND admin.is_open_study_dataset(sd.id)`, [ds])).rows;
    const ids = (await db.query('SELECT id FROM admin.dataset UNION ALL SELECT id FROM admin.study_dataset')).rows.map((r) => r.id);
    const study = (await db.query("SELECT id, client_id FROM admin.study_dataset WHERE status = 'released' LIMIT 1")).rows[0];
    expect(study).toBeTruthy(); // the seed holds a released study dataset
    let answered = 0;
    for (const ds of ids) {
      const want = await expected(ds);
      expect(await nexoDataset(ds), ds).toEqual(want);
      answered += want.length;
    }
    expect(answered).toBeGreaterThan(2);
    expect(await nexoDataset(study.id)).toMatchObject([{ dataset_id: study.id, client_id: study.client_id }]);
  });

  test('still SECURITY DEFINER with a pinned search_path, executable by nexo_reader only, also when run twice', async () => {
    await applyMigrations(db, '0057', '0058'); // 0057 again, alone (0058 creates a table)
    const f = (await db.query(`SELECT prosecdef, proconfig, proacl::text AS acl, pg_get_function_result(oid) AS result,
        has_function_privilege('nexo_reader', oid, 'EXECUTE') AS nexo, has_function_privilege('authenticated', oid, 'EXECUTE') AS app,
        has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('service_role', oid, 'EXECUTE') AS service
      FROM pg_proc WHERE oid = 'admin.nexo_dataset(uuid)'::regprocedure`)).rows[0];
    expect(f.prosecdef).toBe(true);
    // 0087 adds pg_temp last; 0057 applied again alone puts its own path back.
    expect(f.proconfig.join(',')).toMatch(/^search_path=pg_catalog, ?admin(, pg_temp)?$/);
    expect(f.acl).not.toMatch(/(^|[{,])=X/);
    expect({ nexo: f.nexo, app: f.app, anon: f.anon, service: f.service }).toEqual({ nexo: true, app: false, anon: false, service: false });
    expect(f.result).toBe('TABLE(dataset_id uuid, order_code text, version integer, storage_path text, sha256 text, client_id uuid)');
  });
});
