// Shared test harness: fresh in-memory PGlite, auth stub, migrations, synthetic seed.
// All data here is synthetic. No lab data.
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');

export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Users. Lab roles: owner/admin/operator see all clients; a lab "member" does not.
export const U = {
  owner: id(1), admin: id(2), operator: id(3), member: id(4),
  aAdmin: id(11), aReq: id(12), aView: id(13),
  bReq: id(21),
  both: id(30), // requester in client A and viewer in client B
};
export const C = { A: id(100), B: id(200) };

// Every table that carries client data, with the column naming the client.
export const CLIENT_TABLES = {
  client: 'id', client_member: 'client_id', order: 'client_id', shipment: 'client_id',
  sample: 'client_id', aliquot: 'client_id', box_position: 'client_id', exclusion: 'client_id',
  injection: 'client_id', name_map: 'client_id', dataset: 'client_id', signature: 'client_id',
  job: 'client_id', audit_event: 'client_id', deliverable: 'client_id', shipment_tube: 'client_id',
  study: 'client_id', patient: 'client_id', visit: 'client_id', sample_destination: 'client_id', clinical_workbook: 'client_id',
  client_pseudonym: 'client_id', checked_workbook: 'client_id', dataset_privacy: 'client_id', sample_link_refusal: 'client_id',
  checked_behaviour_workbook: 'client_id', behaviour_dataset: 'client_id', behaviour_draw: 'client_id', behaviour_change: 'client_id',
  behaviour_signature: 'client_id', checked_behaviour_bytes: 'client_id',
  visit_box_position: 'client_id', partner_shipment_item: 'client_id',
};
// Lab-only tables: no client member reads a row of them, not even of its own client (0004 instrument, 0054
// visit_comment, 0055 visit_atlas_exclusion: the reason a tube is left out of the Atlas is the lab's; 0056 patient and
// visit, which stay in CLIENT_TABLES for the per-client seed and staff checks; 0058 client_pseudonym, checked_workbook
// and dataset_privacy, likewise; 0067 sample_link_refusal, why the lab's link of a sample was refused; 0075
// audit_redaction, the columns whose values the audit trail leaves out; 0080 exclusion, whose note is the lab's; 0082
// visit_box_position, where a received tube is, and partner_shipment with its partner_shipment_item, what left for the
// partner centre).
export const LAB_ONLY_TABLES = ['lab_staff', 'instrument', 'result_file', 'visit_comment', 'visit_atlas_exclusion', 'patient', 'visit', 'client_pseudonym',
  'checked_workbook', 'dataset_privacy', 'visit_condition', 'sample_link_refusal', 'result_review', 'audit_redaction', 'exclusion',
  // 0078: behaviour datasets are lab-only rows; client members reach a signed version only through the Nexo lookups.
  'checked_behaviour_workbook', 'behaviour_dataset', 'behaviour_draw', 'behaviour_change', 'behaviour_signature', 'checked_behaviour_bytes',
  'visit_box_position', 'partner_shipment', 'partner_shipment_item'];

export const ALL_TABLES = [
  'client', 'client_member', 'lab_staff', 'instrument', 'panel', 'order', 'shipment', 'sample',
  'aliquot', 'box_position', 'exclusion', 'batch', 'batch_version', 'injection', 'result_file',
  'name_map', 'dataset', 'signature', 'audit_event', 'job', 'release_policy', 'invitation', 'shipping_instructions', 'access_request', 'deliverable',
  'client_contact', 'notification_pref', 'notification_log', 'shipment_tube', 'panel_rate', 'order_draft', 'instrument_profile', 'notification_rule', 'notification_event',
  'freezer', 'freezer_rack', 'storage_box_location', 'study', 'patient', 'visit', 'sample_destination', 'clinical_workbook', 'clinical_workbook_sync',
  'client_clinical_source', 'client_clinical_sync', 'study_dataset', 'atlas_registry_revision', 'visit_comment', 'visit_atlas_exclusion',
  'client_pseudonym', 'checked_workbook', 'dataset_privacy', 'reception_request', 'visit_condition', 'sample_link_refusal', 'lipidomics_request_move',
  'clinical_field_hold', 'result_review', 'public_rate_limit',
  'audit_redaction', 'notification_pseudonym_key', 'atlas_registry_revision_log',
  'checked_behaviour_workbook', 'behaviour_dataset', 'behaviour_draw', 'behaviour_change', 'behaviour_signature', 'checked_behaviour_bytes',
  'visit_box_position', 'partner_shipment', 'partner_shipment_item', 'notification_outbox',
];
// Append-only records with their own refusal triggers and no zz_audit (audit_event since 0003, notification_log 0028).
export const APPEND_ONLY = ['audit_event', 'notification_log'];
// Internal state updated by triggers and covered by its own tests; visit_comment (0054): the lab's comment on a tube,
// kept out of the audit trail on purpose (its own comment_by and comment_at say who and when); reception_request (0061):
// a reception's idempotency key and first answer, written by admin.receive_tube beside the audited visit;
// visit_condition (0065): a tube's conditions, written once (its own set_by and set_at say who and when);
// lipidomics_request_move (0068): a merge's leave to move a Lipidomics request, read only inside that merge;
// clinical_field_hold (0071, replacing 0070's clinical_correction_hold): the fields a correction held, each written
// beside its correction's audit row; its DELETE guard is per statement, so it needs no seed row.
// result_review (0072): the file under review (accepting it writes the audited result_file); public_rate_limit (0072):
// counters of the public forms, keyed by hashes.
// notification_pseudonym_key (0075): the salt of the notification pseudonyms, never copied into the audit trail;
// atlas_registry_revision_log (0076): the first revision of each transaction that moved it, written by the bump trigger.
// notification_outbox (0085): pending emails, whose event text is cleared once sent (an audit copy would keep it).
export const UNAUDITED = [...APPEND_ONLY, 'atlas_registry_revision', 'visit_comment', 'reception_request', 'visit_condition', 'lipidomics_request_move',
  'clinical_field_hold', 'result_review', 'public_rate_limit', 'notification_pseudonym_key', 'atlas_registry_revision_log', 'notification_outbox'];

