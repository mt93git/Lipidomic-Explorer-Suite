// 0059_client_publication_checks.sql: the checks between a built workbook and what a client reads (deferred items of
// docs/admin/nexo-client-enable-checklist.md: Review 5, 7 and 9, Quick check 5). Synthetic data only.
// - Review 5: a dataset version built before 0058 (no pseudonyms) is never signed or released.
// - Review 7: one person, one pseudonym: a visit-linked patient carries its samples' own patient terms into allocation.
// - Review 9: signature rows follow the dataset's client visibility and their notes are lab staff's only; a lab file
//   attached to a dataset version reaches the client only after a lab writer confirmed it carries no patient codes.
// - Quick check 5: the server's attestation (admin.record_checked_workbook) rechecks the pseudonyms the workbook used
//   against the client's current patient codes and terms.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, markPrivacy, recordChecked, U, acceptResults } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const sha = (c) => c.repeat(64);
// A version 2 of client A's order (k01), written directly as the migration owner, with its manifest; built, or
// released with two signatures. pseudonymised: its dataset_privacy row (null: none, as a version stored before 0058).
// current: with the server's attestation under the current identifier scan (false: an attestation from before 0059's
// scan, as 0058 recorded it).
// 0073: an accepted results file per order (the seeded batches archived first, so each is a manual import), as the
// operator; returns their ids. record_checked_workbook names the file an order's workbook was built from.
async function acceptFor(orders) {
  await as(db, null);
  await db.query("UPDATE admin.batch SET archived_at = now(), archived_reason = 'synthetic' WHERE archived_at IS NULL");
  await as(db, U.operator);
  const ids = [];
  for (const o of orders) ids.push((await acceptResults(db, o)).id); // 0074: the checked path
  await as(db, null);
  return ids;
}
async function version2({ status = 'built', pseudonymised = null, signed = false, current = true, resultFile = id(405) } = {}) {
  await as(db, null);
  const ds = id(7001);
  await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 2, 'datasets/v2.xlsx', $5, $6, 100, $7, 50)",
    [ds, C.A, id(101), resultFile, sha('c'), sha('d'), sha('e')]);
  if (pseudonymised !== null) await markPrivacy(db, { dataset: ds, pseudonymised, current });
  if (!current) {
    await db.query('INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for) VALUES ($1, $2, 2, $3, $4, $5, $6)',
      [C.A, id(101), sha('c'), sha('d'), sha('e'), U.operator]);
  }
  if (signed || status === 'released') {
    await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role, note) VALUES ($1, $2, $3, $4, 'prepared', 'Synthetic note of the preparer'), ($5, $2, $3, $6, 'approved', 'Synthetic note of the approver')",
      [id(7002), C.A, ds, U.owner, id(7003), U.admin]);
  }
  if (status === 'released') await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
  return ds;
}

describe('Review 5: a version built before client pseudonyms is never signed or released', () => {
  test('sign_dataset and both forms of release_dataset refuse it, telling staff to build a new version first', async () => {
    db = await freshDb();
    const legacy = await version2({ pseudonymised: false });
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [legacy])).rejects.toThrow(/built before client pseudonyms.*Build a new version/);
    // Signatures already on it (an in-flight release): release refuses before anything changes.
    await as(db, null);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, legacy, U.owner, U.admin]);
    await as(db, U.admin);
    await expect(db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [legacy])).rejects.toThrow(/built before client pseudonyms.*Build a new version/);
    await expect(db.query("SELECT admin.release_dataset($1, $2, $3, 100, 'analysis.xlsx', 'companion.xlsx')", [legacy, `${id(7100)}/${sha('d')}`, sha('d')]))
      .rejects.toThrow(/built before client pseudonyms.*Build a new version/);
    await as(db, null);
    expect((await db.query('SELECT status FROM admin.dataset WHERE id = $1', [legacy])).rows).toEqual([{ status: 'built' }]);
  });

  test('a version without a privacy row is refused the same way; a pseudonymised one is signed and released as before', async () => {
    db = await freshDb();
    const none = await version2();
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [none])).rejects.toThrow(/built before client pseudonyms/);
    await as(db, null);
    await markPrivacy(db, { dataset: none, pseudonymised: true });
    await as(db, U.owner);
    await db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [none]);
    await as(db, U.admin);
    await db.query("SELECT admin.sign_dataset($1, 'approved', 'Synthetic note')", [none]);
    await db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [none]);
    await as(db, null);
    expect((await db.query('SELECT status FROM admin.dataset WHERE id = $1', [none])).rows).toEqual([{ status: 'released' }]);
  });
});

