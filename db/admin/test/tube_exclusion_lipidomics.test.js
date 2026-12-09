// 0055: a tube excluded from the Atlas with a reason (a lab-only mark in the Admin; since 0075 the Atlas reads it as a warning), and a tube requested for Lipidomics.
// Synthetic data only.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const VISIT_B = id(217); // client B's seeded visit (no Atlas request)
const date = '2099-03-01';
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const receive = async (code, day, destinations, client = C.A) =>
  (await one('SELECT admin.receive_tube($1, $2, $3, NULL, NULL, $4, NULL, $5) AS tube', [client, code, day, destinations, date])).tube;
const exclude = (visit, reason, note) => one('SELECT admin.set_visit_atlas_exclusion($1, true, $2, $3) AS saved', [visit, reason, note]).then(r => r.saved);
const include = (visit, note) => one('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2) AS saved', [visit, note]).then(r => r.saved);
const lipidomics = (visit) => one('SELECT admin.request_visit_lipidomics($1) AS saved', [visit]).then(r => r.saved);
const registry = async () => { await as(db, null); return (await one('SELECT admin.atlas_expectations() AS registry')).registry; };
const history = async (visit) => {
  await as(db, null);
  return (await db.query(`SELECT seq, excluded, reason, note, created_by, created_at IS NOT NULL AS dated FROM admin.visit_atlas_exclusion
    WHERE visit_id = $1 ORDER BY seq`, [visit])).rows;
};
const atlasTube = async () => { await as(db, U.operator); return receive('P-31', 2, ['behaviour_atlas']); };

test('excluding a tube needs a listed reason and a note, keeps who and when, and including it again keeps both', async () => {
  const tube = await atlasTube();
  const saved = await exclude(tube.visit_id, 'sample_not_usable', '  Clotted on arrival, no cells  ');
  expect(saved).toEqual({ seq: 1, excluded: true, reason: 'sample_not_usable', note: 'Clotted on arrival, no cells', created_by: U.operator, created_at: expect.any(String) });
  await as(db, U.admin);
  expect(await include(tube.visit_id, 'Second look: the cells are fine')).toMatchObject({ seq: 2, excluded: false, reason: null, created_by: U.admin });
  expect(await history(tube.visit_id)).toEqual([
    { seq: 1, excluded: true, reason: 'sample_not_usable', note: 'Clotted on arrival, no cells', created_by: U.operator, dated: true },
    { seq: 2, excluded: false, reason: null, note: 'Second look: the cells are fine', created_by: U.admin, dated: true },
  ]);
  // Excluded again later: a third row, nothing overwritten.
  await as(db, U.operator);
  await exclude(tube.visit_id, 'other', 'Synthetic other reason');
  expect((await history(tube.visit_id)).map(row => [row.seq, row.excluded])).toEqual([[1, true], [2, false], [3, true]]);
});

test('every reason of the list is accepted, anything else is refused', async () => {
  for (const [i, reason] of ['sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other'].entries()) {
    await as(db, U.operator);
    const tube = await receive(`P-4${i}`, 1, ['behaviour_atlas']);
    expect(await exclude(tube.visit_id, reason, 'A synthetic note')).toMatchObject({ reason });
  }
  await as(db, U.operator);
  const tube = await receive('P-49', 1, ['behaviour_atlas']);
  for (const reason of [null, '', 'lost', 'Other']) {
    await expect(exclude(tube.visit_id, reason, 'A synthetic note')).rejects.toMatchObject({ code: '22023', message: 'Choose a reason from the list' });
  }
  await expect(one('SELECT admin.set_visit_atlas_exclusion($1, NULL, NULL, $2)', [tube.visit_id, 'A synthetic note'])).rejects.toMatchObject({ code: '22023' });
});

