// 0054: a comment on a tube, in its own lab-only table (admin.visit_comment), written only by admin.set_visit_comment
// for the roles that receive tubes. Synthetic data only.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { as, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 30_000 });
let db;
beforeEach(async () => { db = await freshDb(); });
afterEach(async () => { await db?.close(); db = undefined; });

const VISIT_A = id(117); // client A's seeded visit, no comment
const VISIT_B = id(217); // client B's, seeded with one comment (helpers.js)
const comment = (visit, text) => db.query('SELECT admin.set_visit_comment($1, $2) AS saved', [visit, text]).then(r => r.rows[0].saved);
const stored = async (visit) => {
  await as(db, null);
  return (await db.query('SELECT comment, comment_by, comment_at IS NOT NULL AS dated FROM admin.visit_comment WHERE visit_id = $1', [visit])).rows[0];
};
const MRN = 'A comment must not contain a medical record number';

test('a lab writer saves a trimmed comment with who and when, and the answer says what was stored', async () => {
  await as(db, U.operator);
  const saved = await comment(VISIT_A, '  Slightly haemolysed on arrival  ');
  expect(saved).toEqual({ comment: 'Slightly haemolysed on arrival', comment_by: U.operator, comment_at: expect.any(String) });
  expect(await stored(VISIT_A)).toEqual({ comment: 'Slightly haemolysed on arrival', comment_by: U.operator, dated: true });
  await as(db, U.admin);
  await comment(VISIT_A, 'Second look: fine');
  expect(await stored(VISIT_A)).toEqual({ comment: 'Second look: fine', comment_by: U.admin, dated: true });
});

test('an empty comment clears the text, the author and the time', async () => {
  await as(db, U.operator);
  await comment(VISIT_A, 'Cap loose');
  expect(await comment(VISIT_A, '   ')).toEqual({ comment: null, comment_by: null, comment_at: null });
  expect(await stored(VISIT_A)).toMatchObject({ comment: null, comment_by: null, dated: false });
});

test('admin.visit gets no comment column: the comment lives only in admin.visit_comment', async () => {
  const columns = (await db.query(`SELECT column_name FROM information_schema.columns
     WHERE table_schema = 'admin' AND table_name = 'visit' AND column_name LIKE 'comment%'`)).rows;
  expect(columns).toEqual([]);
});

test('refuses more than 280 characters and a record-number-like text, without repeating it', async () => {
  await as(db, U.operator);
  await expect(comment(VISIT_A, 'x'.repeat(281))).rejects.toMatchObject({ code: '22023', message: 'A comment is 280 characters at most' });
  for (const text of ['MRN 1234567', 'chart 123-45-67']) {
    await expect(comment(VISIT_A, text)).rejects.toMatchObject({ code: '22023', message: MRN, detail: undefined });
  }
  expect(await comment(VISIT_A, 'y'.repeat(280))).toMatchObject({ comment: 'y'.repeat(280) });
});

// The browser counts any decimal digit (NFKC, \p{Nd}); the database refuses the same run written in full-width,
// Arabic-Indic, Devanagari, Bengali or mathematical digits. admin.looks_like_mrn itself is unchanged.
test('refuses a record-number-like run written in full-width or other Unicode digits', async () => {
  const runs = ['ref １２３４５６７', 'chart １２３-４５-６７', '٠١٢٣٤٥٦ arrived', '۱۲۳۴۵۶۷', 'id १२३४५६७', '১২৩৪৫৬৭', '𝟏𝟐𝟑𝟒𝟓𝟔𝟕', 'mixed 12３４٥६7'];
  await as(db, U.operator);
  for (const text of runs) {
    await expect(comment(VISIT_A, text), text).rejects.toMatchObject({ code: '22023', message: MRN, detail: undefined });
  }
  expect(await stored(VISIT_A)).toBeUndefined();
  await as(db, U.operator);
  // Six digits of any script, or a short number, are not a record number.
  expect(await comment(VISIT_A, 'Box ١٢ slot ３, run ９８７６５４')).toMatchObject({ comment: 'Box ١٢ slot ３, run ９８７６５４' });
  await as(db, null);
  expect((await db.query("SELECT admin.looks_like_mrn('１２３４５６７') AS full, admin.looks_like_mrn('1234567') AS ascii")).rows[0]).toEqual({ full: false, ascii: true });
});