describe('Review 1: a version attested before 0059\'s identifier scan is never signed or released', () => {
  test('pseudonymised but checked before the scan: sign and both releases refuse it, telling staff to build a new version; a current check lets it through', async () => {
    db = await freshDb();
    // 0074 (ASTR20): built from the order's accepted results file, which the current check below must name.
    const [rf] = await acceptFor([id(101)]);
    const old = await version2({ pseudonymised: true, current: false, resultFile: rf });
    await as(db, U.owner);
    await expect(db.query("SELECT admin.sign_dataset($1, 'prepared', null)", [old])).rejects.toThrow(/before the current identifier check.*Build a new version/);
    await as(db, null);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'approved')", [C.A, old, U.owner, U.admin]);
    await as(db, U.admin);
    await expect(db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [old])).rejects.toThrow(/before the current identifier check.*Build a new version/);
    await expect(db.query("SELECT admin.release_dataset($1, $2, $3, 100, 'analysis.xlsx', 'companion.xlsx')", [old, `${id(7100)}/${sha('d')}`, sha('d')]))
      .rejects.toThrow(/before the current identifier check.*Build a new version/);
    await as(db, null);
    expect((await db.query('SELECT status FROM admin.dataset WHERE id = $1', [old])).rows).toEqual([{ status: 'built' }]);
    // The Admin server checks these files again (admin.record_checked_workbook records the current scan, and since 0073
    // the order's live accepted results file they were built from): released.
    await recordChecked(db, { user: U.operator, order: id(101), version: 2, sha256: sha('c'), analysis: sha('d'), companion: sha('e') });
    await as(db, U.admin);
    await db.query("SELECT admin.release_dataset($1, 'companion.xlsx')", [old]);
    await as(db, null);
    expect((await db.query('SELECT status FROM admin.dataset WHERE id = $1', [old])).rows).toEqual([{ status: 'released' }]);
  });
});

// assign_client_pseudonyms keeps its signature: a patient's first entry carries its code's person key; every further
// entry of the same patient carries the person key of one of its samples' own patient terms.
const CALL = 'SELECT admin.assign_client_pseudonyms($1, $2::uuid[], $3::text[], $4::text[]) AS map';
let next = 8000;
async function patient(client, code) {
  await as(db, null);
  const pid = id(next++);
  await db.query("INSERT INTO admin.patient(id, client_id, code, created_at) VALUES ($1, $2, $3, '2099-01-01'::timestamptz + make_interval(secs => $4))", [pid, client, code, next]);
  return pid;
}
async function assign(ids, keys, terms = []) {
  await as(db, U.operator);
  try {
    return (await db.query(CALL, [C.A, ids, keys, terms])).rows[0].map;
  } finally { await as(db, null); }
}
const rows = async () => (await as(db, null), (await db.query('SELECT patient_id, term_key, pseudonym FROM admin.client_pseudonym WHERE client_id = $1 ORDER BY number', [C.A])).rows);