test('the note is required (10 to 280 characters) and never a record number, and the refusal never repeats it', async () => {
  const tube = await atlasTube();
  for (const note of [null, '', '   ', 'too short', '  123456789  ']) {
    await expect(exclude(tube.visit_id, 'other', note)).rejects.toMatchObject({ code: '22023', message: 'Write a note of at least 10 characters' });
  }
  await expect(exclude(tube.visit_id, 'other', 'x'.repeat(281))).rejects.toMatchObject({ code: '22023', message: 'A note is 280 characters at most' });
  for (const note of ['MRN 1234567 was on the tube', 'chart 123-45-67 on the label']) {
    await expect(exclude(tube.visit_id, 'other', note)).rejects.toMatchObject({ code: '22023', message: 'A note must not contain a medical record number', detail: undefined });
  }
  // As the comment (0054) and the browser: a run written in full-width or other Unicode digits is refused too.
  for (const note of ['ref １２３４５６７ on it', 'chart ٠١٢٣٤٥٦ arrived', 'id १२३४५६७ on the cap']) {
    await expect(exclude(tube.visit_id, 'other', note), note).rejects.toMatchObject({ code: '22023', message: 'A note must not contain a medical record number', detail: undefined });
  }
  await exclude(tube.visit_id, 'other', 'y'.repeat(280));
  await expect(include(tube.visit_id, 'short')).rejects.toMatchObject({ code: '22023', message: 'Write a note of at least 10 characters' });
  await expect(one('SELECT admin.set_visit_atlas_exclusion($1, false, $2, $3)', [tube.visit_id, 'other', 'A synthetic note'])).rejects
    .toMatchObject({ code: '22023', message: 'Including a tube again takes a note, not a reason' });
  expect(await history(tube.visit_id)).toHaveLength(1);
});

// Review fix 1: the database refuses what the browser refuses. The note is cleaned before the checks (zero-width and
// control characters removed, every run of Unicode whitespace one space, trimmed), so the 10 to 280 characters are real
// ones, and the record-number check reads the digits together with the browser's separator rule (looksLikeRecordNumber,
// frontends/admin/src/lib/atlas-file-name.ts: anything that is not a letter or a digit separates). The same cases are in
// frontends/admin/tests/tube-actions-u3.test.tsx, with the same verdicts.
const RECORD_NUMBER_NOTES = [
  'ref 1​2​3​4​5​6​7 on it', 'joined 1⁠2⁠3⁠4⁠5⁠6⁠7 here',
  'chart 1­2­3­4­5­6­7 seen', 'id 1﻿234567 on the cap', 'tag 1‍2‌3‎4‪5᠎6؜7 x',
  'star 1★2★3★4★5★6★7 on it', 'nbsp 123 4567 split', 'ideo 123　4567 split',
  'tab 123\t4567 split', 'bell 123\u00074567 rung', 'zw ٠​١​٢​٣​٤​٥​٦ end',
];
const SHORT_NOTES = ['\t'.repeat(12), ' '.repeat(12), '　'.repeat(12), '​'.repeat(30), '\t  ​'.repeat(8),
  'short​​​​​​', 'a' + ' '.repeat(20) + 'b', 'nine char' + '⁠'.repeat(5), '\u0007'.repeat(12)];
const ACCEPTED_NOTES = ['lot 1a2b3c4d5e6f7 fine', 'lot 1中2中3中4中5中6中7 fine', 'lot 1é2é3é4é5é6é7 fine', 'only 123456 six digits'];

