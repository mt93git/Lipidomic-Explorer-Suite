// 0047_client_patients.sql: a patient belongs to the client (unique per client, ignoring case), "Receive a tube" names
// no study, a patient is in every study whose orders hold samples of their tubes, duplicates of one client are merged,
// and the clinical metadata source (the hospital workbook) is set per client by lab Owners and Admins; the hourly sync
// runs per enabled source. The seed (helpers.js) has per client a study (k15), patient SYN-00k (k16), its baseline visit
// (k17), the applied hash 'k' x 64 at client level, and a source (on for A, off for B). Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const PATIENT_A = id(116), STUDY_A = id(115);
const SITE = 'https://synthetic-my.sharepoint.com/personal/synthetic_person_example';
const FILE = '0A1B2C3D-0000-4000-8000-0000000000AB';
const code = async (p) => p.then(() => 'ok', (e) => e.code);
const rpc = async (fn, ...args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;
const one = async (sql, params = []) => (await db.query(sql, params)).rows;
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}
// A second study of client A with an order whose samples were drawn from the patient's tubes (as the migration owner).
async function orderInStudy(study, terms) {
  await as(db, null);
  const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic study order', $2) RETURNING id", [C.A, study])).rows[0].id;
  for (const [patient, day] of terms) {
    await db.query("INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term) VALUES ($1, $2, $3, $4, $5)", [C.A, o, `${patient}_${day}`, patient, day]);
  }
  return o;
}