const migrations = () => readdirSync(root + 'migrations').filter((f) => f.endsWith('.sql')).sort();

// before: stop before the migration whose file name starts with it (no seed then), to test a migration on older data
// with applyMigrations(db, before).
export async function freshDb({ seed = true, before = null } = {}) {
  const db = new PGlite();
  await db.exec(read('test/auth_stub.sql'));
  await db.exec(read('test/pilot_stub.sql')); // Team's library tables live in the same database
  await db.exec(read('test/storage_stub.sql')); // so does Supabase Storage (bucket admin-files, 0006)
  for (const f of migrations()) {
    if (before && f >= before) return db;
    await db.exec(read('migrations/' + f));
  }
  if (seed) await seedAll(db);
  return db;
}
// until: stop before the migration whose file name starts with it, to test one migration alone.
export async function applyMigrations(db, from, until = null) {
  for (const f of migrations().filter((f) => f >= from && (!until || f < until))) await db.exec(read('migrations/' + f));
}

// Switch identity. `null` = migration owner (superuser, bypasses RLS, auth.uid() is null).
// Anything else = the non-superuser `authenticated` role with that JWT subject.
export async function as(db, user) {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
  if (user) await db.exec('SET ROLE authenticated');
}

export const count = async (db, sql, params = []) =>
  (await db.query(`SELECT count(*)::int AS n FROM (${sql}) q`, params)).rows[0].n;