test('the note is cleaned before the checks: zero-width and control characters go, whitespace is one space', async () => {
  const tube = await atlasTube();
  for (const note of SHORT_NOTES) {
    await expect(exclude(tube.visit_id, 'other', note), JSON.stringify(note)).rejects.toMatchObject({ code: '22023', message: 'Write a note of at least 10 characters' });
  }
  // 140 + one space + 140: the ten spaces count once.
  await expect(exclude(tube.visit_id, 'other', 'x'.repeat(140) + ' '.repeat(10) + 'y'.repeat(140))).rejects.toMatchObject({ code: '22023', message: 'A note is 280 characters at most' });
  for (const note of RECORD_NUMBER_NOTES) {
    await expect(exclude(tube.visit_id, 'other', note), JSON.stringify(note)).rejects.toMatchObject({ code: '22023', message: 'A note must not contain a medical record number', detail: undefined });
  }
  expect(await history(tube.visit_id)).toEqual([]);
  // What is stored is the cleaned note; 280 real characters plus invisible ones is accepted.
  await as(db, U.operator);
  expect(await exclude(tube.visit_id, 'other', '  Clotted\t\ton​  arrival⁠  ')).toMatchObject({ note: 'Clotted on arrival' });
  expect(await include(tube.visit_id, 'x'.repeat(280) + '​'.repeat(10))).toMatchObject({ note: 'x'.repeat(280) });
  for (const [i, note] of ACCEPTED_NOTES.entries()) {
    await as(db, U.operator);
    const other = await receive(`P-6${i}`, 1, ['behaviour_atlas']);
    expect(await exclude(other.visit_id, 'other', note), note).toMatchObject({ note });
  }
  // Nobody stores an uncleaned note, not even the owner.
  await as(db, null);
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 9, true, 'other', $3)`, [C.A, tube.visit_id, 'A synthetic​ note'])).rejects.toThrow(/visit_atlas_exclusion_note/);
});

// Review fix 2: one current mark per tube, enforced by the database. PGlite has one session, so the two writers run as
// two transactions one after the other: the second extends the history it read before the first committed.
test('two transactions extending the same history conflict; the current mark is the highest seq', async () => {
  const tube = await atlasTube();
  await exclude(tube.visit_id, 'withdrawn', 'Consent withdrawn (synthetic)');
  // Both writers read seq 1 as the latest mark. The first commits seq 2 through the function.
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [U.admin]);
    await tx.exec('SET LOCAL ROLE authenticated');
    expect((await tx.query('SELECT admin.set_visit_atlas_exclusion($1, false, NULL, $2) AS saved', [tube.visit_id, 'Consent restored (synthetic)'])).rows[0].saved)
      .toMatchObject({ seq: 2, excluded: false });
  });
  // The second writes its own seq 2: refused, and nothing of it is kept.
  await as(db, null);
  await expect(db.transaction(async (tx) => {
    await tx.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
      VALUES ($1, $2, 2, true, 'other', 'Stale writer (synthetic)')`, [C.A, tube.visit_id]);
  })).rejects.toMatchObject({ code: '23505', constraint: 'visit_atlas_exclusion_seq' });
  expect((await history(tube.visit_id)).map(row => [row.seq, row.excluded])).toEqual([[1, true], [2, false]]);
  // A seq is 1 or more.
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 0, true, 'other', 'Synthetic zero seq')`, [C.A, tube.visit_id])).rejects.toThrow(/visit_atlas_exclusion/);
  // The current mark is the highest seq, whatever the clock says: seq 3 written with an earlier time is current.
  await db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note, created_at)
    VALUES ($1, $2, 3, true, 'other', 'Synthetic early clock', '2000-01-01')`, [C.A, tube.visit_id]);
  await as(db, U.operator);
  await expect(exclude(tube.visit_id, 'other', 'A synthetic note')).rejects.toMatchObject({ code: '55000', message: 'This tube is already excluded from the Atlas' });
  expect(await include(tube.visit_id, 'Synthetic fourth mark')).toMatchObject({ seq: 4, excluded: false });
});

test('only a tube with an Atlas request is excluded, once; only an excluded tube is included again', async () => {
  await as(db, U.operator);
  const plain = await receive('P-30', 1, []);
  await expect(exclude(plain.visit_id, 'other', 'A synthetic note')).rejects.toMatchObject({ code: '55000', message: 'Only a tube requested for the Atlas can be excluded from it' });
  const tube = await atlasTube();
  await expect(include(tube.visit_id, 'A synthetic note')).rejects.toMatchObject({ code: '55000', message: 'This tube is not excluded from the Atlas' });
  await exclude(tube.visit_id, 'withdrawn', 'Consent withdrawn (synthetic)');
  await expect(exclude(tube.visit_id, 'other', 'A synthetic note')).rejects.toMatchObject({ code: '55000', message: 'This tube is already excluded from the Atlas' });
  expect(await history(tube.visit_id)).toHaveLength(1);
});

test('an unknown or archived tube is refused', async () => {
  await as(db, U.operator);
  await expect(exclude(id(999), 'other', 'A synthetic note')).rejects.toMatchObject({ code: 'P0002' });
  await expect(lipidomics(id(999))).rejects.toMatchObject({ code: 'P0002' });
  const tube = await atlasTube();
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [tube.visit_id]);
  await as(db, U.operator);
  await expect(exclude(tube.visit_id, 'other', 'A synthetic note')).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: it cannot change' });
  await expect(lipidomics(tube.visit_id)).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: it cannot change' });
});

