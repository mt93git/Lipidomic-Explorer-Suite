// 0046_clinical_workbook_sync.sql: the automatic clinical workbook sync (the RTX's hourly run, service role only).
// receive_tube keeps the letters of a new patient's ID as typed; apply_clinical keeps 0045's behaviour (its body is
// shared with the sync); sync_clinical_workbook applies only the non-conflicting values and records the hash with no
// person as actor ("workbook-sync" in the audit log); clinical_workbook_sync holds timestamps only, so a refused session
// is announced once until the next good read. The seed (helpers.js) has per client a study (k15), patient SYN-00k (k16)
// and one applied workbook hash ('k' x 64). Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { as, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const STUDY_A = id(115), STUDY_B = id(215), PATIENT_A = id(116);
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
    const first = await rpc('receive_tube', STUDY_A, null, 'ABC012', null);
    expect(first).toMatchObject({ patient_created: true });
    expect(await rpc('receive_tube', STUDY_A, null, 'abc-012', 3)).toMatchObject({ patient_id: first.patient_id, patient_created: false });
    expect(await rpc('receive_tube', STUDY_A, null, 'syn-001', 9)).toMatchObject({ patient_id: PATIENT_A, patient_created: false });
    await as(db, null);
    expect((await db.query('SELECT code FROM admin.patient WHERE id = $1', [first.patient_id])).rows[0].code).toBe('ABC-012');
    expect((await db.query('SELECT code FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0].code).toBe('SYN-001');
  });
});

describe('0046: the automatic sync', () => {
  test('is the service role\'s only', async () => {
    for (const who of [U.operator, U.admin, U.aAdmin]) {
      await as(db, who);
      expect(await code(rpc('note_clinical_sync', STUDY_A, 'f'.repeat(64))), who).toBe('42501');
      expect(await code(rpc('sync_clinical_workbook', STUDY_A, '[]', 'f'.repeat(64))), who).toBe('42501');
      expect(await code(rpc('note_clinical_sync_refused', STUDY_A)), who).toBe('42501');
      expect(await code(rpc('clinical_sync_snapshot', 'STD001')), who).toBe('42501');
    }
  });

  test('an unchanged hash does nothing; a new one fills only empty values, records the hash and audits it as workbook-sync', async () => {
    await asService();
    expect(await rpc('note_clinical_sync', STUDY_A, '1'.repeat(64))).toBe(false); // the seed's applied hash
    const sha = 'a'.repeat(64);
    expect(await rpc('note_clinical_sync', STUDY_A, sha)).toBe(true);
    const rows = [{ patient: 'SYN-001', mrn: 'MRN-SYN-1', disease_category: 'Type A', age: 41, sex: 'male', draws: [] }, { patient: 'Nope-9', age: 30 }];
    expect(await rpc('sync_clinical_workbook', STUDY_A, JSON.stringify(rows), sha))
      .toEqual({ unchanged: false, completed: [], patients_updated: 1, visits_dated: 0, times_set: 0, conflicts: 0, complete: 0, unknown: 1 });
    expect(await rpc('note_clinical_sync', STUDY_A, sha)).toBe(false);
    expect(await rpc('sync_clinical_workbook', STUDY_A, JSON.stringify([{ patient: 'SYN-001', age: 50 }]), sha)).toEqual({ unchanged: true });

    await as(db, null);
    expect((await db.query('SELECT age, sex, disease_category FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0]).toEqual({ age: 41, sex: 'male', disease_category: 'Type A' });
    expect((await db.query('SELECT applied_by, applied_at IS NOT NULL AS applied FROM admin.clinical_workbook WHERE study_id = $1 AND sha256 = $2', [STUDY_A, sha])).rows)
      .toEqual([{ applied_by: null, applied: true }]);
    const audit = (await db.query("SELECT actor, client_id, after FROM admin.audit_event WHERE entity = 'workbook_sync'")).rows;
    expect(audit).toEqual([{ actor: null, client_id: expect.any(String), after: { by: 'workbook-sync', study: 'STD001', sha256: sha, patients_updated: 1, visits_dated: 0, times_set: 0, conflicts: 0, complete: 0, unknown: 1 } }]);
    expect(JSON.stringify(audit)).not.toMatch(/MRN|Nope-9|"age"/);

    // A second workbook with another value: a conflict, nothing overwritten.
    await asService();
    expect(await rpc('sync_clinical_workbook', STUDY_A, JSON.stringify([{ patient: 'SYN-001', age: 42 }]), 'b'.repeat(64)))
      .toMatchObject({ unchanged: false, patients_updated: 0, conflicts: 1 });
    await as(db, null);
    expect((await db.query('SELECT age FROM admin.patient WHERE id = $1', [PATIENT_A])).rows[0].age).toBe(41);

    // The last fields make the patient complete: its pseudonym comes back for the email.
    await asService();
    expect(await rpc('sync_clinical_workbook', STUDY_A, JSON.stringify([{ patient: 'SYN-001', diagnosis: 'Synthetic diagnosis', hospitalized: false, care_level: 'Ward' }]), 'c'.repeat(64)))
      .toMatchObject({ unchanged: false, completed: ['SYN-001'], complete: 1 });
  });

  test('the snapshot gives the preview the study, its client name, patients and visits with a pending visit\'s received time', async () => {
    await as(db, U.operator);
    const o = (await db.query("INSERT INTO admin.\"order\"(client_id, title, study_id) VALUES ($1, 'Synthetic intake order', $2) RETURNING id", [id(100), STUDY_A])).rows[0].id;
    const pending = await rpc('receive_tube', STUDY_A, o, 'SYN-001', null);
    await as(db, null);
    await db.query("INSERT INTO admin.shipment(client_id, order_id, received_at) VALUES ($1, $2, '2031-01-05T15:00:00Z')", [id(100), o]);
    await asService();
    const snap = await rpc('clinical_sync_snapshot', 'STD001');
    expect(snap.study).toEqual({ id: STUDY_A, client_id: id(100), code: 'STD001', title: 'Synthetic follow-up' });
    expect(snap.client_name).toEqual(expect.any(String));
    expect(snap.patients).toEqual([expect.objectContaining({ id: PATIENT_A, code: 'SYN-001', status: 'pending_clinical', age: null })]);
    expect(snap.visits.find((v) => v.id === pending.visit_id)).toMatchObject({ patient_id: PATIENT_A, day: null, order_id: o, received_at: expect.stringMatching(/^2031-01-05/) });
    expect(await rpc('clinical_sync_snapshot', 'STD999')).toBeNull();
  });

  test('a refused session is announced once until the next good read; the state is timestamps only, lab staff read it', async () => {
    await asService();
    expect(await rpc('note_clinical_sync_refused', STUDY_A)).toBe(true);
    expect(await rpc('note_clinical_sync_refused', STUDY_A)).toBe(false);
    expect(await rpc('note_clinical_sync_refused', STUDY_B)).toBe(true);
    await rpc('note_clinical_sync', STUDY_A, '1'.repeat(64));
    expect(await rpc('note_clinical_sync_refused', STUDY_A)).toBe(true);

    await as(db, null);
    const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'clinical_workbook_sync' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    expect(columns).toEqual(['id', 'created_at', 'study_id', 'checked_at', 'refused_since']);
    await as(db, U.operator);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.clinical_workbook_sync')).rows[0].n).toBe(2);
    await as(db, U.aAdmin);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.clinical_workbook_sync')).rows[0].n).toBe(0);
  });
});