test('the table refuses a direct write of a long, untrimmed or authorless comment, even by the owner', async () => {
  await as(db, null);
  const write = (text, dated = true) => db.query('INSERT INTO admin.visit_comment(visit_id, comment, comment_at) VALUES ($1, $2, CASE WHEN $3 THEN now() END)', [VISIT_A, text, dated]);
  await expect(write('x'.repeat(281))).rejects.toThrow(/visit_comment_text/);
  await expect(write(' padded')).rejects.toThrow(/visit_comment_text/);
  await expect(write('no time', false)).rejects.toThrow(/visit_comment_written/);
});

test('only lab writers comment: client members and a lab member are refused, and nobody writes the table directly', async () => {
  for (const user of [U.member, U.aAdmin, U.aReq, U.aView]) {
    await as(db, user);
    await expect(comment(VISIT_A, 'Not mine to write')).rejects.toMatchObject({ code: '42501' });
  }
  for (const user of [U.owner, U.operator, U.aAdmin]) {
    await as(db, user);
    await expect(db.query("INSERT INTO admin.visit_comment(visit_id, comment, comment_at) VALUES ($1, 'direct', now())", [VISIT_A])).rejects.toMatchObject({ code: '42501' });
    await expect(db.query("UPDATE admin.visit_comment SET comment = 'direct' WHERE visit_id = $1", [VISIT_B])).rejects.toMatchObject({ code: '42501' });
    await expect(db.query('DELETE FROM admin.visit_comment WHERE visit_id = $1', [VISIT_B])).rejects.toMatchObject({ code: '42501' });
  }
  expect(await stored(VISIT_A)).toBeUndefined();
});

test('an unknown or archived visit is refused', async () => {
  await as(db, U.operator);
  await expect(comment(id(999), 'Nowhere')).rejects.toMatchObject({ code: 'P0002' });
  await as(db, null);
  await db.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [VISIT_B]);
  await as(db, U.operator);
  await expect(comment(VISIT_B, 'Too late')).rejects.toMatchObject({ code: '55000', message: 'This tube is archived: its comment cannot change' });
});

test('the comment is lab-only: lab staff read it, no member of the owning client (nor another client, nor a lab member) does', async () => {
  await as(db, U.operator);
  await comment(VISIT_A, 'Arrived warm');
  for (const user of [U.owner, U.admin, U.operator]) {
    await as(db, user);
    expect((await db.query('SELECT comment FROM admin.visit_comment WHERE visit_id = $1', [VISIT_A])).rows, user).toEqual([{ comment: 'Arrived warm' }]);
  }
  for (const user of [U.aAdmin, U.aReq, U.aView, U.both, U.bReq, U.member]) {
    await as(db, user);
    // The member of client A still reads the visit itself, never its comment.
    if ([U.aAdmin, U.aReq, U.aView, U.both].includes(user)) expect((await db.query('SELECT id FROM admin.visit WHERE id = $1', [VISIT_A])).rows, user).toHaveLength(1);
    expect((await db.query('SELECT * FROM admin.visit_comment')).rows, user).toEqual([]);
  }
  await as(db, null);
  const [policy] = (await db.query(`SELECT cmd, roles::text[] AS roles, qual FROM pg_policies WHERE schemaname = 'admin' AND tablename = 'visit_comment'`)).rows;
  expect(policy).toEqual({ cmd: 'SELECT', roles: ['authenticated'], qual: 'admin.is_lab_staff(auth.uid())' });
  expect((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'admin.visit_comment'::regclass")).rows[0].relrowsecurity).toBe(true);
});

test('the audit trigger is not on the new table, and the audit trail records no comment text', async () => {
  const triggers = (await db.query("SELECT tgname FROM pg_trigger WHERE tgrelid = 'admin.visit_comment'::regclass AND NOT tgisinternal ORDER BY 1")).rows.map(r => r.tgname);
  expect(triggers).not.toContain('zz_audit');
  await as(db, U.operator);
  await comment(VISIT_A, 'Audit must not keep this');
  await comment(VISIT_A, 'Nor this one');
  await comment(VISIT_A, '');
  await as(db, null);
  const leaks = (await db.query(`SELECT entity FROM admin.audit_event
     WHERE coalesce(before::text, '') || coalesce(after::text, '') ~ '(Audit must not keep this|Nor this one)'`)).rows;
  expect(leaks).toEqual([]);
});

test('the function is SECURITY DEFINER with a pinned search_path, for authenticated only', async () => {
  const [fn] = (await db.query(`SELECT p.prosecdef, p.proconfig, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon FROM pg_proc p
     WHERE p.pronamespace = 'admin'::regnamespace AND p.proname = 'set_visit_comment'`)).rows;
  expect(fn).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, admin, pg_temp'], app: true, anon: false });
});