describe('Review 7: one person never gets two pseudonyms', () => {
  test('the term was numbered first (a term-only order); a visit then links its sample to a patient with another code: the patient reuses the number', async () => {
    db = await freshDb();
    // Seed: PX-01 (patient SYN-001), PX-02 (term patient:7). A term-only order gives "P-31" PX-03.
    expect(await assign([], [], ['patient:31'])).toEqual({ 'term:patient:31': 'PX-03' });
    const yale = await patient(C.A, 'Yale-012');
    // The next build: the same sample now has a visit of Yale-012; its own term is still P-31.
    expect(await assign([yale, yale], ['yale-012', 'patient:31'])).toEqual({ [`patient:${yale}`]: 'PX-03' });
    expect((await rows()).slice(2)).toEqual([{ patient_id: yale, term_key: 'patient:31', pseudonym: 'PX-03' }]);
    // Asked again (in any order, the term alone too): the same one.
    expect(await assign([yale, yale], ['yale-012', 'patient:31'], ['patient:31'])).toEqual({ [`patient:${yale}`]: 'PX-03', 'term:patient:31': 'PX-03' });
  });

  test('a patient numbered without the term and the term numbered on its own: the build is refused, nothing changes', async () => {
    db = await freshDb();
    const yale = await patient(C.A, 'Yale-013');
    expect(await assign([yale], ['yale-013'])).toEqual({ [`patient:${yale}`]: 'PX-03' });
    expect(await assign([], [], ['patient:44'])).toEqual({ 'term:patient:44': 'PX-04' });
    const before = await rows();
    await expect(assign([yale, yale], ['yale-013', 'patient:44'])).rejects.toThrow(/two pseudonyms.*PX-03.*PX-04/);
    expect(await rows()).toEqual(before);
    // Nor a new patient whose sample carries a term that is already another patient's (P-50's code key).
    const p50 = await patient(C.A, 'P-50');
    expect(await assign([p50], ['patient:50'])).toEqual({ [`patient:${p50}`]: 'PX-05' });
    const linked = await rows();
    const other = await patient(C.A, 'Yale-099');
    await expect(assign([other, other], ['yale-099', 'patient:50'])).rejects.toThrow(/two pseudonyms.*another person/);
    expect(await rows()).toEqual(linked);
  });

  test('the code key and the sample term both already numbered apart, the patient new: refused; one entry per patient works as in 0058', async () => {
    db = await freshDb();
    expect(await assign([], [], ['yale-020', 'patient:20'])).toEqual({ 'term:yale-020': 'PX-03', 'term:patient:20': 'PX-04' });
    const yale = await patient(C.A, 'Yale-020');
    await expect(assign([yale, yale], ['yale-020', 'patient:20'])).rejects.toThrow(/two pseudonyms/);
    // Without the sample's term (as 0058's callers ask): the code key links, as before.
    expect(await assign([yale], ['yale-020'])).toEqual({ [`patient:${yale}`]: 'PX-03' });
  });

  test('one call: a visit-linked sample and an unlinked sample with the same unnumbered term share the patient\'s number', async () => {
    db = await freshDb();
    const yale = await patient(C.A, 'Yale-030');
    expect(await assign([yale, yale], ['yale-030', 'patient:31'], ['patient:31'])).toEqual({ [`patient:${yale}`]: 'PX-03', 'term:patient:31': 'PX-03' });
    expect((await rows()).slice(2)).toEqual([{ patient_id: yale, term_key: 'patient:31', pseudonym: 'PX-03' }]);
    // A later build with only the unlinked sample: the same number.
    expect(await assign([], [], ['patient:31'])).toEqual({ 'term:patient:31': 'PX-03' });
  });

  test('conflicting associations in one call refuse the whole call, nothing numbered', async () => {
    db = await freshDb();
    // Two patients, each with a sample the client wrote as the same unnumbered term.
    const a = await patient(C.A, 'Yale-040');
    const b = await patient(C.A, 'Yale-041');
    const before = await rows();
    await expect(assign([a, b, a, b], ['yale-040', 'yale-041', 'patient:60', 'patient:60'], ['patient:60'])).rejects.toThrow(/two pseudonyms|another person/);
    expect(await rows()).toEqual(before);
    // A patient already numbered under its code: its sample's unnumbered term is also on an unlinked sample, and its
    // number cannot take a second key: refused rather than numbering the term apart.
    const c = await patient(C.A, 'Yale-042');
    expect(await assign([c], ['yale-042'])).toEqual({ [`patient:${c}`]: 'PX-03' });
    const numbered = await rows();
    await expect(assign([c, c], ['yale-042', 'patient:61'], ['patient:61'])).rejects.toThrow(/two pseudonyms.*PX-03.*patient:61/);
    expect(await rows()).toEqual(numbered);
  });
});

