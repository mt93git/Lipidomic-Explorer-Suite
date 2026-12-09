// 0078_behaviour_dataset.sql: behaviour datasets (docs/integration/behaviour-admin.md, section 9).
// - versions counted within behaviour; the lipid publisher and the behaviour publisher never accept each other's
//   attestation; the version is frozen (built -> released by the one signature, -> withdrawn);
// - F9: the attestation, publishing and signing re-check the frozen manifest from the current rows, whether or not the
//   registry revision advanced; the caller passes no manifest, bridge facts or counts to the publisher;
// - the one lab signature (release signers; the builder may sign, F11 default), atomic with client visibility;
// - the behaviour Nexo lookups and Storage predicates (staff: built and released; client members: released only, with
//   members_prepare; reopen audited) and the lipid lookups, functions, tables and policies left byte-identical;
// - the change list between versions; the conditions key of admin.atlas_expectations() (on lab/main 0066's definition)
//   and its revision bumps;
// - P3 fix (G5): the Storage object bound to the attestation and checked at publish and sign, the server's read-back
//   before a signature, the table and row locks, the full identifier scan in SQL, signed-in users' reach into the
//   behaviour folder, and the one-transaction guard.
// Synthetic data only.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyMigrations, as, C, freshDb, id, seedAll, setNexoAccess, recordChecked, U } from './helpers.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
let db;
afterEach(async () => { await db?.close(); db = undefined; });

const STUDY = id(7004); // a study of client A with no version yet (the seed gives study k15 one lipid and one behaviour version)
const ORDER = id(7001), SHIPMENT = id(7002), SAMPLE = id(7041), OTHER_STUDY = id(7003);
const P = { one: id(7011), two: id(7012), three: id(7013) };
const V = { d0: id(7021), d2: id(7022), donor: id(7023), late: id(7024) };
const ISSUE = { d0: id(7031), d2: id(7032), donor: id(7033), late: id(7034) };
const SHA = { v1: '1'.repeat(64), v2: '2'.repeat(64), v3: '3'.repeat(64) };
const DOWNLOAD = 'storage.object.get_authenticated';