describe('0047: one patient per client', () => {
  test('receive a tube names no study; the same patient\'s samples in two studies point at one patient', async () => {
    db = await freshDb();
    await as(db, U.operator);
    const tube = await rpc('receive_tube', C.A, 'syn-001', 7, null);
    expect(tube).toMatchObject({ patient_id: PATIENT_A, patient_created: false, visit_created: true });
    expect(await rpc('receive_tube', C.A, 'SYN001', 7, null)).toMatchObject({ visit_id: tube.visit_id, visit_created: false });
    const p1 = await rpc('receive_tube', C.A, 'SYN-001', null, null);
    const p2 = await rpc('receive_tube', C.A, 'SYN-001', null, null);
    expect(p2).toMatchObject({ visit_id: p1.visit_id, visit_created: false });

    await as(db, null);
    const studyB = (await db.query("INSERT INTO admin.study(client_id, title) VALUES ($1, 'Synthetic second study') RETURNING id", [C.A])).rows[0].id;
    const o1 = await orderInStudy(STUDY_A, [['SYN-001', 'D7'], ['Yale-020', 'BL']]);
    const o2 = await orderInStudy(studyB, [['syn-001', 'D7'], ['yale-020', 'D0']]);
    await as(db, U.operator);
    expect(await rpc('assign_order_visits', o1)).toMatchObject({ linked: 2, patients_created: 1, visits_created: 1 });
    expect(await rpc('assign_order_visits', o2)).toMatchObject({ linked: 2, patients_created: 0, visits_created: 0 });
    await as(db, null);
    // One SYN-001, one Yale-020 for the client; both studies reach them through their orders' samples.
    expect(await one("SELECT code, study_id FROM admin.patient WHERE client_id = $1 AND lower(code) IN ('syn-001', 'yale-020') ORDER BY code", [C.A]))
      .toEqual([{ code: 'SYN-001', study_id: null }, { code: 'Yale-020', study_id: null }]);
    const studies = await one(`SELECT DISTINCT o.study_id FROM admin.sample x JOIN admin."order" o ON o.id = x.order_id JOIN admin.visit v ON v.id = x.visit_id
                                WHERE v.patient_id = $1 AND o.study_id IS NOT NULL ORDER BY 1`, [PATIENT_A]);
    expect(studies.map((r) => r.study_id).sort()).toEqual([STUDY_A, studyB].sort());
    expect(await one('SELECT count(DISTINCT visit_id)::int AS n FROM admin.sample WHERE order_id = ANY($1) AND patient_term ILIKE $2', [[o1, o2], 'syn-001']))
      .toEqual([{ n: 1 }]); // both studies' samples of day 7 come from the tube received above
  });

  test('uniqueness ignores case within a client; another client may use the same code', async () => {
    db = await freshDb();
    await as(db, null);
    expect(await code(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'syn-001')", [C.A]))).toBe('23505');
    expect(await code(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'SYN-001')", [C.B]))).toBe('ok');
  });

  test('cross-client is refused: another client\'s order, client people, and clinical rows naming another client\'s patient', async () => {
    db = await freshDb();
    await as(db, U.operator);
    expect(await code(rpc('receive_tube', C.A, 'Yale-012', 1, id(201)))).toBe('P0002'); // client B's order
    expect(await code(rpc('receive_tube', C.A, '2026-01-05', 1, null))).toBe('22023');
    for (const who of [U.aAdmin, U.aReq, U.member]) {
      await as(db, who);
      expect(await code(rpc('receive_tube', C.A, 'Yale-012', 1, null)), who).toBe('42501');
      expect(await code(rpc('apply_clinical', C.A, '[]', null)), who).toBe('42501');
    }
    await as(db, U.operator);
    expect(await rpc('apply_clinical', C.A, JSON.stringify([{ patient: 'SYN-002', disease_category: 'Type B' }, { patient: 'syn-001', disease_category: 'Type A' }]), 'e'.repeat(64)))
      .toMatchObject({ patients_updated: 1, unknown: 1 });
    await as(db, null);
    expect(await one('SELECT client_id, disease_category FROM admin.patient WHERE code IN ($1, $2) ORDER BY code', ['SYN-001', 'SYN-002']))
      .toEqual([{ client_id: C.A, disease_category: 'Type A' }, { client_id: C.B, disease_category: null }]);
    expect(await one('SELECT study_id, applied_by FROM admin.clinical_workbook WHERE client_id = $1 AND sha256 = $2', [C.A, 'e'.repeat(64)]))
      .toEqual([{ study_id: null, applied_by: U.operator }]);
  });
});

describe('0047: duplicates of one client are merged', () => {
  test('two studies\' rows of one code become one patient; visits, samples, clinical fields and the sync state move to the client', async () => {
    db = await freshDb({ before: '0047' });
    await as(db, null);
    const q = (sql, p) => db.query(sql, p);
    await q("INSERT INTO auth.users(id, email) VALUES ($1, 'operator@example.test')", [U.operator]);
    await q("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic Lab Alpha', 'pi_lab'), ($2, 'Synthetic Company Beta', 'company')", [C.A, C.B]);
    const [s1, s2, s3] = [id(901), id(902), id(903)];
    await q("INSERT INTO admin.study(id, client_id, title) VALUES ($1, $3, 'Synthetic one'), ($2, $3, 'Synthetic two'), ($4, $5, 'Synthetic other client')", [s1, s2, C.A, s3, C.B]);
    const [keep, dup, other] = [id(911), id(912), id(913)];
    await q("INSERT INTO admin.patient(id, client_id, study_id, code, created_at, disease_category) VALUES ($1, $2, $3, 'Yale-012', now() - interval '2 days', 'Type A')", [keep, C.A, s1]);
    await q("INSERT INTO admin.patient(id, client_id, study_id, code, created_at, diagnosis, status) VALUES ($1, $2, $3, 'yale-012', now() - interval '1 day', 'Synthetic diagnosis', 'pending_clinical')", [dup, C.A, s2]);
    await q("INSERT INTO admin.patient(id, client_id, study_id, code) VALUES ($1, $2, $3, 'Yale-012')", [other, C.B, s3]); // another client: untouched
    const order = (await q("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic', $2) RETURNING id", [C.A, s2])).rows[0].id;
    const [k0, d0, d7, dp] = [id(921), id(922), id(923), id(924)];
    await q('INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ($1, $5, $6, 0), ($2, $5, $7, 0), ($3, $5, $7, 7), ($4, $5, $7, NULL)', [k0, d0, d7, dp, C.A, keep, dup]);
    await q("UPDATE admin.visit SET collection_time = '08:30' WHERE id = $1", [d0]);
    const sample = (await q("INSERT INTO admin.sample(client_id, order_id, full_name, visit_id) VALUES ($1, $2, 'Synthetic', $3) RETURNING id", [C.A, order, d0])).rows[0].id;
    await q("INSERT INTO admin.clinical_workbook(client_id, study_id, sha256, applied_at, applied_by) VALUES ($1, $2, $3, now() - interval '1 hour', $4), ($1, $5, $3, now(), NULL)", [C.A, s1, 'a'.repeat(64), U.operator, s2]);
    await q("INSERT INTO admin.clinical_workbook_sync(study_id, checked_at, refused_since) VALUES ($1, now() - interval '3 hours', NULL), ($2, now() - interval '2 hours', now())", [s1, s2]);

    await applyMigrations(db, '0047');

    expect(await one('SELECT id, code, archived_at IS NULL AS live, disease_category, diagnosis FROM admin.patient WHERE client_id = $1 ORDER BY created_at', [C.A]))
      .toEqual([
        { id: keep, code: 'Yale-012', live: true, disease_category: 'Type A', diagnosis: 'Synthetic diagnosis' },
        { id: dup, code: `yale-012~merged-${dup.slice(0, 8)}`, live: false, disease_category: null, diagnosis: 'Synthetic diagnosis' },
      ]);
    expect(await one('SELECT id, patient_id, day, collection_time, archived_at IS NULL AS live FROM admin.visit WHERE client_id = $1 ORDER BY day NULLS LAST, archived_at NULLS FIRST', [C.A]))
      .toEqual([
        { id: k0, patient_id: keep, day: 0, collection_time: '08:30', live: true },
        { id: d0, patient_id: dup, day: 0, collection_time: '08:30', live: false }, // same day as the kept one: its sample moved over
        { id: d7, patient_id: keep, day: 7, collection_time: null, live: true },
        { id: dp, patient_id: keep, day: null, collection_time: null, live: true },
      ]);
    expect(await one('SELECT visit_id FROM admin.sample WHERE id = $1', [sample])).toEqual([{ visit_id: k0 }]);
    expect(await one('SELECT code FROM admin.patient WHERE client_id = $1', [C.B])).toEqual([{ code: 'Yale-012' }]);
    // The two studies' copies of one hash become one client row; the latest study's refused session carries over.
    expect(await one('SELECT applied_by FROM admin.clinical_workbook WHERE client_id = $1 AND study_id IS NULL', [C.A])).toEqual([{ applied_by: null }]);
    expect(await one('SELECT client_id, refused_since IS NOT NULL AS refused FROM admin.client_clinical_sync')).toEqual([{ client_id: C.A, refused: true }]);
    expect(await code(db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'YALE-012')", [C.A]))).toBe('23505');
  });
});

describe('0047: the client\'s clinical metadata source', () => {
  test('lab Owners and Admins set it; the site and file ID are checked; only lab staff read it', async () => {
    db = await freshDb();
    for (const who of [U.operator, U.member, U.aAdmin]) {
      await as(db, who);
      expect(await code(rpc('set_client_clinical_source', C.B, SITE, FILE, true)), who).toBe('42501');
    }
    await as(db, U.admin);
    for (const site of ['http://synthetic-my.sharepoint.com/personal/x', 'https://evil.example.com/personal/x', 'https://synthetic.sharepoint.com.evil.example/personal/x',
      `${SITE}?web=1`, 'https://synthetic-my.sharepoint.com/personal/x/Documents', '']) {
      expect(await code(rpc('set_client_clinical_source', C.B, site, FILE, true)), site).toBe('22023');
    }
    for (const file of ["x'); alert(1); ('", '0a1b2c3d', '']) {
      expect(await code(rpc('set_client_clinical_source', C.B, SITE, file, true)), file).toBe('22023');
    }
    expect(await code(rpc('set_client_clinical_source', C.B, SITE, FILE, null))).toBe('22023');
    await rpc('set_client_clinical_source', C.B, `${SITE}/`, FILE, true);
    await as(db, U.owner);
    await rpc('set_client_clinical_source', C.B, SITE, FILE, true); // the same again: no change, no audit row
    expect(await one('SELECT site, file_id, enabled, set_by FROM admin.client_clinical_source WHERE client_id = $1', [C.B]))
      .toEqual([{ site: SITE, file_id: FILE.toLowerCase(), enabled: true, set_by: U.admin }]);
    for (const who of [U.bReq, U.aAdmin, U.member]) {
      await as(db, who);
      expect(await one('SELECT count(*)::int AS n FROM admin.client_clinical_source'), who).toEqual([{ n: 0 }]);
    }
  });

  test('the hourly sync runs per enabled source and applies to all the client\'s patients', async () => {
    db = await freshDb();
    await as(db, U.operator);
    expect(await code(rpc('clinical_sync_sources'))).toBe('42501');
    await asService();
    expect((await rpc('clinical_sync_sources')).map((s) => s.client_id)).toEqual([C.A]); // B's source is off
    expect(await code(rpc('note_clinical_sync', C.B, 'f'.repeat(64)))).toBe('55000');
    expect(await rpc('note_clinical_sync', C.A, '1'.repeat(64))).toBe(false); // the seed's applied hash
    expect(await rpc('note_clinical_sync', C.A, 'f'.repeat(64))).toBe(true);
    const snapshot = await rpc('clinical_sync_snapshot', C.A);
    expect(snapshot.client).toEqual({ id: C.A, name: 'Synthetic Lab Alpha' });
    expect(snapshot.patients.map((p) => p.code)).toEqual(['SYN-001']);
    const applied = await rpc('sync_clinical_workbook', C.A, JSON.stringify([{ patient: 'SYN-001', disease_category: 'Type A' }]), 'f'.repeat(64));
    expect(applied).toMatchObject({ unchanged: false, patients_updated: 1, unknown: 0 });
    expect(await rpc('sync_clinical_workbook', C.A, '[]', 'f'.repeat(64))).toEqual({ unchanged: true });
    // 0086 (ASTR11): the first refusal's outbox row, NULL after.
    expect(await rpc('queue_clinical_sync_refused', C.A)).toEqual(expect.any(String));
    expect(await rpc('queue_clinical_sync_refused', C.A)).toBeNull();
    await as(db, null);
    expect(await one("SELECT after ->> 'by' AS by, entity_id FROM admin.audit_event WHERE entity = 'workbook_sync'")).toEqual([{ by: 'workbook-sync', entity_id: C.A }]);
  });
});