test('only lab writers exclude or request; nobody writes the record directly, and it is never deleted', async () => {
  const tube = await atlasTube();
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView]) {
    await as(db, user);
    await expect(exclude(tube.visit_id, 'other', 'A synthetic note')).rejects.toMatchObject({ code: '42501' });
    await expect(lipidomics(tube.visit_id)).rejects.toMatchObject({ code: '42501' });
  }
  await as(db, U.operator);
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 1, true, 'other', 'A synthetic note')`, [C.A, tube.visit_id])).rejects.toMatchObject({ code: '42501' });
  await exclude(tube.visit_id, 'other', 'A synthetic note');
  await expect(db.query("UPDATE admin.visit_atlas_exclusion SET note = 'Changed afterwards' WHERE visit_id = $1", [tube.visit_id])).rejects.toMatchObject({ code: '42501' });
  await as(db, null);
  await expect(db.query('DELETE FROM admin.visit_atlas_exclusion WHERE visit_id = $1', [tube.visit_id])).rejects.toThrow(/not allowed/);
  await expect(db.query("UPDATE admin.visit_atlas_exclusion SET note = 'Changed afterwards' WHERE visit_id = $1", [tube.visit_id])).rejects.toThrow(/not allowed|append-only|cannot change/i);
  // The table's own checks hold even for the owner.
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 2, true, NULL, 'A synthetic note')`, [C.A, tube.visit_id])).rejects.toThrow(/visit_atlas_exclusion/);
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 2, true, 'other', 'short')`, [C.A, tube.visit_id])).rejects.toThrow(/visit_atlas_exclusion/);
  await expect(db.query(`INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note)
    VALUES ($1, $2, 2, true, 'other', 'A synthetic note')`, [C.B, tube.visit_id])).rejects.toThrow(/foreign key/);
});

test('the exclusion is lab-only: lab staff read it, no member of the owning client (nor another client, nor a lab member) does', async () => {
  const tube = await atlasTube();
  await exclude(tube.visit_id, 'protocol_not_followed', 'Drawn after the window');
  for (const user of [U.owner, U.admin, U.operator]) {
    await as(db, user);
    expect((await db.query('SELECT reason FROM admin.visit_atlas_exclusion WHERE visit_id = $1', [tube.visit_id])).rows, user).toEqual([{ reason: 'protocol_not_followed' }]);
  }
  // Client A owns the tube: since 0056 its members read neither the visit nor a row of its exclusion (nor the seeded ones).
  for (const user of [U.aAdmin, U.aReq, U.aView, U.both, U.bReq, U.member]) {
    await as(db, user);
    expect((await db.query('SELECT id FROM admin.visit WHERE id = $1', [tube.visit_id])).rows, user).toHaveLength(0);
    expect((await db.query('SELECT * FROM admin.visit_atlas_exclusion')).rows, user).toEqual([]);
  }
  await as(db, null);
  const policies = (await db.query(`SELECT cmd, roles::text[] AS roles, qual FROM pg_policies WHERE schemaname = 'admin' AND tablename = 'visit_atlas_exclusion'`)).rows;
  expect(policies).toEqual([{ cmd: 'SELECT', roles: ['authenticated'], qual: 'admin.is_lab_staff(auth.uid())' }]);
  // The app role holds SELECT only: the function is the only writer.
  const grants = (await db.query(`SELECT privilege_type FROM information_schema.role_table_grants
     WHERE table_schema = 'admin' AND table_name = 'visit_atlas_exclusion' AND grantee IN ('authenticated', 'anon', 'service_role', 'PUBLIC') ORDER BY 1`)).rows;
  expect(grants).toEqual([{ privilege_type: 'SELECT' }]);
});

// 0075 (risk 5, decided 2026-12-08): the exclusion now reaches the Atlas as a warning, admin_exclusion, and moves the
// revision; the rest of the row, the token and the visit stay as they were (db/admin/test/atlas_exclusion_audit_privacy.test.js).
test('excluding and including again leave the visit and the rest of the Atlas row as they were; only admin_exclusion and the revision move', async () => {
  const tube = await atlasTube();
  const before = await registry();
  const visit = async () => { await as(db, null); return one('SELECT * FROM admin.visit WHERE id = $1', [tube.visit_id]); };
  const row = await visit();
  const without = (answer) => answer.rows.map(({ admin_exclusion: _, ...rest }) => rest);
  await as(db, U.operator);
  await exclude(tube.visit_id, 'wrong_tube_or_label', 'Label of another draw');
  const excluded = await registry();
  expect(without(excluded)).toEqual(without(before));
  expect(excluded.revision).toBeGreaterThan(before.revision);
  // 0077 (ASTR1): the four-argument call, every Admin's before 0077, never shows its note to the Atlas.
  expect(excluded.rows.find(item => item.token === tube.tube_token).admin_exclusion).toMatchObject({ reason: 'wrong_tube_or_label', note: null });
  expect(await visit()).toEqual(row);
  await as(db, U.operator);
  await include(tube.visit_id, 'Label checked again: right draw');
  const included = await registry();
  expect(included.rows).toEqual(before.rows);
  expect(included.revision).toBeGreaterThan(excluded.revision);
  expect(before.rows.find(item => item.token === tube.tube_token)).toMatchObject({ state: 'expected', reason: null, admin_exclusion: null });
});

test('the exclusion and the request are audited with their author', async () => {
  const tube = await atlasTube();
  await exclude(tube.visit_id, 'other', 'Audited synthetic note');
  await lipidomics(tube.visit_id);
  await as(db, null);
  expect((await db.query(`SELECT actor, client_id FROM admin.audit_event WHERE entity = 'visit_atlas_exclusion' AND after ->> 'visit_id' = $1`, [tube.visit_id])).rows)
    .toEqual([{ actor: U.operator, client_id: C.A }]);
  expect((await db.query(`SELECT actor FROM admin.audit_event WHERE entity = 'visit' AND entity_id = $1 AND after -> 'requested_for' ? 'lipidomics'`, [tube.visit_id])).rows)
    .toEqual([{ actor: U.operator }]);
});

test('a tube is requested for Lipidomics after reception with who and when, once; the Atlas rows do not change', async () => {
  const tube = await atlasTube();
  const before = await registry();
  await as(db, U.admin);
  const saved = await lipidomics(tube.visit_id);
  expect(saved).toEqual({ requested_for: ['behaviour_atlas', 'lipidomics'], lipidomics_requested_by: U.admin, lipidomics_requested_at: expect.any(String) });
  // Asking again changes nothing: the first who and when stay, the registry keeps its revision, and no audit row is added.
  const audits = async () => { await as(db, null); return Number((await one(`SELECT count(*) AS n FROM admin.audit_event WHERE entity = 'visit' AND entity_id = $1`, [tube.visit_id])).n); };
  const once = await registry();
  const auditedOnce = await audits();
  await as(db, U.operator);
  expect(await lipidomics(tube.visit_id)).toEqual(saved);
  const after = await registry();
  expect(after.revision).toBe(once.revision);
  expect(await audits()).toBe(auditedOnce);
  expect(after.rows).toEqual(before.rows);
  // A visit without an Atlas request or token can be requested too.
  await as(db, U.operator);
  expect(await lipidomics(VISIT_B)).toMatchObject({ requested_for: ['lipidomics'], lipidomics_requested_by: U.operator });
  await as(db, null);
  expect(await one('SELECT tube_token FROM admin.visit WHERE id = $1', [VISIT_B])).toEqual({ tube_token: null });
});

test('at reception, Lipidomics is a third choice: stamped with the receiver, merged with the others', async () => {
  await as(db, U.operator);
  const tube = await receive('P-52', 3, ['lipidomics']);
  await as(db, null);
  expect(await one(`SELECT requested_for, lipidomics_requested_by, lipidomics_requested_at IS NOT NULL AS dated, tube_token FROM admin.visit WHERE id = $1`, [tube.visit_id]))
    .toEqual({ requested_for: ['lipidomics'], lipidomics_requested_by: U.operator, dated: true, tube_token: null });
  // A second reception of the same draw asking for the Atlas adds it; the Lipidomics who and when stay.
  await as(db, U.admin);
  await receive('P-52', 3, ['behaviour_atlas']);
  await as(db, null);
  expect(await one('SELECT requested_for, lipidomics_requested_by FROM admin.visit WHERE id = $1', [tube.visit_id]))
    .toEqual({ requested_for: ['behaviour_atlas', 'lipidomics'], lipidomics_requested_by: U.operator });
  await as(db, U.operator);
  await expect(receive('P-53', 3, ['lipidomics', 'something_else'])).rejects.toThrow(/visit_requested_for_allowed/);
});

test('the Lipidomics who and when are written by the database only, and the request is never removed', async () => {
  await as(db, U.operator);
  const tube = await receive('P-54', 0, ['lipidomics']);
  await as(db, null);
  await expect(db.query('UPDATE admin.visit SET lipidomics_requested_by = $1 WHERE id = $2', [U.admin, tube.visit_id])).rejects.toMatchObject({ code: '428C9' });
  await expect(db.query('UPDATE admin.visit SET lipidomics_requested_at = now() WHERE id = $1', [tube.visit_id])).rejects.toMatchObject({ code: '428C9' });
  await expect(db.query("UPDATE admin.visit SET requested_for = '{}' WHERE id = $1", [tube.visit_id])).rejects.toMatchObject({ code: '55000', message: 'A Lipidomics request is kept: it cannot be removed' });
  await expect(db.query(`INSERT INTO admin.visit(client_id, patient_id, day, lipidomics_requested_at) VALUES ($1, $2, 40, now())`, [C.A, tube.patient_id])).rejects.toMatchObject({ code: '428C9' });
  // Removing the Atlas request keeps the Lipidomics one.
  await as(db, U.operator);
  const both = await receive('P-55', 0, ['behaviour_atlas', 'lipidomics']);
  await db.query('SELECT admin.set_visit_atlas_request($1, false)', [both.visit_id]);
  await as(db, null);
  expect(await one('SELECT requested_for FROM admin.visit WHERE id = $1', [both.visit_id])).toEqual({ requested_for: ['lipidomics'] });
});

test('the functions are SECURITY DEFINER with a pinned search_path', async () => {
  const rows = (await db.query(`SELECT p.proname, p.prosecdef, p.proconfig FROM pg_proc p
     WHERE p.pronamespace = 'admin'::regnamespace AND p.proname IN ('set_visit_atlas_exclusion', 'request_visit_lipidomics') ORDER BY p.proname`)).rows;
  // 0077 (ASTR1): set_visit_atlas_exclusion has a four- and a five-argument form.
  expect(rows).toEqual(['request_visit_lipidomics', 'set_visit_atlas_exclusion', 'set_visit_atlas_exclusion'].map(proname =>
    ({ proname, prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'] })));
});

// Effective privileges (grants, memberships and PUBLIC together), not only the grant rows.
const ROLES = ['authenticated', 'anon', 'service_role', 'public'];
test('effective privileges: authenticated executes the two functions and reads the table; anon, service_role and PUBLIC nothing', async () => {
  const can = async (sql, role, ...args) => (await one(sql, [role, ...args])).ok;
  for (const fn of ['admin.set_visit_atlas_exclusion(uuid, boolean, text, text)', 'admin.request_visit_lipidomics(uuid)']) {
    for (const role of ROLES) {
      expect(await can('SELECT has_function_privilege($1, $2, \'EXECUTE\') AS ok', role, fn), `${fn} ${role}`).toBe(role === 'authenticated');
    }
  }
  // The helpers of 0055 run for nobody but their owner.
  for (const fn of ['admin.ascii_digits(text)', 'admin.clean_note(text)', 'admin.looks_like_record_number(text)']) {
    for (const role of ROLES) expect(await can('SELECT has_function_privilege($1, $2, \'EXECUTE\') AS ok', role, fn), `${fn} ${role}`).toBe(false);
  }
  for (const role of ROLES) {
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
      expect(await can('SELECT has_table_privilege($1, \'admin.visit_atlas_exclusion\', $2) AS ok', role, privilege), `${privilege} ${role}`)
        .toBe(role === 'authenticated' && privilege === 'SELECT');
    }
    for (const privilege of ['INSERT', 'UPDATE', 'REFERENCES']) {
      expect(await can('SELECT has_any_column_privilege($1, \'admin.visit_atlas_exclusion\', $2) AS ok', role, privilege), `column ${privilege} ${role}`).toBe(false);
    }
  }
});
