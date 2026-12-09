// 0058_client_pseudonym.sql: the pseudonym each person carries in every published workbook of its client (order
// datasets and study workbooks; project owner's decisions 2026-12-05, "Seudónimo y día" and "Sí, también pedidos"):
// PX-01, PX-02 ... PX-99, PX-100, numbered per client, stable forever, never reused. A person is the lab's admin.patient when
// the sample has a visit, otherwise the client's own patient term, normalised by the app (lib/sample-label.ts
// personKey) before it gets here. Read by lab staff only, written only by admin.assign_client_pseudonyms (the build
// paths). Synthetic data only.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { as, C, freshDb, id, U } from './helpers.js';

vi.setConfig({ testTimeout: 60_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const STAFF = [U.owner, U.admin, U.operator];
const CLIENT_USERS = [U.aAdmin, U.aReq, U.aView, U.bReq, U.both];
// One JSON value, the whole map: {"patient:<id>": "PX-01", "term:<key>": "PX-02"} (a set of rows would be cut at PostgREST's
// max-rows, 1000).
// The patients come with their codes' person keys (lib/sample-label.ts personKey; null: none), so a term and a patient
// that are one person share one pseudonym.
const CALL = 'SELECT admin.assign_client_pseudonyms($1, $2::uuid[], $3::text[], $4::text[]) AS map';
const call = (client, ids, terms, keys = ids?.map(() => null) ?? null) => db.query(CALL, [client, ids, keys, terms]);

// Patients of a client registered in this order (created_at one second apart), as the migration owner.
let next = 5000;
async function patients(client, codes) {
  await as(db, null);
  const out = [];
  for (const code of codes) {
    const pid = id(next++);
    await db.query("INSERT INTO admin.patient(id, client_id, code, created_at) VALUES ($1, $2, $3, '2099-01-01'::timestamptz + make_interval(secs => $4))", [pid, client, code, next]);
    out.push(pid);
  }
  return out;
}
// patient id or term key → pseudonym, as the build paths read the answer.
async function assign(user, client, ids = [], terms = [], keys = ids.map(() => null)) {
  await as(db, user);
  const rows = (await call(client, ids, terms, keys)).rows;
  await as(db, null);
  expect(rows).toHaveLength(1);
  return Object.fromEntries(Object.entries(rows[0].map).map(([person, pseudonym]) => [person.startsWith('patient:') ? person.slice(8) : person, pseudonym]));
}
async function table(client) {
  await as(db, null);
  return (await db.query('SELECT patient_id, term_key, number, pseudonym FROM admin.client_pseudonym WHERE client_id = $1 ORDER BY number', [client])).rows;
}

describe('0058: client pseudonyms', () => {
  test('one number per person of the client: patients in registration order, then terms as given; stable; per client', async () => {
    db = await freshDb();
    // The seed gave client A's patient SYN-001 (k16) PX-01 and client A's term "patient:7" PX-02 (helpers.js).
    expect((await table(C.A)).map((r) => r.pseudonym)).toEqual(['PX-01', 'PX-02']);
    const [p1, p2, p3] = await patients(C.A, ['P-31', 'Yale-012', 'P-3']);
    // An order build: two patients (samples with a visit) and two of the client's own terms (samples without one).
    expect(await assign(U.operator, C.A, [p2, p1], ['patient:44', 'mouse a'])).toEqual({
      [p1]: 'PX-03', [p2]: 'PX-04', 'term:patient:44': 'PX-05', 'term:mouse a': 'PX-06',
    });
    // A later build (another order, or a study workbook: patients only) gets the same ones, asked in any order, with
    // repeats; the seeded ones keep theirs; a new one gets the next number.
    expect(await assign(U.admin, C.A, [p3, p2, p1, p2, id(116)], ['mouse a', 'patient:7', 'mouse a'])).toEqual({
      [id(116)]: 'PX-01', 'term:patient:7': 'PX-02', [p1]: 'PX-03', [p2]: 'PX-04', 'term:mouse a': 'PX-06', [p3]: 'PX-07',
    });
    expect(await assign(U.owner, C.A, [p2])).toEqual({ [p2]: 'PX-04' });
    expect(await assign(U.owner, C.A, [], [])).toEqual({});
    expect((await table(C.A)).slice(2)).toEqual([
      { patient_id: p1, term_key: null, number: 3, pseudonym: 'PX-03' }, { patient_id: p2, term_key: null, number: 4, pseudonym: 'PX-04' },
      { patient_id: null, term_key: 'patient:44', number: 5, pseudonym: 'PX-05' }, { patient_id: null, term_key: 'mouse a', number: 6, pseudonym: 'PX-06' },
      { patient_id: p3, term_key: null, number: 7, pseudonym: 'PX-07' },
    ]);
    // Client B numbers its own people from its own PX-01, PX-02 (seeded): the same term is another person there.
    const [b1] = await patients(C.B, ['P-31']);
    expect(await assign(U.operator, C.B, [b1], ['mouse a'])).toEqual({ [b1]: 'PX-03', 'term:mouse a': 'PX-04' });
    // Audited, with the client (the audit trail is lab staff's only, 0004).
    const audit = (await db.query("SELECT client_id, actor FROM admin.audit_event WHERE entity = 'client_pseudonym' AND actor IS NOT NULL ORDER BY id")).rows;
    expect(audit.map((r) => r.client_id)).toEqual([C.A, C.A, C.A, C.A, C.A, C.B, C.B]);
    expect(audit[0].actor).toBe(U.operator);
  });

  test('two digits up to PX-99, then three: PX-100; a number is never reused or changed; exactly one key per row', async () => {
    db = await freshDb();
    const terms = Array.from({ length: 101 }, (_, i) => `syn-p-${i + 1}`);
    const got = await assign(U.operator, C.B, [], terms.slice(0, 97)); // after B's seeded PX-01 and PX-02
    expect([got['term:syn-p-1'], got['term:syn-p-7'], got['term:syn-p-8'], got['term:syn-p-97']]).toEqual(['PX-03', 'PX-09', 'PX-10', 'PX-99']);
    expect(await assign(U.operator, C.B, [], terms.slice(97, 99))).toEqual({ 'term:syn-p-98': 'PX-100', 'term:syn-p-99': 'PX-101' });
    // Nobody changes or removes a row: not the app role (no privilege), not the migration owner (the triggers).
    for (const u of [U.owner, U.operator]) {
      await as(db, u);
      await expect(db.query('UPDATE admin.client_pseudonym SET number = 500 WHERE client_id = $1', [C.B])).rejects.toThrow(/permission denied/);
      await expect(db.query('DELETE FROM admin.client_pseudonym WHERE client_id = $1', [C.B])).rejects.toThrow(/permission denied/);
      await expect(db.query("INSERT INTO admin.client_pseudonym(client_id, term_key, number) VALUES ($1, 'syn-x', 900)", [C.B])).rejects.toThrow(/permission denied/);
    }
    await as(db, null);
    await expect(db.query('UPDATE admin.client_pseudonym SET number = 500 WHERE client_id = $1 AND number = 3', [C.B])).rejects.toThrow(/never changes/);
    await expect(db.query('DELETE FROM admin.client_pseudonym WHERE client_id = $1', [C.B])).rejects.toThrow(/not allowed/);
    const insert = (key, patient, number, client = C.B) => db.query('INSERT INTO admin.client_pseudonym(client_id, patient_id, term_key, number) VALUES ($1, $2, $3, $4)', [client, patient, key, number]);
    // The uniques, per client: one row per term, per patient, per number.
    await expect(insert('syn-p-1', null, 300)).rejects.toThrow(/duplicate key/);
    await expect(insert(null, id(216), 301)).rejects.toThrow(/duplicate key/);
    await expect(insert('syn-new', null, 3)).rejects.toThrow(/duplicate key/);
    await expect(insert('syn-p-1', null, 3, C.A)).resolves.toBeTruthy(); // another client: its own numbers and terms
    // At least one key: a patient, a term, or both (one person, linked); never neither; a term key is trimmed, not empty.
    const [b1, b2] = await patients(C.B, ['SYN-B9', 'SYN-B10']);
    await expect(insert('syn-both', b2, 400)).resolves.toBeTruthy();
    await expect(insert(null, null, 401)).rejects.toThrow(/check constraint/);
    await expect(insert(' syn-pad', null, 402)).rejects.toThrow(/check constraint/);
    await expect(insert('', null, 403)).rejects.toThrow(/check constraint/);
    // A patient of another client is refused by its foreign key.
    await expect(insert(null, id(116), 404)).rejects.toThrow(/foreign key/);
    // A link only fills the missing key once; nothing else of a row ever changes.
    await expect(db.query("UPDATE admin.client_pseudonym SET term_key = 'syn-other' WHERE client_id = $1 AND number = 400", [C.B])).rejects.toThrow(/never changes/);
    await expect(db.query('UPDATE admin.client_pseudonym SET patient_id = $2 WHERE client_id = $1 AND number = 400', [C.B, b1])).rejects.toThrow(/never changes/);
    // After a hand-written PX-407, the function continues at PX-408 (the highest number + 1).
    await insert('syn-hand', null, 407);
    expect(await assign(U.operator, C.B, [b1])).toEqual({ [b1]: 'PX-408' });
  });

  test('refusals: only lab writers; the client must exist and be live; patients must be the client\'s; keys well formed', async () => {
    db = await freshDb();
    const [mine] = await patients(C.A, ['SYN-A1']);
    const [theirs] = await patients(C.B, ['SYN-B1']);
    for (const u of [...CLIENT_USERS, U.member]) {
      await as(db, u);
      await expect(call(C.A, [mine], ['syn-a']), u).rejects.toThrow(/only lab staff/);
    }
    await as(db, U.operator);
    await expect(call(id(9999), [mine], [])).rejects.toThrow(/client .* not found/);
    await expect(call(C.A, [mine, theirs], [])).rejects.toThrow(/not a patient of this client/);
    await expect(call(C.A, [id(9998)], [])).rejects.toThrow(/not a patient of this client/);
    await expect(call(C.A, [mine, null], [])).rejects.toThrow(/patient ids/);
    await expect(call(C.A, null, [])).rejects.toThrow(/patient ids/);
    for (const bad of [[null], [''], ['  '], [' syn-a'], ['x'.repeat(201)]]) {
      await expect(call(C.A, [], bad), JSON.stringify(bad)).rejects.toThrow(/term keys/);
    }
    await expect(call(C.A, [], null)).rejects.toThrow(/term keys/);
    expect((await table(C.A)).map((r) => r.pseudonym)).toEqual(['PX-01', 'PX-02']);
    // An archived client takes no new pseudonym.
    await db.query("UPDATE admin.client SET archived_at = now(), archived_reason = 'Synthetic archive' WHERE id = $1", [C.A]);
    await as(db, U.operator);
    await expect(call(C.A, [mine], [])).rejects.toThrow(/archived/);
  });

  test('the whole map in one JSON value, however many people: 1,500 terms in one call answer one row', async () => {
    db = await freshDb();
    const terms = Array.from({ length: 1500 }, (_, i) => `syn-many-${i + 1}`);
    await as(db, U.operator);
    const rows = (await call(C.A, [], terms)).rows;
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].map)).toHaveLength(1500);
    expect([rows[0].map['term:syn-many-1'], rows[0].map['term:syn-many-1500']]).toEqual(['PX-03', 'PX-1502']);
    await as(db, null);
    const result = (await db.query("SELECT pg_get_function_result('admin.assign_client_pseudonyms(uuid, uuid[], text[], text[])'::regprocedure) AS r")).rows[0].r;
    expect(result).toBe('jsonb');
  });

  test('never gives a pseudonym that a patient code or a patient term of the client already spells: that number is skipped', async () => {
    db = await freshDb();
    // Client A has PX-01 and PX-02 (seed). A patient registered as "PX-03", a sample whose PatientTerm is "px-4" and one
    // "PX 006": a new person gets PX-05, then PX-07; client B's code "PX05" is another client's and takes nothing from A.
    await patients(C.A, ['PX-03']);
    await patients(C.B, ['PX05']);
    await db.query("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, 'Syn_a', 'px-4'), ($1, $2, $3, 'Syn_b', 'PX 006')", [C.A, id(101), id(102)]);
    expect(await assign(U.operator, C.A, [], ['syn-x', 'syn-y'])).toEqual({ 'term:syn-x': 'PX-05', 'term:syn-y': 'PX-07' });
    expect((await table(C.A)).map((r) => r.number)).toEqual([1, 2, 5, 7]);
    // Client B: its own "PX05" is skipped too (PX-03, PX-04, then PX-06).
    expect(await assign(U.operator, C.B, [], ['syn-1', 'syn-2', 'syn-3'])).toEqual({ 'term:syn-1': 'PX-03', 'term:syn-2': 'PX-04', 'term:syn-3': 'PX-06' });
  });

  test('one person, one pseudonym: a term and a patient whose code has the same person key share it, whichever came first', async () => {
    db = await freshDb();
    // Term first: an order without visits names "P-31" (key patient:31) → PX-03. The lab then registers patient P-31 and
    // links a visit: the patient takes PX-03, and the term keeps answering PX-03.
    expect(await assign(U.operator, C.A, [], ['patient:31'])).toEqual({ 'term:patient:31': 'PX-03' });
    const [p31] = await patients(C.A, ['P-31']);
    expect(await assign(U.operator, C.A, [p31], [], ['patient:31'])).toEqual({ [p31]: 'PX-03' });
    expect(await assign(U.operator, C.A, [p31], ['patient:31'], ['patient:31'])).toEqual({ [p31]: 'PX-03', 'term:patient:31': 'PX-03' });
    // Patient first: P-40 gets PX-04 with its key; a later order whose term is "p040" (patient:40) answers PX-04.
    const [p40] = await patients(C.A, ['P-40']);
    expect(await assign(U.operator, C.A, [p40], [], ['patient:40'])).toEqual({ [p40]: 'PX-04' });
    expect(await assign(U.operator, C.A, [], ['patient:40'])).toEqual({ 'term:patient:40': 'PX-04' });
    // Both in one call (one sample with a visit, one without): one number.
    const [p50] = await patients(C.A, ['P-50']);
    expect(await assign(U.operator, C.A, [p50], ['patient:50'], ['patient:50'])).toEqual({ [p50]: 'PX-05', 'term:patient:50': 'PX-05' });
    // A patient that got its number before its key was known (the seeded SYN-001, PX-01) is linked to its key later.
    expect(await assign(U.operator, C.A, [id(116)], [], ['syn-001'])).toEqual({ [id(116)]: 'PX-01' });
    expect(await assign(U.operator, C.A, [], ['syn-001'])).toEqual({ 'term:syn-001': 'PX-01' });
    // Two patients of one client with the same key (a legacy duplicate): the first keeps the key, the second its own number.
    // (0069: a live P-031 beside P-31 is refused, so the legacy duplicate is spelled Patient-31.)
    const [dup] = await patients(C.A, ['Patient-31']);
    expect(await assign(U.operator, C.A, [dup], [], ['patient:31'])).toEqual({ [dup]: 'PX-06' });
    expect(await assign(U.operator, C.A, [], ['patient:31'])).toEqual({ 'term:patient:31': 'PX-03' });
    // Another client: the same key is another person.
    const [b31] = await patients(C.B, ['P-31']);
    expect(await assign(U.operator, C.B, [b31], ['patient:31'], ['patient:31'])).toEqual({ [b31]: 'PX-03', 'term:patient:31': 'PX-03' });
    expect((await table(C.A)).map((r) => [r.pseudonym, r.patient_id, r.term_key])).toEqual([
      ['PX-01', id(116), 'syn-001'], ['PX-02', null, 'patient:7'], ['PX-03', p31, 'patient:31'], ['PX-04', p40, 'patient:40'], ['PX-05', p50, 'patient:50'], ['PX-06', dup, null],
    ]);
    // Keys come one per patient, trimmed, not empty, at most 200 characters (null: no key).
    await as(db, U.operator);
    await expect(call(C.A, [p31], [], [])).rejects.toThrow(/one key per patient/);
    await expect(call(C.A, [p31], [], [' p'])).rejects.toThrow(/one key per patient/);
  });

  test('intake is never refused because of a pseudonym: a code or term spelling one is written as any other', async () => {
    db = await freshDb();
    await as(db, null);
    // Client A has PX-01 and PX-02 (seed). Receiving a tube (admin.patient), registering shipment samples and the
    // clinical sync (admin.sample's PatientTerm) accept these spellings as any other code or term.
    for (const [i, code] of ['PX-01', 'px-2', 'PX 001', 'P.X.02', 'S-1'].entries()) {
      // (0070: PX 001 is the PX-01 inserted above up to separator and leading zeros, refused for that reason: its term only.)
      if (code !== 'PX 001') await expect(db.query('INSERT INTO admin.patient(client_id, code) VALUES ($1, $2)', [C.A, code]), code).resolves.toBeTruthy();
      await expect(db.query('INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, $4, $5)', [C.A, id(101), id(102), `Syn_t${i}`, code]), code).resolves.toBeTruthy();
    }
    await expect(db.query("UPDATE admin.sample SET patient_term = 'PX-02' WHERE id = $1", [id(103)])).resolves.toBeTruthy();
    // (0069: PX-1 would be the PX-01 inserted above up to leading zeros, refused for that reason; 0070: so would PX.1,
    // up to the separator, so P.X.1.)
    await expect(db.query("UPDATE admin.patient SET code = 'P.X.1' WHERE id = $1", [id(116)])).resolves.toBeTruthy();
    expect((await db.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'refuse_pseudonym_spelling'")).rows[0].n).toBe(0);
    expect((await db.query("SELECT to_regproc('admin.refuse_pseudonym_spelling') AS f")).rows[0].f).toBe(null);
    // The allocator still never hands out a number a code or term of the client spells (PX-03 here): the next is PX-04.
    await db.query("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, 'Syn_u', 'px_03')", [C.A, id(101), id(102)]);
    expect(await assign(U.operator, C.A, [], ['syn-next'])).toEqual({ 'term:syn-next': 'PX-04' });
  });

  test('lab staff read the table; a client member (even of the same client), a lab member and anon read nothing', async () => {
    db = await freshDb();
    const [p] = await patients(C.A, ['SYN-R1']);
    await assign(U.operator, C.A, [p], ['syn-term']);
    for (const u of STAFF) {
      await as(db, u);
      expect((await db.query('SELECT pseudonym FROM admin.client_pseudonym WHERE client_id = $1 ORDER BY number', [C.A])).rows.map((r) => r.pseudonym), u).toEqual(['PX-01', 'PX-02', 'PX-03', 'PX-04']);
    }
    for (const u of [...CLIENT_USERS, U.member]) {
      await as(db, u);
      expect((await db.query('SELECT count(*)::int AS n FROM admin.client_pseudonym')).rows[0].n, u).toBe(0);
      expect((await db.query('SELECT count(*)::int AS n FROM admin.client_pseudonym WHERE client_id = $1', [C.A])).rows[0].n, u).toBe(0);
    }
    await db.exec('RESET ROLE');
    await db.exec('SET ROLE anon');
    await expect(db.query('SELECT * FROM admin.client_pseudonym')).rejects.toThrow(/permission denied/);
    await expect(call(C.A, [p], [])).rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');
  });

  test('privileges: SELECT only for the app role, RLS on, the writer is SECURITY DEFINER with a pinned search_path; 0058\'s study table is gone', async () => {
    db = await freshDb();
    const privs = (await db.query(`SELECT privilege_type FROM information_schema.role_table_grants
      WHERE table_schema = 'admin' AND table_name = 'client_pseudonym' AND grantee IN ('authenticated', 'anon', 'PUBLIC', 'service_role') ORDER BY 1`)).rows;
    expect(privs).toEqual([{ privilege_type: 'SELECT' }]);
    expect((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'admin.client_pseudonym'::regclass")).rows[0].relrowsecurity).toBe(true);
    const fn = (await db.query(`SELECT prosecdef, proconfig, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service
      FROM pg_proc p WHERE proname = 'assign_client_pseudonyms' AND pronamespace = 'admin'::regnamespace`)).rows;
    expect(fn).toHaveLength(1);
    expect(fn[0]).toMatchObject({ prosecdef: true, auth: true, anon: false, service: false });
    expect(fn[0].proconfig.join(',')).toMatch(/^search_path=pg_catalog, admin/);
    expect((await db.query("SELECT to_regclass('admin.study_pseudonym') AS t, to_regproc('admin.assign_study_pseudonyms') AS f")).rows[0]).toEqual({ t: null, f: null });
  });
});