// Populate every table, for two clients, as the migration owner.
export async function seedAll(db) {
  await as(db, null);
  for (const [key, u] of Object.entries(U)) await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [u, `${key.toLowerCase()}@example.test`]);
  const q = (sql, p) => db.query(sql, p);
  for (const [u, role] of [[U.owner, 'owner'], [U.admin, 'admin'], [U.operator, 'operator'], [U.member, 'member']]) {
    await q('INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ($1, $2, $2)', [u, role]);
  }
  await q("INSERT INTO admin.instrument(id, name, model) VALUES ($1, 'QQQ-1', 'Triple quad')", [id(500)]);
  await q("INSERT INTO admin.panel(id, instrument_id, name, dataset_type) VALUES ($1, $2, 'Global panel', 'global')", [id(501), id(500)]);
  // 0035: the active instrument profile of QQQ-1 (id 502), with its blank and QC rules.
  await q("INSERT INTO admin.instrument_profile(id, instrument_id, name, is_active, software, blanks_at_start, pooled_qc_every) VALUES ($1, $2, 'QQQ-1 profile', true, 'Synthetic acquisition software', 2, 8)", [id(502), id(500)]);

  await q("INSERT INTO admin.client(id, name, kind) VALUES ($1, 'Synthetic Lab Alpha', 'pi_lab'), ($2, 'Synthetic Company Beta', 'company')", [C.A, C.B]);
  for (const [c, u, r] of [[C.A, U.aAdmin, 'client_admin'], [C.A, U.aReq, 'requester'], [C.A, U.aView, 'viewer'],
    [C.B, U.bReq, 'requester'], [C.A, U.both, 'requester'], [C.B, U.both, 'viewer']]) {
    await q('INSERT INTO admin.client_member(client_id, user_id, role) VALUES ($1, $2, $3)', [c, u, r]);
  }

  // Per client k = 1 (A) or 2 (B): ids k01..k11
  for (const [k, c] of [[1, C.A], [2, C.B]]) {
    const b = k * 100;
    await q("INSERT INTO admin.\"order\"(id, client_id, panel_id, title, matrix) VALUES ($1, $2, $3, 'Synthetic order', 'plasma')", [id(b + 1), c, id(501)]);
    await q("INSERT INTO admin.shipment(id, client_id, order_id, carrier, condition) VALUES ($1, $2, $3, 'courier', 'ok')", [id(b + 2), c, id(b + 1)]);
    await q("INSERT INTO admin.sample(id, client_id, order_id, shipment_id, full_name, group1_term) VALUES ($1, $2, $3, $4, 'Ctrl_1', 'Ctrl'), ($5, $2, $3, $4, 'Trt_1', 'Trt')", [id(b + 3), c, id(b + 1), id(b + 2), id(b + 4)]);
    await q('INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ($1, $2, $3)', [id(b + 5), c, id(b + 3)]);
    await q("INSERT INTO admin.box_position(id, client_id, aliquot_id, box, position) VALUES ($1, $2, $3, $4, 'A1')", [id(b + 6), c, id(b + 5), `BOX-${k}`]);
    await q("INSERT INTO admin.exclusion(id, client_id, sample_id, reason) VALUES ($1, $2, $3, 'haemolysed')", [id(b + 7), c, id(b + 4)]);
    await q("INSERT INTO admin.name_map(id, client_id, export_name, clean_name) VALUES ($1, $2, 'PC(14:0_16:0)+AcO', 'PC 14:0_16:0')", [id(b + 8), c]);
    await q("INSERT INTO admin.job(id, client_id, kind) VALUES ($1, $2, 'build_dataset')", [id(b + 11), c]);
    // 0032: the first sample's tube checked in, intact, in box RCV-k A1 (id k14).
    await q("INSERT INTO admin.shipment_tube(id, client_id, shipment_id, sample_id, condition, box, position) VALUES ($1, $2, $3, $4, 'intact', $5, 'A1')", [id(b + 14), c, id(b + 2), id(b + 3), `RCV-${k}`]);
    // 0043: a follow-up study (id k15) with one pseudonymous patient (k16) and its baseline visit (k17); no order in it.
    await q("INSERT INTO admin.study(id, client_id, title) VALUES ($1, $2, 'Synthetic follow-up')", [id(b + 15), c]);
    // 0047: the patient is the client's (no study on the patient); it is in the study through its samples' orders.
    await q("INSERT INTO admin.patient(id, client_id, code) VALUES ($1, $2, $3)", [id(b + 16), c, `SYN-00${k}`]);
    await q("INSERT INTO admin.visit(id, client_id, patient_id, day, label) VALUES ($1, $2, $3, 0, 'Baseline')", [id(b + 17), c, id(b + 16)]);
    // 0044: the first sample (k03) was drawn at that visit and goes to the Behaviour Atlas (id k18, code SYN-00k-D0).
    await q('UPDATE admin.sample SET visit_id = $1 WHERE id = $2', [id(b + 17), id(b + 3)]);
    await q("INSERT INTO admin.sample_destination(id, client_id, sample_id, destination, marked_by) VALUES ($1, $2, $3, 'behaviour_atlas', $4)", [id(b + 18), c, id(b + 3), U.operator]);
    // 0055: that visit's exclusion from the Atlas (id k22, lab-only), written directly by the owner (the function needs a
    // request). Skipped on a database seeded before 0055 (atlas_bridge.test.js seeds one stopped before 0051).
    if ((await q("SELECT to_regclass('admin.visit_atlas_exclusion') IS NOT NULL AS ok")).rows[0].ok) await q("INSERT INTO admin.visit_atlas_exclusion(id, client_id, visit_id, seq, excluded, reason, note, created_by) VALUES ($1, $2, $3, 1, true, 'other', 'Synthetic seeded exclusion', $4)", [id(b + 22), c, id(b + 17), U.operator]);
    // 0045: the study's clinical workbook applied once (id k19; only its hash is ever kept).
    await q("INSERT INTO admin.clinical_workbook(id, client_id, study_id, sha256, applied_at, applied_by) VALUES ($1, $2, $3, $4, now(), $5)", [id(b + 19), c, id(b + 15), String(k).repeat(64), U.operator]);
    // 0046: the automatic sync read it (timestamps only).
    await q('INSERT INTO admin.clinical_workbook_sync(study_id, checked_at) VALUES ($1, now())', [id(b + 15)]);
    // 0047: the same hash at client level (id k20), the client's sync state, and its hospital workbook source (on for A,
    // off for B; a synthetic SharePoint site and file GUID).
    await q("INSERT INTO admin.clinical_workbook(id, client_id, sha256, applied_at, applied_by) VALUES ($1, $2, $3, now(), $4)", [id(b + 20), c, String(k).repeat(64), U.operator]);
    await q('INSERT INTO admin.client_clinical_sync(client_id, checked_at) VALUES ($1, now())', [c]);
    await q("INSERT INTO admin.client_clinical_source(client_id, site, file_id, enabled, set_by) VALUES ($1, $2, $3, $4, $5)",
      [c, `https://synthetic${k}-my.sharepoint.com/personal/synthetic_person_${k}`, `0a1b2c3d-0000-4000-8000-00000000000${k}`, k === 1, U.admin]);
  }
  // 0054: the lab's comment on client B's visit (lab-only); a database stopped before 0054 has no such table.
  if ((await q("SELECT to_regclass('admin.visit_comment') IS NOT NULL AS present")).rows[0].present) {
    await q("INSERT INTO admin.visit_comment(visit_id, comment, comment_by, comment_at) VALUES ($1, 'Synthetic lab comment', $2, now())", [id(217), U.operator]);
  }
  // 0065: the conditions of client B's visit (lab-only); a database stopped before 0065 has no such table.
  if ((await q("SELECT to_regclass('admin.visit_condition') IS NOT NULL AS present")).rows[0].present) {
    await q("INSERT INTO admin.visit_condition(visit_id, conditions, set_by) VALUES ($1, '{Vehicle}', $2)", [id(217), U.operator]);
  }
  // 0058: each client's patient (k16) carries PX-01 and the client's own term "patient:7" (a sample without a visit) PX-02
  // (ids k23, k24; lab-only; as the migration owner, the app goes through admin.assign_client_pseudonyms). A database
  // stopped before 0058 has no such table.
  if ((await q("SELECT to_regclass('admin.client_pseudonym') IS NOT NULL AS present")).rows[0].present) {
    for (const [k, c] of [[1, C.A], [2, C.B]]) {
      await q('INSERT INTO admin.client_pseudonym(id, client_id, patient_id, number) VALUES ($1, $2, $3, 1)', [id(k * 100 + 23), c, id(k * 100 + 16)]);
      await q("INSERT INTO admin.client_pseudonym(id, client_id, term_key, number) VALUES ($1, $2, 'patient:7', 2)", [id(k * 100 + 24), c]);
    }
  }
  // 0061: one reception's idempotency key and its first answer (synthetic digest); a database stopped before 0061 has no
  // such table.
  if ((await q("SELECT to_regclass('admin.reception_request') IS NOT NULL AS present")).rows[0].present) {
    await q("INSERT INTO admin.reception_request(request_key, actor, fingerprint, result) VALUES ($1, $2, md5('synthetic'), '{}')", [id(990), U.operator]);
  }
  // 0072: a discarded results review of order 101 and one public form counter, so every table has a row.
  if ((await q("SELECT to_regclass('admin.result_review') IS NOT NULL AS present")).rows[0].present) {
    await q("INSERT INTO admin.result_review(created_by, order_id, storage_path, sha256, summary, status, decided_at, bytes_released_at) VALUES ($1, $2, $3, $4, '{}', 'discarded', now(), now())",
      [U.operator, id(101), `${C.A}/ORD001/seed/review.txt`, 'd'.repeat(64)]);
    await q("INSERT INTO admin.public_rate_limit(scope, key_hash, window_start, hits) VALUES ('access_request:ip', $1, now(), 1)", ['e'.repeat(64)]);
  }
  // 0082: each client's received tube (visit k17) was put in box TUBE-k position A1 (id k30); one shipment to a partner
  // centre (id 960), not confirmed yet, holds client A's tube (id 961), so that tube's place is archived 'shipped' (0083,
  // ASTR5: what left holds no position); client B's aliquot was listed in it by mistake and its line withdrawn (id 962,
  // archived: the aliquot stays in BOX-2 A1); client B's tube is still in TUBE-2 A1. As the migration owner; the app
  // goes through set_visit_location and create_partner_shipment. A database stopped before 0082 has none.
  if ((await q("SELECT to_regclass('admin.partner_shipment') IS NOT NULL AS present")).rows[0].present) {
    for (const [k, c] of [[1, C.A], [2, C.B]]) {
      const shipped = k === 1 ? 'shipped' : null;
      await q("INSERT INTO admin.visit_box_position(id, client_id, visit_id, box, position, placed_by, archived_at, archived_reason) VALUES ($1, $2, $3, $4, 'A1', $5, CASE WHEN $6::text IS NULL THEN NULL ELSE now() END, $6)",
        [id(k * 100 + 30), c, id(k * 100 + 17), `TUBE-${k}`, U.operator, shipped]);
    }
    await q("INSERT INTO admin.partner_shipment(id, created_by, partner, sent_on, carrier, tracking_number, packed_by) VALUES ($1, $2, 'Synthetic Centre North', DATE '2026-01-02', 'Synthetic Courier', 'SYN-TRACK', $2)", [id(960), U.operator]);
    await q('INSERT INTO admin.partner_shipment_item(id, shipment_id, client_id, visit_id) VALUES ($1, $2, $3, $4)', [id(961), id(960), C.A, id(117)]);
    await q("INSERT INTO admin.partner_shipment_item(id, shipment_id, client_id, aliquot_id, archived_at, archived_reason) VALUES ($1, $2, $3, $4, now(), 'Synthetic line recorded by mistake')", [id(962), id(960), C.B, id(205)]);
  }
  await q("INSERT INTO admin.name_map(id, export_name, clean_name) VALUES ($1, 'CE 24:4 +NH4', 'CE 24:4')", [id(300)]);
  await q("INSERT INTO admin.job(id, kind) VALUES ($1, 'parse_results')", [id(301)]);
  // Same meaning as having no policy: any lab owner or admin may sign, two signatures.
  await q("INSERT INTO admin.release_policy(eligible_signers, required_signatures) VALUES ('{}', 2)");
  // The lab's current shipping instructions (0019), shown to clients on an accepted order.
  await q("INSERT INTO admin.shipping_instructions(body, set_by) VALUES ('Ship on dry ice, Monday to Wednesday, to the synthetic lab address.', $1)", [U.admin]);
  // The lab's contact for clients (0023), shown on Request access, a waiting or declined order and Your access.
  await q("INSERT INTO admin.client_contact(body, set_by) VALUES ('Write to lab@example.test, quoting your reference.', $1)", [U.admin]);
  // One pending client invitation (0015); only the digest of a synthetic token is stored.
  await q("INSERT INTO admin.invitation(id, email, client_id, client_role, token_sha256, expires_at, created_by) VALUES ($1, 'invitee@example.test', $2, 'viewer', $3, now() + interval '7 days', $4)", [id(600), C.A, 'c'.repeat(64), U.admin]);

  // One pending access request from the public form (0020), from someone without an account.
  await q("INSERT INTO admin.access_request(id, full_name, email, organisation, kind, message) VALUES ($1, 'Robin Example', 'robin@larch.example.test', 'Example Larch', 'company', 'About 40 synthetic plasma samples')", [id(700)]);

  // Email notifications (0028): client A's viewer turned off released-dataset emails; one skipped send to the Operator.
  await q("INSERT INTO admin.notification_pref(user_id, kind, enabled) VALUES ($1, 'dataset_released', false)", [U.aView]);
  await q("INSERT INTO admin.notification_log(id, kind, user_id, email, subject, status, error, reference) VALUES ($1, 'access_requested', $2, 'operator@example.test', 'New access request AR-0001', 'skipped', 'Sending is off', 'AR-0001')", [id(800), U.operator]);
  // The scheduled results check (0036) already announced client B's order once (sent, 0040).
  await q("INSERT INTO admin.notification_event(id, kind, order_id, client_id, reference, sent_at) VALUES ($1, 'results_missing', $2, $3, 'ORD002', now())", [id(810), id(201), C.B]);

  // New order wizard (0033): the Global panel's line on the rate sheet, and one open draft for client A.
  await q("INSERT INTO admin.panel_rate(id, panel_id, rate_per_sample, currency, minutes_per_injection, updated_by) VALUES ($1, $2, 50.00, 'USD', 20, $3)", [id(900), id(501), U.admin]);
  await q("INSERT INTO admin.order_draft(id, created_by, updated_by, step, client_id, title, data) VALUES ($1, $2, $2, 2, $3, 'Synthetic draft', '{\"title\": \"Synthetic draft\"}')", [id(901), U.operator, C.A]);

  // Freezers and racks (0041): freezer F1 at −80 °C with rack 1; client A's box BOX-1 sits there.
  await q("INSERT INTO admin.freezer(id, name, temperature) VALUES ($1, 'Freezer F1', '−80 °C')", [id(950)]);
  await q("INSERT INTO admin.freezer_rack(id, freezer_id, name) VALUES ($1, $2, 'Rack 1')", [id(951), id(950)]);
  await q("INSERT INTO admin.storage_box_location(id, box, freezer_id, rack_id, updated_by) VALUES ($1, 'BOX-1', $2, $3, $4)", [id(952), id(950), id(951), U.operator]);

  // Mixed batch: one injection of A, one of B, one QC (no client). A second batch holds only B.
  await q("INSERT INTO admin.batch(id, name, instrument_id, panel_id) VALUES ($1, 'B2026-001', $3, $4), ($2, 'B2026-002', $3, $4)", [id(400), id(410), id(500), id(501)]);
  await q('INSERT INTO admin.batch_version(id, batch_id, version) VALUES ($1, $2, 1), ($3, $4, 1)', [id(401), id(400), id(411), id(410)]);
  await q(`INSERT INTO admin.injection(id, batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id) VALUES
    ($1, $4, 1, 'Unknown', 'B2026-001_001_ORD001-S001', $5, $6),
    ($2, $4, 2, 'Unknown', 'B2026-001_002_ORD002-S001', $7, $8),
    ($3, $4, 3, 'Quality Control', 'B2026-001_003_PQC', NULL, NULL)`,
  [id(402), id(403), id(404), id(401), C.A, id(105), C.B, id(205)]);
  await q("INSERT INTO admin.injection(id, batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id) VALUES ($1, $2, 1, 'Unknown', 'B2026-002_001_ORD002-S001', $3, $4)", [id(412), id(411), C.B, id(205)]);
  await q("INSERT INTO admin.result_file(id, batch_id, batch_version_id, sha256, storage_path, status) VALUES ($1, $2, $3, $4, 'results/b1.txt', 'parsed')", [id(405), id(400), id(401), 'a'.repeat(64)]);
  // 0081 (ASTR5): the server's review pairs each injection with its sample (summary samplePairs), as a file reviewed now.
  if ((await q("SELECT to_regprocedure('admin.sample_pairs_problem(uuid, jsonb, uuid)') IS NOT NULL AS present")).rows[0].present) {
    await q(`UPDATE admin.result_file SET summary = coalesce(summary, '{}'::jsonb) || '{"samplePairs": []}'::jsonb WHERE id = $1`, [id(405)]);
  }

  // Released dataset per client (with its analysis/companion manifest), signed by the two people the
  // default policy allows (a lab owner and a lab admin).
  for (const [k, c] of [[1, C.A], [2, C.B]]) {
    const b = k * 100;
    await q("INSERT INTO admin.dataset(id, client_id, order_id, result_file_id, version, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes) VALUES ($1, $2, $3, $4, 1, 'datasets/x.xlsx', $5, $6, 100, $7, 50)", [id(b + 9), c, id(b + 1), id(405), 'b'.repeat(64), '9'.repeat(64), '7'.repeat(64)]);
    await q("INSERT INTO admin.signature(id, client_id, dataset_id, user_id, role) VALUES ($1, $2, $3, $4, 'prepared'), ($5, $2, $3, $6, 'reviewed')", [id(b + 10), c, id(b + 9), U.owner, id(b + 12), U.admin]);
    await q("UPDATE admin.dataset SET status = 'released' WHERE id = $1", [id(b + 9)]);
    // 0048: the study's v1 workbook (id k21), combining that released dataset (as the migration owner; the app goes
    // through admin.publish_study_dataset). No object is seeded at its path.
    await q("INSERT INTO admin.study_dataset(id, client_id, study_id, version, storage_path, sha256, source_dataset_ids, sample_count, lipid_count, released_by) SELECT $1, $2, s.id, 1, admin.study_dataset_path($2, s.code, $4, 1), $4, ARRAY[$5::uuid], 2, 10, $6 FROM admin.study s WHERE s.id = $3",
      [id(b + 21), c, id(b + 15), String(k + 2).repeat(64), id(b + 9), U.operator]);
    // A report the lab shared with the client for that release (0021). The object itself is not seeded.
    await q("INSERT INTO admin.deliverable(id, client_id, order_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_by) VALUES ($1, $2, $3, $4, 'Study report', 'report', 'report.pdf', 'application/pdf', 1000, $5, $6, true, $7)",
      [id(b + 13), c, id(b + 1), id(b + 9), String(k).repeat(64), `${c}/ORD00${k}/deliverables/${String(k).repeat(64)}/report.pdf`, U.operator]);
    // 0058: that dataset and that study version as the server would have built them now: checked (ids k25, k26) and
    // marked as built with pseudonyms (k27, k28). A database stopped before 0058 has neither table.
    if ((await q("SELECT to_regclass('admin.dataset_privacy') IS NOT NULL AS present")).rows[0].present) {
      // 0059 (Review 1): checked under the current identifier scan (a database stopped before 0059 has no such column).
      const scan = (await q("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'identifier_scan') AS present")).rows[0].present ? 1 : null;
      const scanned = scan ? ', identifier_scan' : '';
      // 0081 (round 2): written with the QC reasons catalogue (contract 1); the order's lists none (no sample in its files).
      const round2 = (await q("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'qc_contract') AS present")).rows[0].present;
      await q(`INSERT INTO admin.checked_workbook(id, client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for${scanned}${round2 ? ', qc_exclusions, qc_samples, qc_contract' : ''}) VALUES ($1, $2, $3, 1, $4, $5, $6, $7${scan ? ', 1' : ''}${round2 ? ", '[]', '[]', 1" : ''})`,
        [id(b + 25), c, id(b + 1), 'b'.repeat(64), '9'.repeat(64), '7'.repeat(64), U.operator]);
      await q(`INSERT INTO admin.checked_workbook(id, client_id, study_id, version, sha256, checked_for${scanned}${round2 ? ', qc_contract' : ''}) VALUES ($1, $2, $3, 1, $4, $5${scan ? ', 1' : ''}${round2 ? ', 1' : ''})`, [id(b + 26), c, id(b + 15), String(k + 2).repeat(64), U.operator]);
      await q('INSERT INTO admin.dataset_privacy(id, client_id, dataset_id, pseudonymised) VALUES ($1, $2, $3, true)', [id(b + 27), c, id(b + 9)]);
      await q('INSERT INTO admin.dataset_privacy(id, client_id, study_dataset_id, pseudonymised) VALUES ($1, $2, $3, true)', [id(b + 28), c, id(b + 21)]);
    }
    // 0078: a behaviour version of the same study (ids k31..k38, lab-only), written directly as the migration owner (the
    // app goes through admin.record_checked_behaviour_workbook, publish_behaviour_dataset and sign_behaviour_dataset):
    // its attestation, the version (signed and released), its one manifest row (the baseline visit k17), one change
    // row, the read-back of its bytes and its signature. A database stopped before 0078 has none of these tables.
    if ((await q("SELECT to_regclass('admin.behaviour_dataset') IS NOT NULL AS present")).rows[0].present) {
      const manifest = [{ draw_id: 'DR001', visit_id: id(b + 17), tube_issue: id(b + 36), patient_id: id(b + 16), pseudonym: 'PX-01', day: 0,
        received_on: '2099-01-05', draw_order: 1, status: 'nothing', group: null, conditions: [], values_sha256: 'e'.repeat(64) }];
      // The P3 fix binds the Storage object's id (object_id; synthetic id k38) and records the read-back before a
      // signature (admin.checked_behaviour_bytes); an earlier copy of the file has neither.
      const fixed = (await q("SELECT to_regclass('admin.checked_behaviour_bytes') IS NOT NULL AS present")).rows[0].present;
      await q(`INSERT INTO admin.checked_behaviour_workbook(id, client_id, study_id, version, sha256, size_bytes, manifest, manifest_sha256, draw_count,
          sample_count, bridge_publication_id, bridge_written_at, atlas_version, bridge_registry_revision, admin_registry_revision, checked_for${fixed ? ', object_id' : ''})
        VALUES ($1, $2, $3, 1, $4, 1000, $5::jsonb, admin.behaviour_manifest_sha256($5::jsonb), 1, 1, $6, '2099-01-31T12:00:00.000Z', 3, 10, 9, $7${fixed ? ', $8' : ''})`,
      [id(b + 31), c, id(b + 15), String(k + 4).repeat(64), JSON.stringify(manifest), 'ab'.repeat(16), U.operator, ...(fixed ? [id(b + 38)] : [])]);
      await q(`INSERT INTO admin.behaviour_dataset(id, client_id, study_id, version, storage_path, sha256, size_bytes, draw_count, sample_count,
          attestation_id, manifest_sha256, bridge_publication_id, bridge_written_at, atlas_version, bridge_registry_revision, admin_registry_revision, built_by)
        SELECT $1, w.client_id, w.study_id, 1, admin.behaviour_dataset_path(w.client_id, s.code, w.sha256, 1), w.sha256, w.size_bytes, 1, 1, w.id,
               w.manifest_sha256, w.bridge_publication_id, w.bridge_written_at, w.atlas_version, w.bridge_registry_revision, w.admin_registry_revision, $3
          FROM admin.checked_behaviour_workbook w JOIN admin.study s ON s.id = w.study_id WHERE w.id = $2`, [id(b + 32), id(b + 31), U.operator]);
      await q(`INSERT INTO admin.behaviour_draw(id, client_id, behaviour_dataset_id, draw_id, visit_id, tube_issue, patient_id, pseudonym, day, received_on,
          draw_order, status, "group", conditions, values_sha256) VALUES ($1, $2, $3, 'DR001', $4, $5, $6, 'PX-01', 0, '2099-01-05', 1, 'nothing', NULL, '{}', $7)`,
      [id(b + 33), c, id(b + 32), id(b + 17), id(b + 36), id(b + 16), 'e'.repeat(64)]);
      await q("INSERT INTO admin.behaviour_change(id, client_id, behaviour_dataset_id, change, draw_id) VALUES ($1, $2, $3, 'added', 'DR001')", [id(b + 34), c, id(b + 32)]);
      // 0078 (P3 fix): the server's read-back of the stored bytes before the signature (id k37; object id k38, synthetic).
      if (fixed) {
        await q('INSERT INTO admin.checked_behaviour_bytes(id, client_id, behaviour_dataset_id, object_id, sha256, checked_for) SELECT $1, client_id, id, $3, sha256, $4 FROM admin.behaviour_dataset WHERE id = $2',
          [id(b + 37), id(b + 32), id(b + 38), U.owner]);
      }
      await q('INSERT INTO admin.behaviour_signature(id, client_id, behaviour_dataset_id, user_id, version, sha256, manifest_sha256) SELECT $1, client_id, id, $3, 1, sha256, manifest_sha256 FROM admin.behaviour_dataset WHERE id = $2',
        [id(b + 35), id(b + 32), U.owner]);
      await q("UPDATE admin.behaviour_dataset SET status = 'released', released_at = now(), released_by = $2 WHERE id = $1", [id(b + 32), U.owner]);
    }
    // 0059: the report attached to that version was confirmed by a lab writer to carry no patient codes (a file on a
    // version reaches the client only then). A database stopped before 0059 has no such column.
    if ((await q("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'deliverable' AND column_name = 'confirmed_at') AS present")).rows[0].present) {
      await q('UPDATE admin.deliverable SET confirmed_by = $2, confirmed_at = now() WHERE id = $1', [id(b + 13), U.operator]);
    }
    // 0067: a refused link of the second sample (k04), cleared since (id k29, lab-only). A database stopped before 0067
    // has no such table.
    if ((await q("SELECT to_regclass('admin.sample_link_refusal') IS NOT NULL AS present")).rows[0].present) {
      await q(`INSERT INTO admin.sample_link_refusal(id, client_id, order_id, sample_id, reason, refused_by, refused_at, cleared_at)
        VALUES ($1, $2, $3, $4, 'Synthetic refused link', $5, now() - interval '1 day', now())`, [id(b + 29), c, id(b + 1), id(b + 4), U.operator]);
    }
    // 0068: a merge's leave to move a Lipidomics request, of a past transaction (k17 names both sides: the seed has one
    // tube per client; the row is never read outside its own transaction). A database stopped before 0068 has no such table.
    if ((await q("SELECT to_regclass('admin.lipidomics_request_move') IS NOT NULL AS present")).rows[0].present) {
      await q(`INSERT INTO admin.lipidomics_request_move(kept, dropped, xact) VALUES ($1, $1, '1'::xid8)`, [id(b + 17)]);
    }
    // 0070: a value a correction replaced on the patient (k16), released since (it holds nothing back). Only a database
    // stopped between 0070 and 0071 has this table (0071 drops it).
    if ((await q("SELECT to_regclass('admin.clinical_correction_hold') IS NOT NULL AS present")).rows[0].present) {
      await q(`INSERT INTO admin.clinical_correction_hold(patient_id, field, value_sha256, held_by, released_at, released_by)
        VALUES ($1, 'diagnosis', md5('synthetic') || md5('synthetic'), $2, now(), $2)`, [id(b + 16), U.admin]);
    }
  }
}

