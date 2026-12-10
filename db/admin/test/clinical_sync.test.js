// 0046_clinical_workbook_sync.sql (per client since 0047_client_patients.sql): the automatic clinical workbook sync (the RTX's hourly run, service role only).
// receive_tube keeps the letters of a new patient's ID as typed; apply_clinical keeps 0045's behaviour (its body is
// shared with the sync); sync_clinical_workbook applies only the non-conflicting values and records the hash with no
// person as actor ("workbook-sync" in the audit log); clinical_workbook_sync holds timestamps only, so a refused session
// is announced once until the next good read. The seed (helpers.js) has per client a study (k15), patient SYN-00k (k16)
// and one applied workbook hash ('k' x 64). Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const PATIENT_A = id(116);
const code = async (p) => p.then(() => 'ok', (e) => e.code);
const rpc = async (fn, ...args) =>
  (await db.query(`SELECT admin.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) AS r`, args)).rows[0].r;
async function asService() {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
}

describe('0046: receive_tube keeps the typed spelling', () => {
  test('a new patient keeps its letters as typed; the same ID in another case is the same patient', async () => {
    await as(db, U.operator);
    const first = await rpc('receive_tube', C.A, 'ABC012', null, null);
    expect(first).toMatchObject({ patient_created: true });
    expect(await rpc('receive_tube', C.A, 'abc-012', 3, null)).toMatchObject({ patient_id: first.patient_id, patient_created: false });
    expect(await rpc('receive_tube', C.A, 'syn-001', 9, null)).toMatchObject({ patient_id: PATIENT_A, patient_created: false });
    await as(db, null);
    expect((await db.query('SELECT code FROM admin.patient WHERE id = $1', [first.patient_id])).rows[0].code).toBe('ABC-012');
    expect((await db.query('SELECT code FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0].code).toBe('SYN-001');
  });
});

describe('0046: the automatic sync', () => {
  test('is the service role\'s only', async () => {
    for (const who of [U.operator, U.admin, U.aAdmin]) {
      await as(db, who);
      expect(await code(rpc('note_clinical_sync', C.A, 'f'.repeat(64))), who).toBe('42501');
      expect(await code(rpc('sync_clinical_workbook', C.A, '[]', 'f'.repeat(64))), who).toBe('42501');
      expect(await code(rpc('note_clinical_sync_refused', C.A)), who).toBe('42501');
      expect(await code(rpc('clinical_sync_snapshot', C.A)), who).toBe('42501');
    }
  });

  test('an unchanged hash does nothing; a new one fills only empty values, records the hash and audits it as workbook-sync', async () => {
    await asService();
    expect(await rpc('note_clinical_sync', C.A, '1'.repeat(64))).toBe(false); // the seed's applied hash
    const sha = 'a'.repeat(64);
    expect(await rpc('note_clinical_sync', C.A, sha)).toBe(true);
    const rows = [{ patient: 'SYN-001', mrn: 'MRN-SYN-1', disease_category: 'Type A', age: 41, sex: 'male', draws: [] }, { patient: 'Nope-9', age: 30 }];
    expect(await rpc('sync_clinical_workbook', C.A, JSON.stringify(rows), sha))
      .toEqual({ unchanged: false, completed: [], patients_updated: 1, visits_dated: 0, times_set: 0, conflicts: 0, complete: 0, unknown: 1 });
    expect(await rpc('note_clinical_sync', C.A, sha)).toBe(false);
    expect(await rpc('sync_clinical_workbook', C.A, JSON.stringify([{ patient: 'SYN-001', age: 50 }]), sha)).toEqual({ unchanged: true });

    await as(db, null);
    expect((await db.query('SELECT age, sex, disease_category FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0]).toEqual({ age: 41, sex: 'male', disease_category: 'Type A' });
    expect((await db.query('SELECT applied_by, applied_at IS NOT NULL AS applied FROM admin.clinical_workbook WHERE client_id = $1 AND study_id IS NULL AND sha256 = $2', [C.A, sha])).rows)
      .toEqual([{ applied_by: null, applied: true }]);
    const audit = (await db.query("SELECT actor, client_id, after FROM admin.audit_event WHERE entity = 'workbook_sync'")).rows;
    expect(audit).toEqual([{ actor: null, client_id: expect.any(String), after: { by: 'workbook-sync', sha256: sha, patients_updated: 1, visits_dated: 0, times_set: 0, conflicts: 0, complete: 0, unknown: 1 } }]);
    expect(JSON.stringify(audit)).not.toMatch(/MRN|Nope-9|"age"/);

    // A second workbook with another value: a conflict, nothing overwritten.
    await asService();
    expect(await rpc('sync_clinical_workbook', C.A, JSON.stringify([{ patient: 'SYN-001', age: 42 }]), 'b'.repeat(64)))
      .toMatchObject({ unchanged: false, patients_updated: 0, conflicts: 1 });
    await as(db, null);
    expect((await db.query('SELECT age FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0].age).toBe(41);

    // The last fields make the patient complete: its pseudonym comes back for the email.
    await asService();
    expect(await rpc('sync_clinical_workbook', C.A, JSON.stringify([{ patient: 'SYN-001', diagnosis: 'Synthetic diagnosis', hospitalized: false, care_level: 'Ward' }]), 'c'.repeat(64)))
      .toMatchObject({ unchanged: false, completed: ['SYN-001'], complete: 1 });
  });

  test('the snapshot gives the preview the client, its patients and visits with a pending visit\'s received time', async () => {
    await as(db, U.operator);
    const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic intake order', $2) RETURNING id", [C.A, id(115)])).rows[0].id;
    const pending = await rpc('receive_tube', C.A, 'SYN-001', null, o);
    await as(db, null);
    await db.query("INSERT INTO admin.shipment(client_id, order_id, received_at) VALUES ($1, $2, '2031-01-05T15:00:00Z')", [id(100), o]);
    await asService();
    const snap = await rpc('clinical_sync_snapshot', C.A);
    expect(snap.client).toEqual({ id: C.A, name: 'Synthetic Lab Alpha' });
    expect(snap.patients).toEqual([expect.objectContaining({ id: PATIENT_A, code: 'SYN-001', status: 'pending_clinical', age: null })]);
    expect(snap.visits.find((v) => v.id === pending.visit_id)).toMatchObject({ patient_id: PATIENT_A, day: null, order_id: o, received_at: expect.stringMatching(/^2031-01-05/) });
    expect(await rpc('clinical_sync_snapshot', id(999))).toBeNull();
  });

  test('a refused session is announced once until the next good read; the state is timestamps only, lab staff read it', async () => {
    await as(db, U.admin);
    await rpc('set_client_clinical_source', C.B, 'https://synthetic2-my.sharepoint.com/personal/synthetic_person_2', '0a1b2c3d-0000-4000-8000-000000000002', true);
    await asService();
    // 0086 (ASTR11): queue_clinical_sync_refused answers the first refusal's outbox row, NULL after; the older
    // note_clinical_sync_refused queues the same way and always answers false (an older Admin never sends it itself).
    expect(await rpc('queue_clinical_sync_refused', C.A)).toEqual(expect.any(String));
    expect(await rpc('queue_clinical_sync_refused', C.A)).toBeNull();
    expect(await rpc('note_clinical_sync_refused', C.B)).toBe(false);
    await rpc('note_clinical_sync', C.A, '1'.repeat(64));
    expect(await rpc('queue_clinical_sync_refused', C.A)).toEqual(expect.any(String));

    await as(db, null);
    const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'client_clinical_sync' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    // 0069 (risk 23): plus whether the last read stopped at the row limit, a flag (no workbook value).
    expect(columns).toEqual(['id', 'created_at', 'client_id', 'checked_at', 'refused_since', 'rows_truncated']);
    await as(db, U.operator);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.client_clinical_sync')).rows[0].n).toBe(2);
    await as(db, U.aAdmin);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.client_clinical_sync')).rows[0].n).toBe(0);
  });
});

describe('0053: the same workbook applied again (p_force)', () => {
  const audits = async () => Number((await db.query("SELECT count(*) AS n FROM admin.audit_event WHERE entity = 'workbook_sync'")).rows[0].n);
  const appliedAt = async (sha) => (await db.query('SELECT applied_at FROM admin.clinical_workbook WHERE client_id = $1 AND study_id IS NULL AND sha256 = $2', [C.A, sha])).rows[0].applied_at;

  test('fills a patient registered after the workbook was applied; changes nothing and leaves no trace otherwise', async () => {
    await asService();
    const sha = 'a'.repeat(64);
    const rows = JSON.stringify([{ patient: 'SYN-001', age: 41, draws: [] }, { patient: 'SYN-777', age: 55, sex: 'female', draws: [] }]);
    expect(await rpc('sync_clinical_workbook', C.A, rows, sha)).toMatchObject({ unchanged: false, patients_updated: 1, unknown: 1 });

    // SYN-777 is registered afterwards (its first tube is received); the workbook has not changed.
    await as(db, U.operator);
    await rpc('receive_tube', C.A, 'SYN-777', 0, null);
    await asService();
    expect(await rpc('note_clinical_sync', C.A, sha)).toBe(false);
    expect(await rpc('sync_clinical_workbook', C.A, rows, sha)).toEqual({ unchanged: true }); // without p_force, as before
    expect(await rpc('sync_clinical_workbook', C.A, rows, sha, false)).toEqual({ unchanged: true });
    await as(db, null);
    expect((await db.query("SELECT age FROM admin.patient WHERE code = 'SYN-777'")).rows[0].age).toBeNull();
    const before = await audits();
    const stamp = await appliedAt(sha);

    await asService();
    expect(await rpc('sync_clinical_workbook', C.A, rows, sha, true))
      .toEqual({ unchanged: false, completed: [], patients_updated: 1, visits_dated: 0, times_set: 0, conflicts: 0, complete: 0, unknown: 0 });
    await as(db, null);
    expect((await db.query("SELECT age, sex FROM admin.patient WHERE code = 'SYN-777'")).rows[0]).toEqual({ age: 55, sex: 'female' });
    expect(await audits()).toBe(before + 1);
    const second = await appliedAt(sha);
    expect(new Date(second) >= new Date(stamp)).toBe(true);

    // Applied once more with nothing left to fill: unchanged, no audit row, the applied time untouched.
    await asService();
    expect(await rpc('sync_clinical_workbook', C.A, rows, sha, true)).toEqual({ unchanged: true });
    await as(db, null);
    expect(await audits()).toBe(before + 1);
    expect(String(await appliedAt(sha))).toBe(String(second));
  });

  test('is still the service role\'s only, with or without p_force', async () => {
    for (const who of [U.operator, U.admin, U.aAdmin]) {
      await as(db, who);
      expect(await code(rpc('sync_clinical_workbook', C.A, '[]', 'f'.repeat(64), true)), who).toBe('42501');
    }
    await as(db, null);
    expect((await db.query("SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'admin' AND p.proname = 'sync_clinical_workbook'")).rows[0].n).toBe(1);
  });
});