// One study S of client A: an order O of S; patient P-41 (PX-03) with D0 (visit.order_id = O) and D2 (reached only through
// a live sample of O); donor Donor-43 (PX-04) undated (visit.order_id = O); Donor-44 (PX-05) with a token and no Atlas
// request yet (not eligible at the build).
async function setup() {
  db = await freshDb();
  await as(db, null);
  const q = (sql, p) => db.query(sql, p);
  await q("INSERT INTO admin.study(id, client_id, title) VALUES ($1, $2, 'Behaviour synthetic study')", [STUDY, C.A]);
  await q("INSERT INTO admin.\"order\"(id, client_id, panel_id, title, matrix, study_id) VALUES ($1, $2, $3, 'Behaviour order', 'blood', $4)", [ORDER, C.A, id(501), STUDY]);
  await q("INSERT INTO admin.study(id, client_id, title) VALUES ($1, $2, 'Another synthetic study')", [OTHER_STUDY, C.A]);
  await q("INSERT INTO admin.shipment(id, client_id, order_id, carrier, condition) VALUES ($1, $2, $3, 'courier', 'ok')", [SHIPMENT, C.A, ORDER]);
  for (const [pid, code, n] of [[P.one, 'P-41', 3], [P.two, 'Donor-43', 4], [P.three, 'Donor-44', 5]]) {
    await q('INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)', [pid, C.A, code]);
    await q('INSERT INTO admin.client_pseudonym(client_id, patient_id, number) VALUES ($1, $2, $3)', [C.A, pid, n]);
  }
  const visit = (vid, pid, day, order, token, issue, on, requested = true) => q(
    `INSERT INTO admin.visit(id, client_id, patient_id, day, order_id, tube_token, tube_issue, received_on, requested_for)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [vid, C.A, pid, day, order, token, issue, on, requested ? ['behaviour_atlas'] : []]);
  // Tokens are the database's own (0051's guard): written here as the migration owner with the guard off, as
  // atlas_bridge.test.js does for a legacy row.
  await db.exec('ALTER TABLE admin.visit DISABLE TRIGGER guard_atlas_visit');
  await visit(V.d0, P.one, 0, ORDER, 'T-BCDF2', ISSUE.d0, '2099-02-01');
  await visit(V.d2, P.one, 2, null, 'T-BCDF3', ISSUE.d2, '2099-02-03');
  await visit(V.donor, P.two, null, ORDER, 'T-BCDF4', ISSUE.donor, '2099-02-02');
  await visit(V.late, P.three, null, ORDER, 'T-BCDF5', ISSUE.late, '2099-02-04', false);
  await db.exec('ALTER TABLE admin.visit ENABLE TRIGGER guard_atlas_visit');
  await q("INSERT INTO admin.sample(id, client_id, order_id, shipment_id, full_name, visit_id) VALUES ($1, $2, $3, $4, 'Blood_D2', $5)", [SAMPLE, C.A, ORDER, SHIPMENT, V.d2]);
  await q("INSERT INTO admin.visit_condition(visit_id, conditions) VALUES ($1, '{TL0259}'), ($2, '{TL0259}')", [V.d0, V.d2]);
}

const entry = (o) => ({
  draw_id: o.draw_id, visit_id: o.visit_id, tube_issue: o.tube_issue, patient_id: o.patient_id, pseudonym: o.pseudonym, day: o.day,
  received_on: o.received_on, draw_order: o.draw_order, status: o.status, group: o.group ?? null, conditions: o.conditions ?? [],
  values_sha256: o.values_sha256,
});
const D0 = { visit_id: V.d0, tube_issue: ISSUE.d0, patient_id: P.one, pseudonym: 'PX-03', day: 0, received_on: '2099-02-01', draw_order: 1,
  status: 'exported', group: 'Septic shock', conditions: ['Control', 'TL0259'], values_sha256: 'a'.repeat(64) };
const D2 = { visit_id: V.d2, tube_issue: ISSUE.d2, patient_id: P.one, pseudonym: 'PX-03', day: 2, received_on: '2099-02-03', draw_order: 2,
  status: 'exported', group: 'Septic shock', conditions: ['Control'], values_sha256: 'b'.repeat(64) };
const DONOR = { visit_id: V.donor, tube_issue: ISSUE.donor, patient_id: P.two, pseudonym: 'PX-04', day: null, received_on: '2099-02-02',
  draw_order: 1, status: 'nothing', values_sha256: 'c'.repeat(64) };
const manifestOf = (...draws) => draws.map((d, i) => entry({ ...d, draw_id: `DR${String(i + 1).padStart(3, '0')}` }));
const MANIFEST = manifestOf(D0, D2, DONOR);

const revision = async () => { await as(db, null); return (await db.query('SELECT revision::text AS r FROM admin.atlas_registry_revision')).rows[0].r; };
const pathOf = async (version, sha) => {
  const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [STUDY])).rows[0].code;
  return `${C.A}/${code}/behaviour-datasets/${sha}/behaviour-dataset-v${version}.xlsx`;
};
// The workbook's object in admin-files, as the server's upload leaves it (written as the migration owner).
async function store(version = 1, sha = SHA.v1) {
  await as(db, null);
  const path = await pathOf(version, sha);
  return (await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}') ON CONFLICT (bucket_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id", [path])).rows[0].id;
}
async function attest(manifest = MANIFEST, { user = U.owner, version = 1, sha = SHA.v1, size = 1000, bridge = {}, stored = true } = {}) {
  if (stored) await store(version, sha);
  const rev = Number(await revision());
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
  try {
    return (await db.query('SELECT admin.record_checked_behaviour_workbook($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb) AS id',
      [user, STUDY, version, sha, size, JSON.stringify(manifest), JSON.stringify({ publication_id: 'ab'.repeat(16),
        written_at: '2099-02-05T10:00:00.000Z', atlas_version: 3, bridge_registry_revision: rev, admin_registry_revision: rev, ...bridge })])).rows[0].id;
  } finally { await as(db, null); }
}
async function publish(version = 1, sha = SHA.v1, user = U.owner) {
  await as(db, user);
  try { return (await db.query('SELECT admin.publish_behaviour_dataset($1, $2, $3) AS id', [STUDY, version, sha])).rows[0].id; } finally { await as(db, null); }
}
// The server's read-back of the stored bytes for this signer (service role), as the sign action records it first.
async function readBack(bid, user = U.owner, sha = SHA.v1) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
  await db.exec('SET ROLE service_role');
  try { return (await db.query('SELECT admin.record_checked_behaviour_bytes($1, $2, $3) AS id', [user, bid, sha])).rows[0].id; } finally { await as(db, null); }
}
async function sign(bid, sha = SHA.v1, user = U.owner, { checked = true } = {}) {
  if (checked) await readBack(bid, user).catch(() => {});
  await as(db, user);
  try { return (await db.query("SELECT admin.sign_behaviour_dataset($1, $2, 'checked') AS id", [bid, sha])).rows[0].id; } finally { await as(db, null); }
}
const version = async (bid) => (await db.query('SELECT status, released_at IS NOT NULL AS released, (SELECT count(*)::int FROM admin.behaviour_signature WHERE behaviour_dataset_id = $1) AS signatures FROM admin.behaviour_dataset WHERE id = $1', [bid])).rows[0];
const problemsOf = async (error) => error.detail;

// The changes F9 must catch, with whether each advances the registry revision.
const CHANGES = {
  // W3 (0076): an exclusion reaches the Atlas (admin_exclusion), so its bump trigger advances the revision.
  exclusion: { advances: true, run: () => db.query("INSERT INTO admin.visit_atlas_exclusion(client_id, visit_id, seq, excluded, reason, note) VALUES ($1, $2, 1, true, 'other', 'Synthetic exclusion note')", [C.A, V.d0]), code: 'DR001:excluded' },
  sampleArchived: { advances: false, run: () => db.query("UPDATE admin.sample SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [SAMPLE]), code: 'DR002:not_in_study' },
  sampleUnlinked: { advances: false, run: () => db.query('UPDATE admin.sample SET visit_id = NULL WHERE id = $1', [SAMPLE]), code: 'DR002:not_in_study' },
  orderArchived: { advances: false, run: () => db.query("UPDATE admin.\"order\" SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [ORDER]), code: 'DR001:not_in_study' },
  orderMoved: { advances: false, run: () => db.query('UPDATE admin."order" SET study_id = $2 WHERE id = $1', [ORDER, OTHER_STUDY]), code: 'DR003:not_in_study' },
  pseudonymChanged: { advances: false, run: async () => {
    await db.exec('ALTER TABLE admin.client_pseudonym DISABLE TRIGGER frozen_pseudonym');
    await db.query('UPDATE admin.client_pseudonym SET number = 30 WHERE patient_id = $1', [P.one]);
    await db.exec('ALTER TABLE admin.client_pseudonym ENABLE TRIGGER frozen_pseudonym');
  }, code: 'DR001:pseudonym_changed' },
  codeSpellsPseudonym: { advances: false, run: () => db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'PX-03')", [C.A]), code: 'DR001:pseudonym_collision' },
  termSpellsPseudonym: { advances: false, run: () => db.query("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, 'Other_1', 'px 4')", [C.A, ORDER, SHIPMENT]), code: 'DR003:pseudonym_collision' },
  codeIsCondition: { advances: false, run: () => db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'TL-0259')", [C.A]), code: 'DR001:condition_code' },
  termIsCondition: { advances: false, run: () => db.query("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, 'Other_2', 'tl0259')", [C.A, ORDER, SHIPMENT]), code: 'DR001:condition_code' },
  requestWithdrawn: { advances: true, run: () => db.query("UPDATE admin.visit SET requested_for = '{}' WHERE id = $1", [V.d2]), code: 'DR002:request_withdrawn' },
  patientArchived: { advances: true, run: () => db.query("UPDATE admin.patient SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [P.two]), code: 'DR003:patient_archived' },
  clientArchived: { advances: true, run: () => db.query("UPDATE admin.client SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [C.A]), code: 'DR001:client_archived' },
  dayChanged: { advances: true, run: () => db.query('UPDATE admin.visit SET day = 3 WHERE id = $1', [V.d2]), code: 'DR002:facts_changed' },
  receptionChanged: { advances: true, run: () => db.query("UPDATE admin.visit SET received_on = '2099-02-09' WHERE id = $1", [V.donor]), code: 'DR003:facts_changed' },
};

describe('attestation and publishing', () => {
  beforeEach(setup);

  test('a built version copies the attestation; versions count within behaviour; the publication id keeps 32 hex characters', async () => {
    const before = await revision();
    await attest();
    const bid = await publish();
    const row = (await db.query('SELECT version, status, sha256, size_bytes, draw_count, sample_count, bridge_publication_id, bridge_written_at, atlas_version, storage_path, built_by, released_at FROM admin.behaviour_dataset WHERE id = $1', [bid])).rows[0];
    const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [STUDY])).rows[0].code;
    expect(row).toEqual({ version: 1, status: 'built', sha256: SHA.v1, size_bytes: 1000, draw_count: 3, sample_count: 3, bridge_publication_id: 'ab'.repeat(16),
      bridge_written_at: '2099-02-05T10:00:00.000Z', atlas_version: 3, storage_path: `${C.A}/${code}/behaviour-datasets/${SHA.v1}/behaviour-dataset-v1.xlsx`,
      built_by: U.owner, released_at: null });
    expect((await db.query('SELECT draw_id, visit_id, pseudonym, day, draw_order, status, "group", conditions FROM admin.behaviour_draw WHERE behaviour_dataset_id = $1 ORDER BY draw_id', [bid])).rows)
      .toEqual([
        { draw_id: 'DR001', visit_id: V.d0, pseudonym: 'PX-03', day: 0, draw_order: 1, status: 'exported', group: 'Septic shock', conditions: ['Control', 'TL0259'] },
        { draw_id: 'DR002', visit_id: V.d2, pseudonym: 'PX-03', day: 2, draw_order: 2, status: 'exported', group: 'Septic shock', conditions: ['Control'] },
        { draw_id: 'DR003', visit_id: V.donor, pseudonym: 'PX-04', day: null, draw_order: 1, status: 'nothing', group: null, conditions: [] },
      ]);
    // v1 has no previous version: no change rows.
    expect((await db.query('SELECT count(*)::int AS n FROM admin.behaviour_change WHERE behaviour_dataset_id = $1', [bid])).rows[0].n).toBe(0);
    expect(await revision()).toBe(before);
    // A lipid version published directly next to it does not move the behaviour count, and the next behaviour version is 2.
    await db.query("INSERT INTO admin.study_dataset(client_id, study_id, version, storage_path, sha256, source_dataset_ids, sample_count, lipid_count) SELECT $1, $2, 1, 'x/lipid-v1.xlsx', $3, ARRAY[$4::uuid], 1, 1", [C.A, STUDY, '9'.repeat(64), id(109)]);
    await attest(MANIFEST, { version: 2, sha: SHA.v2 });
    expect(await publish(2, SHA.v2)).toBeTruthy();
    await expect(publish(2, SHA.v2)).rejects.toMatchObject({ code: 'PT409' });
  });

  test('the publisher takes no manifest, bridge facts or counts, and only its own attestation for this caller', async () => {
    const args = (await db.query("SELECT pg_get_function_identity_arguments('admin.publish_behaviour_dataset(uuid,int,text)'::regprocedure) AS a")).rows[0].a;
    expect(args).toBe('p_study_id uuid, p_expected_version integer, p_sha256 text');
    // A lipid attestation of the same study, version and digest does not satisfy the behaviour publisher.
    await as(db, U.owner);
    await recordChecked(db, { study: STUDY, version: 1, sha256: SHA.v1 });
    await expect(publish()).rejects.toThrow(/not built and checked by the Admin server/);
    // Another writer's attestation does not either.
    await attest(MANIFEST, { user: U.admin });
    await expect(publish(1, SHA.v1, U.owner)).rejects.toThrow(/not built and checked/);
    expect(await publish(1, SHA.v1, U.admin)).toBeTruthy();
  });

  test('the lipid publisher never accepts a behaviour attestation', async () => {
    // A released order dataset of the study's order, so publish_study_dataset reaches its attestation check.
    await db.query("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 1, 'datasets/b.xlsx', $5, $6, 100, $7, 50)",
      [id(7050), C.A, ORDER, id(405), '5'.repeat(64), '6'.repeat(64), '8'.repeat(64)]);
    await db.query("INSERT INTO admin.signature(client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, 'prepared'), ($1, $2, $4, 'reviewed')", [C.A, id(7050), U.owner, U.admin]);
    await db.query("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [id(7050)]);
    await attest(MANIFEST, { version: 1, sha: SHA.v2 });
    const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [STUDY])).rows[0].code;
    await as(db, U.owner);
    await expect(db.query('SELECT admin.publish_study_dataset($1, 1, $2, $3, $4::uuid[], 1, 1)',
      [STUDY, `${C.A}/${code}/study-datasets/${SHA.v2}/study-dataset-v1.xlsx`, SHA.v2, [id(7050)]]))
      .rejects.toThrow(/was not built and checked by the Admin server; publish the study dataset from Admin/);
    await as(db, null);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.study_dataset WHERE study_id = $1', [STUDY])).rows[0].n).toBe(0);
  });

  test('the attestation refuses a malformed manifest, a non-writer, a stale bridge and any problem of the re-check', async () => {
    await expect(attest([{ ...MANIFEST[0], extra: 1 }, ...MANIFEST.slice(1)])).rejects.toThrow(/malformed/);
    await expect(attest([MANIFEST[1], MANIFEST[0], MANIFEST[2]])).rejects.toThrow(/malformed/);
    await expect(attest([{ ...MANIFEST[0], group: null }, ...MANIFEST.slice(1)])).rejects.toThrow(/malformed/);
    await expect(attest(MANIFEST, { user: U.member })).rejects.toThrow(/lab writer only/);
    const rev = Number(await revision());
    await expect(attest(MANIFEST, { bridge: { bridge_registry_revision: rev - 1 } })).rejects.toThrow(/has not read the latest registry/);
    await expect(attest(manifestOf(D0, { ...D2, pseudonym: 'PX-09' }, DONOR))).rejects.toMatchObject({ code: 'BH409', detail: 'DR002:pseudonym_changed' });
    await expect(attest(manifestOf(D0, D2, DONOR, { ...DONOR, visit_id: V.late, tube_issue: ISSUE.late, patient_id: P.three, pseudonym: 'PX-05', received_on: '2099-02-04' })))
      .rejects.toMatchObject({ code: 'BH409', detail: 'DR004:request_withdrawn' });
    expect((await db.query('SELECT count(*)::int AS n FROM admin.checked_behaviour_workbook WHERE study_id = $1', [STUDY])).rows[0].n).toBe(0);
  });

  test.each(Object.entries(CHANGES))('F9: publishing refuses after %s, registry revision unchanged where it does not advance', async (name, change) => {
    await attest();
    const before = await revision();
    await as(db, null);
    await change.run();
    if (change.advances) expect(await revision()).not.toBe(before);
    else expect(await revision()).toBe(before);
    const error = await publish().catch((e) => e);
    expect(error).toMatchObject({ code: 'BH409' });
    expect(error.message).toBe('the study changed since this version was built; build it again');
    expect((await problemsOf(error)).split(', ')).toContain(change.code);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.behaviour_dataset WHERE study_id = $1', [STUDY])).rows[0].n).toBe(0);
  });

  // G5.4 (P3SOL-11, P3ASTRA-5, P3SOL-25): what the re-check reads is locked by the transaction itself, observed in
  // pg_locks before it commits: the patient and sample tables in SHARE mode (no client-wide code or term can appear or
  // change until it ends), and for a signature the release policy, the signer and the study row (RowShare: FOR SHARE).
  // PGlite has one connection, so the race itself is the lock: a concurrent writer of those tables or rows waits.
  const locksIn = async (run) => {
    await db.exec('BEGIN');
    try {
      await run();
      return (await db.query(`SELECT c.relname, l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
        WHERE c.relnamespace = 'admin'::regnamespace AND c.relname IN ('patient', 'sample', 'study', 'release_policy', 'lab_staff')
        ORDER BY 1, 2`)).rows.map((r) => `${r.relname}:${r.mode}`);
    } finally { await db.exec('ROLLBACK'); await as(db, null); }
  };
  test('publishing and signing lock the client-wide texts, the policy, the signer and the study before the re-check (G5.4)', async () => {
    await attest();
    const published = await locksIn(async () => { await as(db, U.owner); await db.query('SELECT admin.publish_behaviour_dataset($1, 1, $2)', [STUDY, SHA.v1]); });
    expect(published).toEqual(expect.arrayContaining(['patient:ShareLock', 'sample:ShareLock', 'study:RowShareLock']));
    const bid = await publish();
    await readBack(bid);
    const signed = await locksIn(async () => { await as(db, U.owner); await db.query("SELECT admin.sign_behaviour_dataset($1, $2, 'checked')", [bid, SHA.v1]); });
    expect(signed).toEqual(expect.arrayContaining(['patient:ShareLock', 'sample:ShareLock', 'study:RowShareLock', 'release_policy:RowShareLock', 'lab_staff:RowShareLock']));
  });

  test('a version is frozen: only signed once or withdrawn', async () => {
    await attest();
    const bid = await publish();
    await expect(db.query("UPDATE admin.behaviour_dataset SET sha256 = $2 WHERE id = $1", [bid, SHA.v2])).rejects.toThrow(/frozen/);
    await expect(db.query("UPDATE admin.behaviour_dataset SET status = 'released' WHERE id = $1", [bid])).rejects.toThrow(/frozen|check/);
    await expect(db.query("UPDATE admin.behaviour_draw SET day = 9 WHERE behaviour_dataset_id = $1", [bid])).rejects.toThrow(/never changes/);
    await expect(db.query('DELETE FROM admin.behaviour_dataset WHERE id = $1', [bid])).rejects.toThrow();
    await as(db, U.operator);
    await expect(db.query("SELECT admin.withdraw_behaviour_dataset($1, 'synthetic')", [bid])).rejects.toThrow(/release signer/);
    await as(db, U.admin);
    await db.query("SELECT admin.withdraw_behaviour_dataset($1, 'synthetic reason')", [bid]);
    await as(db, null);
    expect((await version(bid)).status).toBe('withdrawn');
    await expect(db.query("UPDATE admin.behaviour_dataset SET status = 'released', released_at = now(), released_by = $2 WHERE id = $1", [bid, U.owner])).rejects.toThrow(/frozen|check/);
  });

  test('the change list between versions: added, removed, group and values changed, nothing for a renumbered draw', async () => {
    await attest();
    await publish();
    // v2: D0 renumbered (a new draw in front of it), D2's group changed, the donor's values changed; v3 drops D2.
    const late = { visit_id: V.late, tube_issue: ISSUE.late, patient_id: P.three, pseudonym: 'PX-05', day: null, received_on: '2099-02-04', draw_order: 1, status: 'nothing', values_sha256: 'd'.repeat(64) };
    await db.query("UPDATE admin.visit SET requested_for = '{behaviour_atlas}' WHERE id = $1", [V.late]);
    const v2 = manifestOf(D0, { ...D2, group: 'Diagnosis pending' }, { ...DONOR, values_sha256: 'e'.repeat(64) }, late);
    await attest(v2, { version: 2, sha: SHA.v2 });
    const b2 = await publish(2, SHA.v2);
    const changes = async (bid) => (await db.query('SELECT change, draw_id, previous_draw_id FROM admin.behaviour_change WHERE behaviour_dataset_id = $1 ORDER BY draw_id NULLS LAST, change', [bid])).rows;
    expect(await changes(b2)).toEqual([
      { change: 'group_changed', draw_id: 'DR002', previous_draw_id: 'DR002' },
      { change: 'values_changed', draw_id: 'DR003', previous_draw_id: 'DR003' },
      { change: 'added', draw_id: 'DR004', previous_draw_id: null },
    ]);
    // v3: the same draws in another numbering (D2 gone, so the donor is DR002): only the removal is listed.
    await attest(manifestOf(D0, { ...DONOR, values_sha256: 'e'.repeat(64) }, late), { version: 3, sha: SHA.v3 });
    expect(await changes(await publish(3, SHA.v3))).toEqual([{ change: 'removed', draw_id: null, previous_draw_id: 'DR002' }]);
  });
});

describe('the one lab signature', () => {
  let bid;
  beforeEach(async () => { await setup(); await attest(); bid = await publish(); });

  test('the builder may sign (F11 default); signing releases in the same transaction', async () => {
    const sid = await sign(bid);
    expect(sid).toBeTruthy();
    expect(await version(bid)).toEqual({ status: 'released', released: true, signatures: 1 });
    expect((await db.query('SELECT user_id, version, sha256, note FROM admin.behaviour_signature WHERE id = $1', [sid])).rows[0])
      .toEqual({ user_id: U.owner, version: 1, sha256: SHA.v1, note: 'checked' });
    await expect(sign(bid)).rejects.toThrow(/can no longer be signed/);
    // The lipid minimum is not read: one signature suffices; admin.signature gained nothing.
    expect((await db.query('SELECT count(*)::int AS n FROM admin.signature WHERE dataset_id = $1', [bid])).rows[0].n).toBe(0);
  });

  test('a non-signer and a wrong sha256 are refused', async () => {
    await expect(sign(bid, SHA.v1, U.operator)).rejects.toThrow(/not an eligible release signer/);
    await expect(sign(bid, SHA.v2)).rejects.toThrow(/not the one of this version/);
    expect(await version(bid)).toEqual({ status: 'built', released: false, signatures: 0 });
  });

  test.each(Object.entries(CHANGES))('F9: signing refuses after %s and leaves neither signature nor release', async (name, change) => {
    await as(db, null);
    await change.run();
    if (name === 'clientArchived') {
      // An archived client: the version itself is still built; its owner signs nothing.
    }
    const error = await sign(bid).catch((e) => e);
    expect(error).toMatchObject({ code: 'BH409' });
    expect(error.detail.split(', ')).toContain(change.code);
    expect(await version(bid)).toEqual({ status: 'built', released: false, signatures: 0 });
  });

  test('a visit that became eligible after the build does not refuse; a revision that advanced and came back does not either', async () => {
    const before = await revision();
    await db.query("UPDATE admin.visit SET requested_for = '{behaviour_atlas}' WHERE id = $1", [V.late]);
    await db.query("UPDATE admin.visit SET received_on = '2099-02-09' WHERE id = $1", [V.donor]);
    await db.query("UPDATE admin.visit SET received_on = '2099-02-02' WHERE id = $1", [V.donor]);
    expect(await revision()).not.toBe(before);
    expect(await sign(bid)).toBeTruthy();
    expect((await version(bid)).status).toBe('released');
  });
});

describe('behaviour Nexo lookups', () => {
  let bid, path;
  beforeEach(async () => {
    await setup();
    await attest();
    bid = await publish();
    path = (await db.query('SELECT storage_path FROM admin.behaviour_dataset WHERE id = $1', [bid])).rows[0].storage_path;
    // The object is the one the attestation recorded (attest stored it).
    expect((await db.query("SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [path])).rows[0].n).toBe(1);
  });
  const forCaller = async (user) => { await as(db, user); try { return (await db.query('SELECT dataset_id, order_code, version, caller_view, members_prepare FROM admin.nexo_behaviour_dataset_for_caller($1)', [bid])).rows; } finally { await as(db, null); } };
  const list = async (user) => { await as(db, user); try { return (await db.query('SELECT dataset_id, version, released_at IS NULL AS not_signed, members_prepare FROM admin.nexo_behaviour_datasets_for_caller() WHERE dataset_id = $1', [bid])).rows; } finally { await as(db, null); } };
  async function asNexo(sql, params) {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)");
    await db.exec('SET ROLE nexo_reader');
    try { return (await db.query(sql, params)).rows; } finally { await as(db, null); }
  }
  async function download() {
    await db.exec('RESET ROLE');
    await db.exec('BEGIN');
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', '', true), set_config('storage.operation', $1, true), set_config('role', 'nexo_reader', true)", [DOWNLOAD]);
      return (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [path])).rows.length === 1;
    } finally { await db.exec('COMMIT'); await as(db, null); }
  }

  test('staff see built and released; a client member sees the released version only, with members_prepare', async () => {
    await setNexoAccess(db, C.A, true);
    expect(await forCaller(U.operator)).toEqual([{ dataset_id: bid, order_code: expect.stringMatching(/^STD/), version: 1, caller_view: 'staff', members_prepare: false }]);
    expect(await list(U.operator)).toEqual([{ dataset_id: bid, version: 1, not_signed: true, members_prepare: false }]);
    expect(await forCaller(U.aReq)).toEqual([]);
    expect(await list(U.aReq)).toEqual([]);
    expect(await asNexo('SELECT dataset_id FROM admin.nexo_behaviour_dataset($1)', [bid])).toEqual([{ dataset_id: bid }]);
    expect(await download()).toBe(true);
    await sign(bid);
    await db.query('UPDATE admin.client SET members_prepare = true WHERE id = $1', [C.A]);
    expect(await forCaller(U.aReq)).toEqual([{ dataset_id: bid, order_code: expect.stringMatching(/^STD/), version: 1, caller_view: 'client', members_prepare: true }]);
    expect(await list(U.aReq)).toEqual([{ dataset_id: bid, version: 1, not_signed: false, members_prepare: true }]);
    // Client B's member and a client without Nexo access get nothing.
    expect(await forCaller(U.bReq)).toEqual([]);
    expect(await list(U.bReq)).toEqual([]);
    await setNexoAccess(db, C.A, false);
    expect(await forCaller(U.aReq)).toEqual([]);
    expect(await list(U.aReq)).toEqual([]);
    // Withdrawn: nobody opens it any more, the download stops, a staff reopen still answers and is audited.
    await as(db, U.admin);
    await db.query("SELECT admin.withdraw_behaviour_dataset($1, 'synthetic reason')", [bid]);
    await as(db, null);
    expect(await forCaller(U.operator)).toEqual([]);
    expect(await asNexo('SELECT dataset_id FROM admin.nexo_behaviour_dataset($1)', [bid])).toEqual([]);
    expect(await download()).toBe(false);
    expect(await asNexo('SELECT dataset_id FROM admin.nexo_behaviour_dataset_reopen($1, $2)', [bid, U.aReq])).toEqual([]);
    expect(await asNexo('SELECT dataset_id FROM admin.nexo_behaviour_dataset_reopen($1, $2)', [bid, U.operator])).toEqual([{ dataset_id: bid }]);
    expect((await db.query("SELECT actor, after->>'kind' AS kind, after->>'status' AS status FROM admin.audit_event WHERE entity = 'nexo_staff_reopen' AND entity_id = $1", [bid])).rows)
      .toEqual([{ actor: U.operator, kind: 'behaviour', status: 'withdrawn' }]);
    expect(await download()).toBe(true);
  });

  test('an archived study hides the version from every lookup and the download', async () => {
    await db.query("UPDATE admin.study SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [STUDY]);
    expect(await forCaller(U.operator)).toEqual([]);
    expect(await list(U.operator)).toEqual([]);
    expect(await asNexo('SELECT dataset_id FROM admin.nexo_behaviour_dataset($1)', [bid])).toEqual([]);
    expect(await download()).toBe(false);
  });

  test('the behaviour predicates accept behaviour paths only; the lipid ones never see a behaviour path or id', async () => {
    const lipidPath = (await db.query('SELECT storage_path FROM admin.study_dataset WHERE id = $1', [id(121)])).rows[0].storage_path;
    expect(await asNexo('SELECT admin.is_nexo_behaviour_object($1) AS b, admin.is_nexo_object($1) AS l', [path])).toEqual([{ b: true, l: false }]);
    expect(await asNexo('SELECT admin.is_nexo_behaviour_object($1) AS b, admin.is_nexo_object($1) AS l', [lipidPath])).toEqual([{ b: false, l: true }]);
    expect(await asNexo('SELECT * FROM admin.nexo_dataset($1)', [bid])).toEqual([]);
    expect(await asNexo('SELECT * FROM admin.nexo_behaviour_dataset($1)', [id(121)])).toEqual([]);
    await as(db, U.operator);
    expect((await db.query('SELECT * FROM admin.nexo_dataset_for_caller($1)', [bid])).rows).toEqual([]);
    expect((await db.query('SELECT dataset_id FROM admin.nexo_datasets_for_caller() WHERE dataset_id = $1', [bid])).rows).toEqual([]);
    await as(db, null);
    expect(await asNexo('SELECT * FROM admin.nexo_dataset_reopen($1, $2)', [bid, U.operator])).toEqual([]);
    // Storage: lab writers upload behaviour paths of a live study; a client member cannot.
    await as(db, U.operator);
    const code = (await db.query('SELECT code FROM admin.study WHERE id = $1', [STUDY])).rows[0].code;
    const fresh = `${C.A}/${code}/behaviour-datasets/${SHA.v3}/behaviour-dataset-v2.xlsx`;
    await db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [fresh]);
    await expect(db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [`${C.A}/${code}/behaviour-datasets/${SHA.v3}/other.xlsx`])).rejects.toThrow(/row-level security/);
    // An unreferenced upload may be removed; a recorded version's object may not.
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [fresh])).rows).toHaveLength(1);
    expect((await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1 RETURNING name", [path])).rows).toHaveLength(0);
    await as(db, U.aReq);
    await expect(db.query("INSERT INTO storage.objects(bucket_id, name) VALUES ('admin-files', $1)", [fresh])).rejects.toThrow(/row-level security/);
    await as(db, null);
  });

  test('grants: lookups for nexo_reader or signed-in callers, the recorder for the service role, the re-check for nobody', async () => {
    const rows = (await db.query(`SELECT p.oid::regprocedure::text AS fn, p.prosecdef,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS app, has_function_privilege('nexo_reader', p.oid, 'EXECUTE') AS nexo,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS service, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
      FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND (p.proname LIKE '%behaviour%') ORDER BY 1`)).rows;
    const of = (name) => rows.find((r) => r.fn.startsWith(`admin.${name}(`));
    for (const r of rows) expect(r.anon, r.fn).toBe(false);
    expect(of('nexo_behaviour_dataset')).toMatchObject({ prosecdef: true, app: false, nexo: true, service: false });
    expect(of('nexo_behaviour_dataset_reopen')).toMatchObject({ prosecdef: true, app: false, nexo: true });
    expect(of('nexo_behaviour_dataset_for_caller')).toMatchObject({ prosecdef: true, app: true, nexo: false });
    expect(of('nexo_behaviour_datasets_for_caller')).toMatchObject({ prosecdef: true, app: true, nexo: false });
    expect(of('record_checked_behaviour_workbook')).toMatchObject({ prosecdef: true, app: false, service: true });
    expect(of('behaviour_recheck')).toMatchObject({ app: false, nexo: false, service: false });
    expect(of('publish_behaviour_dataset')).toMatchObject({ prosecdef: true, app: true, service: false });
    expect(of('sign_behaviour_dataset')).toMatchObject({ prosecdef: true, app: true, service: false });
  });
});

describe('the build snapshot', () => {
  beforeEach(setup);

  test('lab writers read the study live visits with a token, their conditions and pseudonyms, the client codes and terms, and every token', async () => {
    await as(db, U.aReq);
    await expect(db.query('SELECT admin.behaviour_build_snapshot($1)', [STUDY])).rejects.toThrow(/only lab staff/);
    await as(db, U.operator);
    const snap = (await db.query('SELECT admin.behaviour_build_snapshot($1) AS s', [STUDY])).rows[0].s;
    expect(snap).toMatchObject({ study_id: STUDY, client_id: C.A, behaviour_version: 1, study_archived: false });
    expect(String(snap.registry_revision)).toBe(await revision());
    expect(snap.visits.map((v) => [v.visit_id, v.relation, v.state, v.excluded, v.conditions])).toEqual([
      [V.d0, 'order', 'expected', false, ['TL0259']], [V.d2, 'sample', 'expected', false, ['TL0259']],
      [V.donor, 'order', 'expected', false, []], [V.late, 'order', 'withdrawn', false, []],
    ].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    expect(snap.patients.find((p) => p.patient_id === P.one)).toEqual({ patient_id: P.one, code: 'P-41', pseudonym: 'PX-03' });
    expect(snap.known_tokens).toEqual(expect.arrayContaining(['T-BCDF2', 'T-BCDF5']));
    // The archived order leaves its visits out (the D2 visit stays through its live sample only while the order lives).
    await as(db, null);
    await CHANGES.orderArchived.run();
    await as(db, U.operator);
    expect((await db.query('SELECT admin.behaviour_build_snapshot($1) AS s', [STUDY])).rows[0].s.visits).toEqual([]);
  });
});

// ASTRA3-20: the real study joins. One visit reached by its order and by a derived sample counts once; a tube received
// without an order and not split, a visit of another study's order, and a visit reached only through an archived sample
// are never in the snapshot (nor accepted by the re-check).
test('the snapshot follows the study joins: several paths count once; unsplit, other-study and archived-sample-only visits are left out', async () => {
  await setup();
  await as(db, null);
  const q = (sql, p) => db.query(sql, p);
  const OTHER_ORDER = id(7005), UNSPLIT = id(7025), OTHER = id(7026), ARCHIVED_ONLY = id(7027);
  await q("INSERT INTO admin.\"order\"(id, client_id, panel_id, title, matrix, study_id) VALUES ($1, $2, $3, 'Other order', 'blood', $4)", [OTHER_ORDER, C.A, id(501), OTHER_STUDY]);
  await db.exec('ALTER TABLE admin.visit DISABLE TRIGGER guard_atlas_visit');
  for (const [vid, day, order, token, issue] of [[UNSPLIT, 5, null, 'T-BCDF6', id(7035)], [OTHER, 6, OTHER_ORDER, 'T-BCDF7', id(7036)], [ARCHIVED_ONLY, 7, null, 'T-BCDF8', id(7037)]]) {
    await q(`INSERT INTO admin.visit(id, client_id, patient_id, day, order_id, tube_token, tube_issue, received_on, requested_for)
             VALUES ($1, $2, $3, $4, $5, $6, $7, '2099-02-06', '{behaviour_atlas}')`, [vid, C.A, P.three, day, order, token, issue]);
  }
  await db.exec('ALTER TABLE admin.visit ENABLE TRIGGER guard_atlas_visit');
  // A second path to the D0 visit (a derived sample of the study's order) and an archived sample as the only path.
  await q("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, visit_id) VALUES ($1, $2, $3, 'Blood_D0_a', $4)", [C.A, ORDER, SHIPMENT, V.d0]);
  await q("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, visit_id, archived_at, archived_reason) VALUES ($1, $2, $3, 'Blood_X', $4, now(), 'synthetic')", [C.A, ORDER, SHIPMENT, ARCHIVED_ONLY]);
  await as(db, U.operator);
  const snap = (await db.query('SELECT admin.behaviour_build_snapshot($1) AS s', [STUDY])).rows[0].s;
  expect(snap.visits.map((v) => [v.visit_id, v.relation]).sort()).toEqual([[V.d0, 'order'], [V.d2, 'sample'], [V.donor, 'order'], [V.late, 'order']].sort());
  // ASTRA3-19: the snapshot still knows the left-out tokens, so the build tells another study's token from an unknown one.
  expect(snap.known_tokens).toEqual(expect.arrayContaining(['T-BCDF6', 'T-BCDF7', 'T-BCDF8']));
  await as(db, null);
  const recheck = async (visit, day, issue) => (await db.query('SELECT admin.behaviour_recheck($1::jsonb, $2) AS p', [JSON.stringify(manifestOf({ ...DONOR, visit_id: visit, patient_id: P.three, pseudonym: 'PX-05', day, tube_issue: issue, received_on: '2099-02-06' })), STUDY])).rows[0].p;
  for (const [visit, day, issue] of [[UNSPLIT, 5, id(7035)], [OTHER, 6, id(7036)], [ARCHIVED_ONLY, 7, id(7037)]]) expect(await recheck(visit, day, issue)).toEqual([{ code: 'not_in_study', draw_id: 'DR001' }]);
});

describe('bridge, Admin to Atlas: the conditions key', () => {
  beforeEach(setup);

  test('each row carries the visit conditions in stored order, [] when none; writing them advances the revision', async () => {
    const rows = (await db.query("SELECT admin.atlas_expectations()->'rows' AS r")).rows[0].r;
    expect(rows.find((r) => r.token === 'T-BCDF2').conditions).toEqual(['TL0259']);
    expect(rows.find((r) => r.token === 'T-BCDF4').conditions).toEqual([]);
    expect(Object.keys(rows[0]).sort()).toEqual(['admin_exclusion', 'conditions', 'issue', 'label', 'reason', 'received_on', 'state', 'token']);
    const before = await revision();
    await as(db, U.operator);
    expect((await db.query("SELECT admin.set_visit_conditions($1, '{LTB4+fMLP,TL0259}') AS r", [V.donor])).rows[0].r).toEqual({ conditions: ['LTB4+fMLP', 'TL0259'] });
    const mid = await revision();
    expect(BigInt(mid)).toBeGreaterThan(BigInt(before));
    // A second write keeps the first conditions and does not advance the revision.
    await as(db, U.operator);
    expect((await db.query("SELECT admin.set_visit_conditions($1, '{Other}') AS r", [V.donor])).rows[0].r).toEqual({ conditions: ['LTB4+fMLP', 'TL0259'] });
    expect(await revision()).toBe(mid);
    const acl = (await db.query("SELECT has_function_privilege('atlas_reader', 'admin.atlas_expectations()'::regprocedure, 'EXECUTE') AS atlas, has_function_privilege('authenticated', 'admin.atlas_expectations()'::regprocedure, 'EXECUTE') AS app")).rows[0];
    expect(acl).toEqual({ atlas: true, app: false });
  });
});

// The full identifier scan of a condition unit, pinned on both sides (G5.5; P3SOL-10, P3ASTRA-4): the same cases in
// frontends/admin/tests/behaviour-dataset-build.test.ts against carriesCode. [unit, the client's code or term, carries]
export const UNIT_SCAN_CASES = [
  ['P31D7', 'P-31', true], ['P31D7', 'P-3', false], ['P031', 'Patient-31', true], ['P31T2', 'P-31', true], ['D31D2', 'Donor-31', true],
  ['TL0259', 'TL-0259', true], ['SerumP01', 'P-1', false], ['P31X', 'P-31', false], ['fMLP', 'fmlp', true], ['LTB4', 'Patient-4', false],
];

describe('P3 fix (G5): Storage object, read-back, full scan, links', () => {
  beforeEach(setup);
  const objectOf = async (version = 1, sha = SHA.v1) => (await db.query("SELECT id FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [await pathOf(version, sha)])).rows[0]?.id ?? null;
  const replaceObject = async (version = 1, sha = SHA.v1) => {
    await as(db, null);
    const path = await pathOf(version, sha);
    await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [path]);
    await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}')", [path]);
  };

  test('the attestation binds the stored object; publishing refuses when it is gone or was replaced (P3SOL-12)', async () => {
    await expect(attest(MANIFEST, { stored: false })).rejects.toThrow(/not stored at its path/);
    const object = await store();
    await attest(MANIFEST, { stored: false });
    expect((await db.query('SELECT object_id FROM admin.checked_behaviour_workbook WHERE study_id = $1', [STUDY])).rows).toEqual([{ object_id: object }]);
    await replaceObject();
    await expect(publish()).rejects.toThrow(/gone or was replaced/);
    await db.query("DELETE FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [await pathOf(1, SHA.v1)]);
    await expect(publish()).rejects.toThrow(/gone or was replaced/);
    expect((await db.query('SELECT count(*)::int AS n FROM admin.behaviour_dataset WHERE study_id = $1', [STUDY])).rows[0].n).toBe(0);
  });

  test('signing needs the server read-back of the same object for this signer within ten minutes (P3ASTRA-3)', async () => {
    await attest();
    const bid = await publish();
    // An eligible signer calling the database directly, without the server's read-back, is refused.
    await expect(sign(bid, SHA.v1, U.owner, { checked: false })).rejects.toThrow(/not read back by the Admin server/);
    // Another signer's read-back does not count; the read-back itself is service-role only and for signers only.
    await readBack(bid, U.admin);
    await expect(sign(bid, SHA.v1, U.owner, { checked: false })).rejects.toThrow(/not read back/);
    await expect(readBack(bid, U.operator)).rejects.toThrow(/eligible release signer only/);
    await expect(readBack(bid, U.owner, SHA.v2)).rejects.toThrow(/does not match the digest/);
    await as(db, U.owner);
    await expect(db.query('SELECT admin.record_checked_behaviour_bytes($1, $2, $3)', [U.owner, bid, SHA.v1])).rejects.toThrow(/permission denied/);
    await as(db, null);
    // A read-back older than ten minutes does not count.
    await db.query("INSERT INTO admin.checked_behaviour_bytes(client_id, behaviour_dataset_id, object_id, sha256, checked_for, created_at) VALUES ($1, $2, $3, $4, $5, now() - interval '11 minutes')",
      [C.A, bid, await objectOf(), SHA.v1, U.owner]);
    await expect(sign(bid, SHA.v1, U.owner, { checked: false })).rejects.toThrow(/not read back/);
    // The object replaced after the read-back: refused, and the read-back itself refuses a replaced object.
    await readBack(bid, U.owner);
    await replaceObject();
    await expect(sign(bid, SHA.v1, U.owner, { checked: false })).rejects.toThrow(/not read back|gone or was replaced/);
    await expect(readBack(bid, U.owner)).rejects.toThrow(/gone or was replaced/);
    expect(await version(bid)).toEqual({ status: 'built', released: false, signatures: 0 });
  });

  test('the full identifier scan runs in the transaction: a condition P31D7 carries a new code P-31 (P3SOL-10, P3ASTRA-4)', async () => {
    await db.query("UPDATE admin.visit_condition SET conditions = '{P31D7}' WHERE visit_id = $1", [V.d0]).catch(async () => {
      await db.exec('ALTER TABLE admin.visit_condition DISABLE TRIGGER USER');
      await db.query("UPDATE admin.visit_condition SET conditions = '{P31D7}' WHERE visit_id = $1", [V.d0]);
      await db.exec('ALTER TABLE admin.visit_condition ENABLE TRIGGER USER');
    });
    const manifest = manifestOf({ ...D0, conditions: ['Control', 'P31D7'] }, D2, DONOR);
    await attest(manifest);
    const bid = await publish();
    // A patient code registered after the publish: the signature refuses it (the attestation would have, too).
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'P-31')", [C.A]);
    await expect(sign(bid)).rejects.toMatchObject({ code: 'BH409', detail: expect.stringContaining('DR001:condition_code') });
    await expect(attest(manifest, { version: 2, sha: SHA.v2 })).rejects.toMatchObject({ code: 'BH409', detail: expect.stringContaining('DR001:condition_code') });
  });

  test.each(UNIT_SCAN_CASES)('the SQL scan reads %s against %s as the server does (%s)', async (unit, code, carries) => {
    const row = (await db.query(`SELECT admin.person_key($2) = ANY (admin.behaviour_unit_keys($1)) AS hit`, [unit, code])).rows[0];
    expect(row.hit).toBe(carries);
  });

  test('a manifest that lists one condition twice is malformed (P3SOL-1)', async () => {
    await expect(attest(manifestOf({ ...D0, conditions: ['Control', 'Control'] }, D2, DONOR))).rejects.toThrow(/malformed/);
  });

  test('signed-in users get no link or listing of the behaviour folder and no read of a withdrawn version (P3ASTRA-2)', async () => {
    await attest();
    const bid = await publish();
    const path = await pathOf(1, SHA.v1);
    const lipidPath = (await db.query('SELECT storage_path FROM admin.study_dataset WHERE id = $1', [id(121)])).rows[0].storage_path;
    await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}') ON CONFLICT DO NOTHING", [lipidPath]);
    const fresh = await pathOf(2, SHA.v3);
    await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, '{}')", [fresh]);
    const sees = async (user, operation, name) => {
      await db.exec('RESET ROLE');
      await db.exec('BEGIN');
      try {
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('storage.operation', $2, true), set_config('role', 'authenticated', true)", [user, operation]);
        return (await db.query("SELECT name FROM storage.objects WHERE bucket_id = 'admin-files' AND name = $1", [name])).rows.length === 1;
      } finally { await db.exec('COMMIT'); await as(db, null); }
    };
    for (const op of ['storage.object.sign', 'storage.object.sign_many', 'storage.object.list']) {
      expect(await sees(U.operator, op, path), op).toBe(false);
      expect(await sees(U.operator, op, fresh), op).toBe(false);
      expect(await sees(U.operator, op, lipidPath), `lipid ${op}`).toBe(true);
    }
    expect(await sees(U.operator, DOWNLOAD, path)).toBe(true);
    expect(await sees(U.operator, DOWNLOAD, fresh)).toBe(true);
    await as(db, U.admin);
    await db.query("SELECT admin.withdraw_behaviour_dataset($1, 'synthetic reason')", [bid]);
    await as(db, null);
    expect(await sees(U.operator, DOWNLOAD, path)).toBe(false);
    expect(await sees(U.owner, DOWNLOAD, path)).toBe(false);
    expect(await sees(U.operator, DOWNLOAD, lipidPath)).toBe(true);
  });

  test('the snapshot gives each patient its own sample terms, for the allocator (P3SOL-8, P3ASTRA-7)', async () => {
    await db.query("UPDATE admin.sample SET patient_term = 'Pt 41' WHERE id = $1", [SAMPLE]);
    await as(db, U.operator);
    const snap = (await db.query('SELECT admin.behaviour_build_snapshot($1) AS s', [STUDY])).rows[0].s;
    expect(snap.patient_terms).toEqual([[P.one, 'Pt 41']]);
  });
});

// Lipidomics does not change by a byte (behaviour-admin.md sections 1 and 9): every function, table, trigger, policy and
// grant that existed after 0068 is the same after 0078 (except the two bridge functions 0078 replaces on purpose), and the
// lipid lookups give the same rows and decisions on the same seed.
describe('lipidomics untouched', () => {
  let before;
  beforeEach(async () => {
    before = await freshDb({ seed: false, before: '0078' });
    await seedAll(before);
    // Across 0078 only: later migrations (0079-0081, W4c) change lipidomics on purpose (build_dataset, exclusion_read).
    db = await freshDb({ seed: false, before: '0079' });
    await seedAll(db);
  });
  afterEach(async () => { await before?.close(); before = undefined; });

  const both = async (fn) => [await fn(before), await fn(db)];
  const REPLACED = ['admin.atlas_expectations()', 'admin.set_visit_conditions(uuid,text[])'];

  test('every function that existed keeps its definition and ACL, the two replaced bridge functions keep their ACL', async () => {
    const read = async (d) => (await d.query(`SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def, p.proacl::text AS acl
      FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.prokind = 'f' ORDER BY 1`)).rows;
    const [old, now] = await both(read);
    const after = new Map(now.map((r) => [r.fn, r]));
    for (const r of old) {
      expect(after.has(r.fn), r.fn).toBe(true);
      expect(after.get(r.fn).acl, r.fn).toBe(r.acl);
      if (!REPLACED.includes(r.fn.replace(/ /g, ''))) expect(after.get(r.fn).def, r.fn).toBe(r.def);
    }
    for (const fn of ['admin.nexo_dataset(uuid)', 'admin.nexo_dataset_for_caller(uuid)', 'admin.nexo_datasets_for_caller()', 'admin.nexo_dataset_reopen(uuid,uuid)',
      'admin.is_nexo_object(text)', 'admin.is_nexo_reopen_object(text)', 'admin.publish_study_dataset(uuid,integer,text,text,uuid[],integer,integer)', 'admin.sign_dataset(uuid,text,text)']) {
      expect(old.some((r) => r.fn.replace(/ /g, '') === fn.replace(/ /g, '')), fn).toBe(true);
    }
  });

  test('every table keeps its columns, triggers, policies and grants; every Storage policy is kept', async () => {
    const read = async (d) => ({
      columns: (await d.query("SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'admin' ORDER BY 1, 2")).rows,
      triggers: (await d.query("SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'admin'::regnamespace AND NOT t.tgisinternal ORDER BY 1, 2")).rows,
      policies: (await d.query("SELECT schemaname, tablename, policyname, cmd, roles::text, qual, with_check FROM pg_policies WHERE schemaname IN ('admin', 'storage') ORDER BY 1, 2, 3")).rows,
      acl: (await d.query("SELECT relname, relacl::text AS acl FROM pg_class WHERE relnamespace = 'admin'::regnamespace AND relkind = 'r' ORDER BY 1")).rows,
      constraints: (await d.query("SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = 'admin'::regnamespace ORDER BY 1, 2")).rows,
    });
    const [old, now] = await both(read);
    const key = (o) => JSON.stringify(o);
    for (const part of Object.keys(old)) {
      const after = new Set(now[part].map(key));
      for (const row of old[part]) expect(after.has(key(row)), `${part} ${key(row)}`).toBe(true);
    }
    // Nothing new on an existing table.
    const tables = new Set(old.columns.map((r) => r.table_name));
    expect(now.columns.filter((r) => tables.has(r.table_name)).length).toBe(old.columns.length);
    expect(now.triggers.filter((r) => tables.has(r.relname)).length).toBe(old.triggers.length);
  });

  test('atlas_expectations keeps every key and rule of lab/main 0066 (an archived visit is withdrawn) and adds conditions (P3ASTRA-1)', async () => {
    const rows = async (d) => { await as(d, null); return (await d.query("SELECT admin.atlas_expectations()->'rows' AS r")).rows[0].r; };
    // Two tubes of one synthetic patient, the first visit archived, on both databases.
    for (const d of [before, db]) {
      await as(d, null);
      await d.query('INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)', [P.one, C.A, 'P-41']);
      await d.exec('ALTER TABLE admin.visit DISABLE TRIGGER guard_atlas_visit');
      for (const [vid, day, token, issue] of [[V.d0, 0, 'T-BCDF2', ISSUE.d0], [V.d2, 2, 'T-BCDF3', ISSUE.d2]]) {
        await d.query(`INSERT INTO admin.visit(id, client_id, patient_id, day, tube_token, tube_issue, received_on, requested_for)
                       VALUES ($1, $2, $3, $4, $5, $6, '2099-02-01', '{behaviour_atlas}')`, [vid, C.A, P.one, day, token, issue]);
      }
      await d.exec('ALTER TABLE admin.visit ENABLE TRIGGER guard_atlas_visit');
      await d.query("UPDATE admin.visit SET archived_at = now(), archived_reason = 'synthetic' WHERE id = $1", [V.d0]);
    }
    const [old, now] = [await rows(before), await rows(db)];
    expect(old.some((r) => r.state === 'withdrawn' && r.reason === 'archived')).toBe(true);
    expect(now.map(({ conditions, ...rest }) => rest)).toEqual(old);
    expect(now.every((r) => Array.isArray(r.conditions))).toBe(true);
  });

  test('installing 0078 advances the registry revision in its own transaction (P3ASTRA-8)', async () => {
    await as(before, null);
    const rev = async () => BigInt((await before.query('SELECT revision::text AS r FROM admin.atlas_registry_revision')).rows[0].r);
    const was = await rev();
    await applyMigrations(before, '0078');
    expect(await rev()).toBeGreaterThan(was);
  });

  test('the lipid lookups give the same rows and Storage decisions (golden results)', async () => {
    const ids = [id(109), id(209), id(121), id(221), id(132), id(232), id(999)];
    const golden = async (d) => {
      const out = {};
      await setNexoAccess(d, C.A, true);
      for (const user of [U.owner, U.operator, U.aReq, U.bReq, U.member]) {
        await as(d, user);
        out[`list ${user}`] = (await d.query('SELECT * FROM admin.nexo_datasets_for_caller()')).rows;
        for (const x of ids) out[`caller ${user} ${x}`] = (await d.query('SELECT * FROM admin.nexo_dataset_for_caller($1)', [x])).rows;
      }
      await d.exec('RESET ROLE');
      await d.query("SELECT set_config('request.jwt.claim.sub', '', false)");
      await d.exec('SET ROLE nexo_reader');
      for (const x of ids) out[`nexo ${x}`] = (await d.query('SELECT * FROM admin.nexo_dataset($1)', [x])).rows;
      const paths = ['datasets/x.xlsx', `${C.A}/STD001/study-datasets/${'3'.repeat(64)}/study-dataset-v1.xlsx`,
        `${C.A}/STD001/behaviour-datasets/${'5'.repeat(64)}/behaviour-dataset-v1.xlsx`, `${C.B}/STD002/behaviour-datasets/${'6'.repeat(64)}/behaviour-dataset-v1.xlsx`];
      for (const p of paths) out[`object ${p}`] = (await d.query('SELECT admin.is_nexo_object($1) AS o, admin.is_nexo_reopen_object($1) AS r', [p])).rows;
      for (const x of ids) out[`reopen ${x}`] = (await d.query('SELECT * FROM admin.nexo_dataset_reopen($1, $2)', [x, U.operator])).rows;
      await as(d, null);
      return out;
    };
    // Times are when each seed ran (now()); everything else must be equal.
    const timeless = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'released_at' ? 'time' : v)));
    const [old, now] = (await both(golden)).map(timeless);
    expect(now).toEqual(old);
    expect(Object.values(now).flat().some((r) => r && (r.dataset_id === id(132) || r.dataset_id === id(232)))).toBe(false);
  });
});

// The manifest digest is the sha256 of jsonb's text form, which the Admin server reproduces (frontends/admin
// src/lib/behaviour-dataset-build.ts canonicalJson, pinned by the same literal in tests/behaviour-dataset-build.test.ts).
describe('canonical manifest JSON', () => {
  test('jsonb orders keys by length then bytes, with ", " and ": "', async () => {
    db = await freshDb({ seed: false });
    const text = '{"day": null, "group": "A", "status": "x", "draw_id": "DR001", "conditions": ["Control"]}';
    const row = (await db.query(`SELECT $1::jsonb::text AS t, admin.behaviour_manifest_sha256($1::jsonb) AS d`,
      ['{"status":"x","day":null,"group":"A","conditions":["Control"],"draw_id":"DR001"}'])).rows[0];
    expect(row.t).toBe(text);
    const { createHash } = await import('node:crypto');
    expect(row.d).toBe(createHash('sha256').update(text).digest('hex'));
  });
});

// Replay-safe (the admin-migration rule; 0058's, 0059's and 0062's replay tests apply every later file again): applied a
// second time over a seeded database, 0078 changes no definition, grant, policy, trigger or row.
test('0078 is replay-safe: applied again, definitions, grants, policies, triggers, rows and the Atlas revision are unchanged', async () => {
  db = await freshDb();
  await as(db, null);
  const state = async () => (await db.query(`SELECT
      (SELECT json_agg(json_build_object('f', p.oid::regprocedure::text, 'def', pg_get_functiondef(p.oid), 'acl', p.proacl::text) ORDER BY p.oid::regprocedure::text)
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'admin' AND p.prokind = 'f') AS functions,
      (SELECT json_agg(json_build_object('t', c.relname, 'acl', c.relacl::text, 'rls', c.relrowsecurity) ORDER BY c.relname)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'admin' AND c.relkind = 'r') AS tables,
      (SELECT json_agg(json_build_object('p', schemaname || '.' || tablename || '.' || policyname, 'q', qual, 'c', with_check, 'r', roles::text) ORDER BY schemaname, tablename, policyname)
         FROM pg_policies) AS policies,
      (SELECT json_agg(tgrelid::regclass::text || '.' || tgname ORDER BY tgrelid::regclass::text, tgname) FROM pg_trigger WHERE NOT tgisinternal) AS triggers,
      (SELECT json_agg(indexrelid::regclass::text ORDER BY indexrelid::regclass::text) FROM pg_index) AS indexes,
      (SELECT json_build_object('versions', (SELECT json_agg(b ORDER BY b.id) FROM admin.behaviour_dataset b),
                                'draws', (SELECT count(*) FROM admin.behaviour_draw), 'signatures', (SELECT count(*) FROM admin.behaviour_signature),
                                'checked', (SELECT count(*) FROM admin.checked_behaviour_workbook), 'changes', (SELECT count(*) FROM admin.behaviour_change),
                                -- the Atlas answer with its revision: a replay recreates the same code, so W3's revision_only_on_change
                                -- (0077, ASTR14) skips 0078's bump.
                                'registry', admin.atlas_expectations())) AS rows`)).rows[0];
  const before = await state();
  expect(before.rows.versions.length).toBeGreaterThan(0);
  await applyMigrations(db, '0078');
  expect(await state()).toEqual(before);
});

// G5.7 (P3ASTRA-9): run outside one transaction (statement by statement, as psql without -1 does), 0078 installs
// nothing: its guard turns the session read-only, so no privileged function is ever visible half-installed.
test('0078 outside one transaction installs nothing: the session turns read-only at the guard', async () => {
  db = await freshDb({ seed: false, before: '0078' });
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(new URL('../migrations/0078_behaviour_dataset.sql', import.meta.url), 'utf8');
  const first = text.indexOf('SELECT set_config(\'lab.behaviour_0078_xact\'');
  const guardEnd = text.indexOf('END $$;', first) + 'END $$;'.length;
  const [mark, guard] = [text.slice(first, text.indexOf(';', first) + 1), text.slice(text.indexOf(';', first) + 1, guardEnd)];
  await db.exec(mark); // its own transaction, as psql sends it
  await db.exec(guard);
  expect((await db.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('on');
  await expect(db.exec(text.slice(guardEnd))).rejects.toThrow(/read-only transaction/);
  await db.exec('SET default_transaction_read_only = off');
  expect((await db.query("SELECT to_regclass('admin.behaviour_dataset') IS NULL AS absent, to_regprocedure('admin.record_checked_behaviour_workbook(uuid,uuid,int,text,int,jsonb,jsonb)') IS NULL AS fn")).rows[0])
    .toEqual({ absent: true, fn: true });
});

// G8.5 (CANDASTRA-4): a patient code or patient term the client acquires after the build, embedded inside a longer
// registered condition, blocks the signature (and any later attestation): the re-check reads every manifest condition
// other than Control against the client's codes and terms as the Atlas export check reads known codes (P0-ANSWERS G4.1),
// substring after case folding, literal or zero-normalised. The same cases are pinned against the server's
// conditionEmbedsIdentifier in frontends/admin/tests/behaviour-dataset-build.test.ts (EMBED_CASES).
// [condition, the client's code or term, embedded]
export const EMBED_CASES = [
  ['TL0259X', 'TL-0259', true], ['IL6P31x', 'P-31', true], ['SerumP01', 'P0', true], ['LPSp007', 'P-7', true], ['TL0259', 'tl 259', true],
  ['XDonor031', 'Donor-31', true], ['fMLPpatient31', 'Patient-031', true], ['mousealphabet', 'mouse alpha', true], ['P31', 'P-3', true],
  ['LPS+P31', 'P-31', true], ['LTB4', 'Patient-4', false], ['IL31', '31', false], ['Nacl', 'n/a', false], ['Control', 'ON', false],
  ['TL0259', 'Patient-31', false], ['TL0259', '', false],
];
describe('G8.5: an identifier embedded in a registered condition blocks signing (CANDASTRA-4)', () => {
  beforeEach(setup);

  test('a patient code assigned after the publish and embedded in TL0259 refuses the signature', async () => {
    await attest();
    const bid = await publish();
    // L-025 is neither a whole unit nor a person read in one: only a substring of TL0259.
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'L-025')", [C.A]);
    await expect(sign(bid)).rejects.toMatchObject({ code: 'BH409', detail: 'DR001:condition_code' });
    expect(await version(bid)).toEqual({ status: 'built', released: false, signatures: 0 });
    await expect(attest(MANIFEST, { version: 2, sha: SHA.v2 })).rejects.toMatchObject({ code: 'BH409', detail: 'DR001:condition_code' });
  });

  test('a sample patient term embedded in its zero-normalised form (tl 259 in TL0259) refuses the signature', async () => {
    await attest();
    const bid = await publish();
    await db.query("INSERT INTO admin.sample(client_id, order_id, shipment_id, full_name, patient_term) VALUES ($1, $2, $3, 'Other_3', 'tl 259')", [C.A, ORDER, SHIPMENT]);
    await expect(sign(bid)).rejects.toMatchObject({ code: 'BH409', detail: 'DR001:condition_code' });
    expect(await version(bid)).toEqual({ status: 'built', released: false, signatures: 0 });
  });

  test('Control and codes that are not embedded still sign', async () => {
    await attest();
    const bid = await publish();
    await db.query("INSERT INTO admin.patient(client_id, code) VALUES ($1, 'NTRO'), ($1, 'P-259')", [C.A]);
    await sign(bid);
    expect(await version(bid)).toEqual({ status: 'released', released: true, signatures: 1 });
  });

  test.each(EMBED_CASES)('admin.behaviour_condition_embeds reads %s against %s as the server does (%s)', async (condition, text, embedded) => {
    const row = (await db.query('SELECT admin.behaviour_condition_embeds($1, ARRAY[$2]::text[]) AS hit', [condition, text])).rows[0];
    expect(row.hit).toBe(embedded);
  });
});