describe('Quick check 5: the attestation rechecks the pseudonyms against the current codes and terms', () => {
  // 0081: the current form, an order's with its (here empty) samples and decisions and the catalogue contract.
  const RECORD = "SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, CASE WHEN $2::uuid IS NULL THEN NULL ELSE '[]'::jsonb END, CASE WHEN $2::uuid IS NULL THEN NULL ELSE '[]'::jsonb END, 1) AS id";
  async function asService() {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    await db.exec('SET ROLE service_role');
  }
  test('a patient code or patient term added since the build that spells a pseudonym of the workbook refuses the record, with the lab message', async () => {
    db = await freshDb();
    const [fa, fb] = await acceptFor([id(101), id(201)]);
    await asService();
    await expect(db.query(RECORD, [U.operator, id(101), null, 2, sha('c'), sha('d'), sha('e'), ['PX-01', 'PX-02'], fa])).resolves.toBeTruthy();
    // Intake (never refused) records a code and a term that spell PX-02 and PX-03.
    await as(db, null);
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P.X 002')", [C.A]);
    await db.query("UPDATE admin.sample SET patient_term = 'px3' WHERE id = $1", [id(104)]);
    await asService();
    await expect(db.query(RECORD, [U.operator, id(101), null, 3, sha('c'), sha('d'), sha('e'), ['PX-01', 'PX-02', 'PX-03'], fa]))
      .rejects.toThrow(/PX-02 and PX-03 are how this client also writes a patient code or patient term of its own \(P\.X 002, px3\): the client could take one person for another/);
    await expect(db.query(RECORD, [U.operator, null, id(115), 2, sha('f'), null, null, ['PX-02'], null])).rejects.toThrow(/PX-02 is how this client/);
    // Another client's codes are not this client's: client B records PX-02.
    await expect(db.query(RECORD, [U.operator, id(201), null, 2, sha('c'), sha('d'), sha('e'), ['PX-02'], fb])).resolves.toBeTruthy();
    // The pseudonyms are required (an empty list: a workbook without people); the old seven-argument form is gone.
    await expect(db.query(RECORD, [U.operator, id(101), null, 4, sha('c'), sha('d'), sha('e'), null, fa])).rejects.toThrow(/pseudonyms/);
    await expect(db.query(RECORD, [U.operator, id(101), null, 4, sha('c'), sha('d'), sha('e'), [], fa])).resolves.toBeTruthy();
    await db.exec('RESET ROLE');
    const forms = (await db.query("SELECT pronargs, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service FROM pg_proc p WHERE proname = 'record_checked_workbook' AND pronamespace = 'admin'::regnamespace")).rows;
    expect(forms).toEqual([{ pronargs: 12, auth: false, service: true }]); // 0073: plus the results file; 0080: plus the QC exclusions; 0081: samples and contract
  });
});