// 0080: the order's live exclusions as the Admin server lists them in its attestation ({sample_id, reason}, catalogue
// codes; an exclusion without one publishes "other"). Read as the migration owner; the caller restores its role.
// 0081: held, the sample ids the workbook holds (only their exclusions are written and listed).
export async function liveQc(db, order, held) {
  return (await db.query(`SELECT e.sample_id::text AS sample_id, coalesce(e.public_reason, 'other') AS reason
    FROM admin.exclusion e JOIN admin.sample s ON s.id = e.sample_id
    WHERE s.order_id = $1 AND s.archived_at IS NULL AND e.archived_at IS NULL AND ($2::jsonb IS NULL OR $2::jsonb @> to_jsonb(e.sample_id::text))
    ORDER BY e.sample_id::text`, [order, held ? JSON.stringify(held) : null])).rows;
}
// 0058: what the Admin server records with the service role after it built a workbook with pseudonyms and checked it,
// before admin.build_dataset (order: its three digests) or admin.publish_study_dataset (study: one digest) accept it.
// user: the lab writer it is for (default: the current JWT subject). Restores the current role and subject. A refusal
// is left to the build or publish that follows (the tests of those refusals).
// pseudonyms: the ones the workbook carries (0059: rechecked against the client's codes and terms; none by default).
// resultFile (0073, ASTR6): the results file an order's workbook was built from; by default the order's live accepted one.
// A database stopped before 0073 has the eight-argument form only.
// 0081 (round 2, ASTR4): an order's attestation also lists the samples its workbook holds (samples: by default the
// order's live samples) and every attestation names the catalogue contract (contract: 1 by default; null for an older
// caller); qc defaults to the live exclusions of those samples.
export async function recordChecked(db, { user = null, order = null, study = null, version, sha256, analysis = null, companion = null, pseudonyms = [], resultFile, qc, samples, contract = 1 }) {
  const now = (await db.query("SELECT current_user AS role, current_setting('request.jwt.claim.sub', true) AS sub")).rows[0];
  await db.exec('RESET ROLE');
  const nargs = (await db.query("SELECT max(pronargs) AS n FROM pg_proc WHERE proname = 'record_checked_workbook' AND pronamespace = 'admin'::regnamespace")).rows[0].n;
  const withFile = nargs >= 9, withQc = nargs >= 10, withRound2 = nargs >= 12;
  const file = resultFile !== undefined || !order || !withFile ? resultFile ?? null
    : (await db.query("SELECT id FROM admin.result_file WHERE order_id = $1 AND status = 'accepted' AND archived_at IS NULL", [order])).rows[0]?.id ?? null;
  // 0080 (ASTR4): an order's attestation lists the live exclusions written into the workbook; by default the order's
  // live ones at this moment, as the Admin server reads them (qc: a list of its own, or null for none).
  const held = samples !== undefined || !order || !withRound2 ? samples ?? null
    : (await db.query('SELECT coalesce(jsonb_agg(id::text ORDER BY id::text), \'[]\'::jsonb) AS s FROM admin.sample WHERE order_id = $1 AND archived_at IS NULL', [order])).rows[0].s;
  const list = qc !== undefined || !order || !withQc ? qc ?? null : await liveQc(db, order, withRound2 ? held : undefined);
  await db.exec('SET ROLE service_role');
  try {
    const args = [user ?? (now.sub || null), order, study, version, sha256, analysis, companion, pseudonyms];
    if (withRound2) await db.query('SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10::jsonb, $11::jsonb, $12::int)',
      [...args, file, list === null ? null : JSON.stringify(list), held === null ? null : JSON.stringify(held), contract]);
    else if (withQc) await db.query('SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10::jsonb)', [...args, file, list === null ? null : JSON.stringify(list)]);
    else if (withFile) await db.query('SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)', [...args, file]);
    else await db.query('SELECT admin.record_checked_workbook($1, $2, $3, $4, $5, $6, $7, $8::text[])', args);
  } catch { /* the build or publish refuses by itself */ }
  await db.exec('RESET ROLE');
  if (now.role === 'authenticated') await db.exec('SET ROLE authenticated');
}
// 0074 (round 2 of the review of 0072, ASTR1): a results file is accepted only through the checked path, as the app
// does it: the author's object (Storage's size metadata) at a reserved path of the order naming its digest, the Admin
// server's review (service role, record_result_review(p_user, ...)), then the author's accept. order: its id. batch:
// the batch the TXT came from; by default the order's one batch (order_result_batches), else a manual import.
// register: an order not yet registered (request, received) is first set to registered as the migration owner, so
// tests of what follows the results start from a fresh order. Ends as `user`; returns { id, path, review }.
export async function acceptResults(db, order, { user = U.operator, sha = 'a'.repeat(64), summary = { checks: [] }, batch, reason = '', size = 1200, register = true } = {}) {
  await as(db, null);
  const o = (await db.query('SELECT client_id, code, stage FROM admin."order" WHERE id = $1', [order])).rows[0];
  if (register && o && ['request', 'received'].includes(o.stage)) await db.query("UPDATE admin.\"order\" SET stage = 'registered' WHERE id = $1", [order]);
  const path = `${o?.client_id}/${o?.code}/${crypto.randomUUID()}/${crypto.randomUUID()}-${sha}.txt`;
  await db.query("INSERT INTO storage.objects(bucket_id, name, owner, metadata) VALUES ('admin-files', $1, $2, jsonb_build_object('size', $3::bigint))", [path, user, size]);
  const review = await recordReview(db, { user, order, batch, path, sha, summary });
  await as(db, user);
  const id = (await db.query('SELECT admin.accept_result_review($1, $2) AS id', [review, reason])).rows[0].id;
  return { id, path, review };
}
// The Admin server's record of a review (0074: service role, the signed-in person as p_user). batch: by default the
// order's one batch (order_result_batches), else null (a manual import). Ends as `user`; returns the review's id.
export async function recordReview(db, { user = U.operator, order, batch, path, sha, summary = { checks: [] }, fileName = 'run.txt' }) {
  await as(db, null);
  let bid = batch;
  if (bid === undefined) {
    const seen = (await db.query('SELECT admin.order_result_batches($1) AS b', [order])).rows[0].b ?? [];
    bid = seen.length === 1 ? seen[0] : null;
  }
  // 0081 (ASTR5): the server pairs each injection with its sample at review (summary samplePairs); none by default.
  const pairs = (await db.query("SELECT to_regprocedure('admin.sample_pairs_problem(uuid, jsonb, uuid)') IS NOT NULL AS present")).rows[0].present;
  const body = pairs && summary && typeof summary === 'object' && !('samplePairs' in summary) ? { ...summary, samplePairs: [] } : summary;
  await db.exec('SET ROLE service_role');
  try {
    return (await db.query("SELECT admin.record_result_review($1, $2, $3, $4, $5, $6, '3.4.5', 'Global v1', $7::jsonb) AS id",
      [user, order, bid, path, sha, fileName, JSON.stringify(body)])).rows[0].id;
  } finally { await as(db, user); }
}
// 0058: a dataset or study version written directly by a test (as the migration owner), marked as built with
// pseudonyms (pseudonymised true) or not, as admin.build_dataset / publish_study_dataset or the 0058 backfill do.
// Nothing on a database stopped before 0058.
// current (0059, Review 1): an order dataset marked pseudonymised also gets the server's attestation of its files under
// the current identifier scan (admin.checked_workbook.identifier_scan), as a build through Admin records it; false: no
// attestation (a test adds an older one itself). Nothing on a database stopped before 0059.
export async function markPrivacy(db, { dataset = null, studyDataset = null, pseudonymised = true, current = true }) {
  const now = (await db.query('SELECT current_user AS role')).rows[0];
  await db.exec('RESET ROLE');
  if (!(await db.query("SELECT to_regclass('admin.dataset_privacy') IS NOT NULL AS present")).rows[0].present) {
    if (now.role === 'authenticated') await db.exec('SET ROLE authenticated');
    return;
  }
  await db.query(`INSERT INTO admin.dataset_privacy(client_id, dataset_id, study_dataset_id, pseudonymised)
    SELECT coalesce((SELECT client_id FROM admin.dataset WHERE id = $1), (SELECT client_id FROM admin.study_dataset WHERE id = $2)), $1, $2, $3`, [dataset, studyDataset, pseudonymised]);
  if (dataset && pseudonymised && current
      && (await db.query("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'identifier_scan') AS present")).rows[0].present) {
    // 0073/0074 (ASTR20): the attestation names the results file the version was built from, as a build records it.
    const withFile = (await db.query("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'result_file_id') AS present")).rows[0].present;
    // 0080 (ASTR4): and the order's live exclusions written into the workbook, as a build through Admin lists them.
    const withQc = (await db.query("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'qc_exclusions') AS present")).rows[0].present;
    const qc = withQc ? `, (SELECT coalesce(jsonb_agg(jsonb_build_object('sample_id', e.sample_id::text, 'reason', coalesce(e.public_reason, 'other'))), '[]'::jsonb)
        FROM admin.exclusion e JOIN admin.sample s ON s.id = e.sample_id WHERE s.order_id = d.order_id AND s.archived_at IS NULL AND e.archived_at IS NULL)` : '';
    // 0081 (ASTR4): the samples the workbook holds (the order's live ones) and the catalogue contract.
    const withRound2 = (await db.query("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'admin' AND table_name = 'checked_workbook' AND column_name = 'qc_contract') AS present")).rows[0].present;
    const round2 = withRound2 ? `, (SELECT coalesce(jsonb_agg(s.id::text), '[]'::jsonb) FROM admin.sample s WHERE s.order_id = d.order_id AND s.archived_at IS NULL), 1` : '';
    await db.query(`INSERT INTO admin.checked_workbook(client_id, order_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan${withFile ? ', result_file_id' : ''}${withQc ? ', qc_exclusions' : ''}${withRound2 ? ', qc_samples, qc_contract' : ''})
      SELECT d.client_id, d.order_id, d.version, d.sha256, d.analysis_sha256, d.companion_sha256, $2, 1${withFile ? ', d.result_file_id' : ''}${qc}${round2} FROM admin.dataset d WHERE d.id = $1
         AND d.analysis_sha256 IS NOT NULL AND d.companion_sha256 IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM admin.checked_workbook w WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.identifier_scan IS NOT NULL)`, [dataset, U.operator]);
  }
  if (now.role === 'authenticated') await db.exec('SET ROLE authenticated');
}

// 0021/0022: a client's people reach Nexo only while its switch is on. Set it as the lab's Admin, through the function.
export async function setNexoAccess(db, client, on) {
  await as(db, U.admin);
  await db.query('SELECT admin.set_client_nexo_access($1, $2)', [client, on]);
  await as(db, null);
}

// 0058: real bytes for digests. sha256Of(bytes) is the lowercase hex SHA-256 the app records; storeObject plants the
// object in the Storage stub (bucket admin-files) with Storage's size metadata, as the migration owner (the stub keeps
// no content: the app's server reads the bytes back and compares their digest, frontends/admin release.ts).
export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function storeObject(db, name, bytes) {
  const now = (await db.query("SELECT current_user AS role")).rows[0];
  await db.exec('RESET ROLE');
  await db.query("INSERT INTO storage.objects(bucket_id, name, metadata) VALUES ('admin-files', $1, jsonb_build_object('size', $2::bigint)) ON CONFLICT DO NOTHING", [name, bytes.length]);
  if (now.role === 'authenticated') await db.exec('SET ROLE authenticated');
}