describe('Review 9: signatures and lab files follow what the client may see', () => {
  const signatures = async (user, ds) => {
    await as(db, user);
    try { return (await db.query('SELECT id, role FROM admin.signature WHERE dataset_id = $1 ORDER BY id', [ds])).rows; } finally { await as(db, null); }
  };
  test('a client member reads signature rows of released, pseudonymised versions of its client only, never their notes', async () => {
    db = await freshDb();
    // The seeded release of client A (k09, pseudonymised): the client keeps its two signatures (its order timeline).
    expect(await signatures(U.aView, id(109))).toHaveLength(2);
    expect(await signatures(U.bReq, id(109))).toEqual([]);
    // A legacy released version and a signed version still being built: no signature row for the client; staff see them.
    const legacy = await version2({ status: 'released', pseudonymised: false });
    expect(await signatures(U.aView, legacy)).toEqual([]);
    expect(await signatures(U.aAdmin, legacy)).toEqual([]);
    expect(await signatures(U.operator, legacy)).toHaveLength(2);
    // Free-text notes: no client member reads them, on any version; staff read them through admin.signature_notes.
    for (const u of [U.aView, U.aAdmin, U.owner]) {
      await as(db, u);
      await expect(db.query('SELECT note FROM admin.signature WHERE dataset_id = $1', [id(109)]), u).rejects.toThrow(/permission denied/);
    }
    await as(db, U.operator);
    expect((await db.query('SELECT id, note, archived_reason FROM admin.signature_notes($1::uuid[]) ORDER BY id', [[legacy]])).rows)
      .toEqual([{ id: id(7002), note: 'Synthetic note of the preparer', archived_reason: null }, { id: id(7003), note: 'Synthetic note of the approver', archived_reason: null }]);
    for (const u of [U.aAdmin, U.member]) {
      await as(db, u);
      await expect(db.query('SELECT * FROM admin.signature_notes($1::uuid[])', [[legacy]]), u).rejects.toThrow(/lab staff/);
    }
    await as(db, U.aView);
    expect((await db.query('SELECT user_id, signed_at, archived_at FROM admin.signature WHERE dataset_id = $1', [id(109)])).rows).toHaveLength(2);
  });

  test('a retracted signature\'s reason is lab staff\'s only, like its note: column privilege, read through admin.signature_notes', async () => {
    db = await freshDb();
    const ds = await version2({ pseudonymised: true, signed: true });
    await as(db, U.owner); // the owner retracts their own signature (0006: UPDATE of archived_at / archived_reason)
    await db.query("UPDATE admin.signature SET archived_at = now(), archived_reason = 'Synthetic retraction reason' WHERE id = $1", [id(7002)]);
    await as(db, null);
    // The owner signs again (a new signature), and the version is released.
    await db.query("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared')", [id(7004), C.A, ds, U.owner]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [ds]);
    for (const u of [U.aView, U.aAdmin, U.owner]) {
      await as(db, u);
      await expect(db.query('SELECT archived_reason FROM admin.signature WHERE dataset_id = $1', [ds]), u).rejects.toThrow(/permission denied/);
    }
    await as(db, U.aView); // the client keeps the timeline: who signed, when, and that one signature was retracted
    expect((await db.query('SELECT id, archived_at IS NOT NULL AS retracted FROM admin.signature WHERE dataset_id = $1 ORDER BY id', [ds])).rows)
      .toEqual([{ id: id(7002), retracted: true }, { id: id(7003), retracted: false }, { id: id(7004), retracted: false }]);
    await as(db, U.operator);
    expect((await db.query('SELECT id, note, archived_reason FROM admin.signature_notes($1::uuid[]) ORDER BY id', [[ds]])).rows).toEqual([
      { id: id(7002), note: 'Synthetic note of the preparer', archived_reason: 'Synthetic retraction reason' },
      { id: id(7003), note: 'Synthetic note of the approver', archived_reason: null },
    ]);
    await as(db, null);
  });

  test('the file confirmation covers patient codes and the client\'s patient terms', async () => {
    db = await freshDb();
    await as(db, U.member);
    await expect(db.query('SELECT admin.confirm_deliverable($1)', [id(113)])).rejects.toThrow(/carries no patient codes or patient terms/);
    await as(db, null);
    expect((await db.query("SELECT col_description('admin.deliverable'::regclass, a.attnum) AS d FROM pg_attribute a WHERE a.attrelid = 'admin.deliverable'::regclass AND a.attname = 'confirmed_at'")).rows[0].d)
      .toMatch(/no patient codes or patient names\/terms used by the client/);
  });

  const clientFiles = async (user) => {
    await as(db, user);
    try {
      return {
        rows: (await db.query('SELECT id FROM admin.deliverable ORDER BY id')).rows.map((r) => r.id),
        objects: (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' AND name LIKE '%/deliverables/%' ORDER BY name")).rows.map((r) => r.name),
      };
    } finally { await as(db, null); }
  };
  test('a file attached to a dataset version needs a lab writer\'s own confirmation; an order file keeps today\'s rule', async () => {
    db = await freshDb();
    await as(db, null);
    // A new lab file on client A's pseudonymised release (k09), shown to the client but not confirmed; and an order file.
    const attached = (await db.query("INSERT INTO admin.deliverable(client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by) VALUES ($1, $2, $3, 'Figure set', 'figure', 'fig.png', 'image/png', 10, $4, $5, true, $6) RETURNING id",
      [C.A, id(101), id(109), sha('5'), `${C.A}/ORD001/deliverables/${sha('5')}/fig.png`, U.operator])).rows[0].id;
    const orderFile = (await db.query("INSERT INTO admin.deliverable(client_id, order_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by) VALUES ($1, $2, 'Quote', 'other', 'quote.pdf', 'application/pdf', 10, $3, $4, true, $5) RETURNING id",
      [C.A, id(101), sha('6'), `${C.A}/ORD001/deliverables/${sha('6')}/quote.pdf`, U.operator])).rows[0].id;
    for (const [path] of [[`${C.A}/ORD001/deliverables/${sha('5')}/fig.png`], [`${C.A}/ORD001/deliverables/${sha('6')}/quote.pdf`]]) {
      await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}'::jsonb)", [path]);
    }
    let seen = await clientFiles(U.aView);
    expect(seen.rows).toContain(orderFile);
    expect(seen.rows).not.toContain(attached);
    expect(seen.objects.some((n) => n.endsWith('/fig.png'))).toBe(false);
    // 0063: a client reads no Storage object directly; the download route serves the rows it may read.
    expect(seen.objects).toEqual([]);
    // Only a lab writer confirms, through the function; a client, a lab member or a direct UPDATE cannot.
    for (const u of [U.aAdmin, U.member]) {
      await as(db, u);
      await expect(db.query('SELECT admin.confirm_deliverable($1)', [attached]), u).rejects.toThrow(/permission|lab writer|only lab/i);
    }
    await as(db, U.operator);
    await expect(db.query('UPDATE admin.deliverable SET confirmed_at = now(), confirmed_by = $2 WHERE id = $1', [attached, U.operator])).rejects.toThrow(/permission denied/);
    await expect(db.query('SELECT admin.confirm_deliverable($1)', [orderFile])).rejects.toThrow(/attached to a dataset version/);
    await db.query('SELECT admin.confirm_deliverable($1)', [attached]);
    await db.query('SELECT admin.confirm_deliverable($1)', [attached]); // once is enough; again changes nothing
    await as(db, null);
    expect((await db.query('SELECT confirmed_by FROM admin.deliverable WHERE id = $1', [attached])).rows).toEqual([{ confirmed_by: U.operator }]);
    await expect(db.query('UPDATE admin.deliverable SET confirmed_at = NULL, confirmed_by = NULL WHERE id = $1', [attached])).rejects.toThrow(/never change|confirmed/);
    seen = await clientFiles(U.aView);
    expect(seen.rows).toContain(attached);
    expect(seen.objects).toEqual([]); // 0063: the row is enough, the route serves its bytes
    // Confirmed but on a version without pseudonyms: still nothing for the client.
    const legacy = await version2({ status: 'released', pseudonymised: false });
    const onLegacy = (await db.query("INSERT INTO admin.deliverable(client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by, confirmed_by, confirmed_at) VALUES ($1, $2, $3, 'Old table', 'table', 'old.csv', 'text/csv', 10, $4, $5, true, $6, $6, now()) RETURNING id",
      [C.A, id(101), legacy, sha('7'), `${C.A}/ORD001/deliverables/${sha('7')}/old.csv`, U.operator])).rows[0].id;
    expect((await clientFiles(U.aView)).rows).not.toContain(onLegacy);
  });
});

describe('0059 is replay-safe', () => {
  test('applied twice: no error, confirmations, pseudonyms and grants unchanged', async () => {
    db = await freshDb();
    await as(db, U.operator);
    await db.query('SELECT admin.assign_client_pseudonyms($1, $2::uuid[], $3::text[], $4::text[])', [C.A, [], [], ['patient:31']]);
    await as(db, null);
    const snapshot = async () => (await db.query(`SELECT (SELECT json_agg(x ORDER BY x.number) FROM admin.client_pseudonym x) AS p,
      (SELECT json_agg(json_build_object('id', d.id, 'by', d.confirmed_by) ORDER BY d.id) FROM admin.deliverable d) AS d,
      has_column_privilege('authenticated', 'admin.signature', 'note', 'SELECT') AS note`)).rows[0];
    const before = await snapshot();
    await applyMigrations(db, '0059');
    expect(await snapshot()).toEqual(before);
    expect(before.note).toBe(false);
  });
});
