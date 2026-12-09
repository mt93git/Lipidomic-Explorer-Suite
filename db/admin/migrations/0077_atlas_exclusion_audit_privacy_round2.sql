-- The review of 0075 and 0076, round 2, on top of lab/main's 0069-0074 (campaign "sample sync risks", batch W3, last
-- round, 2026-12-09). 0001-0076 are never edited. Every function replaced here is recreated from its latest body (named
-- in its section); CREATE OR REPLACE keeps its owner and grants, and the attributes are written again as they were
-- (SECURITY DEFINER, search_path). Every UPDATE has a WHERE clause (0052). Running it twice is harmless: it changes
-- nothing the second time, and never moves the Atlas registry revision (section 4).
--
-- 0. W3 on top of W2. 0071 moved the audit of admin.patient from admin.record_audit to admin.record_patient_audit
--    (through admin.patient_audit_row), which does not read admin.audit_redaction: after 0071 the clinical values of a
--    patient reached admin.audit_event again (risk 31). admin.record_patient_audit (0071's body) now leaves the redacted
--    columns out of both rows and adds "redacted_fields_changed", exactly as admin.record_audit (0075) does; 0071's
--    masking of a record-number-like value is kept for every column that is not redacted. Either trigger may audit the
--    table (0071's rollback puts record_audit back): both apply the rules. Not changed here, a follow-up for the
--    project owner: the audit row of a clinical CORRECTION (entity 'clinical_correction', 0071's
--    admin.correct_patient_clinical) keeps the corrected field's old and new value by design (W2, its tests).
-- 1. ASTR6. A rule must hide something, and only a private value: admin.audit_redaction_problem(table, column) says why
--    a pair is refused: not a column; not audited by an ENABLED row trigger whose function applies the rules
--    (admin.record_audit, or admin.record_patient_audit on admin.patient), for INSERT and UPDATE; another enabled trigger
--    of the table writes the audit trail; or the pair is not one a rule may name (admin.audit_redaction_allowed: the
--    clinical fields of a patient; a later change that names another private column replaces that function). So an
--    operational column (visit.requested_for, a status, a key) is never hidden. admin.guard_audit_redaction uses it for
--    every new rule, and the rules already stored are checked again here: a stored rule that fails stops the migration.
-- 2. ASTR1, ASTR12. Showing an exclusion's note to the Atlas is an explicit choice: admin.set_visit_atlas_exclusion takes
--    a fifth argument, p_note_for_atlas (required, true only for an exclusion). The four-argument call, the one every
--    older Admin makes, never publishes a note (note_for_atlas false). admin.atlas_expectations (0076's body, kept)
--    sends a note only when note_for_atlas and the note still passes the record-number and address checks. What this
--    file cannot do: 0075's own admin.atlas_expectations sends every note, and 0075 is never edited (the pre-commit hook
--    refuses it). The deploy applies 0075, 0076 and 0077 in ONE transaction (lab-autodeploy's "together" mode: none of
--    them contains a psql command or changes how SQL text is read), so no reader ever sees 0075 alone; never apply 0075
--    by hand without 0076 and 0077 in the same transaction.
-- 3. ASTR12. The rollback below is the whole rollback of W3 (0075, 0076 and this file), every statement required,
--    replacing the rollbacks written in 0075 and 0076. It puts back the private writer (0055's four-argument
--    admin.set_visit_atlas_exclusion, which leaves note_for_atlas at its default false), so a note written while rolled
--    back is never published when W3 is applied again.
-- 4. ASTR14. A migration moves the revision by hand only when it changes the code of what the Atlas reads (a write of
--    the data moves it through the bump trigger, unchanged). admin.atlas_registry_revision gains export_definition, the
--    digest of the code of admin.atlas_expectations and of every admin function it calls (admin.atlas_export_definition);
--    a direct UPDATE that would move the revision in a transaction that created admin.atlas_expectations again with
--    that same code is skipped. So applying 0075's or 0076's bump again (0076 or this file applied again) leaves the
--    revision and admin.atlas_registry_revision_log as they were (0076's seed row of the log is added only to an
--    empty log). A migration that changes what the Atlas reads through
--    the data alone, with the triggers off, must move the revision without recreating admin.atlas_expectations in the
--    same transaction (it is then never skipped), as must the owner by hand.
-- 5. ASTR2, ASTR13. admin.notification_text_clean(text, max): every address in a text, also a quoted local part
--    ("x"@example.test), a plus address, a non-ASCII one and a full-width or small at sign, becomes "[address removed]".
--    A BEFORE INSERT trigger applies it to the subject and the error of every new admin.notification_log row (any
--    writer, any Admin version: the subject of order_requested carries the client's free name), and the
--    pseudonymisation applies it to the subject and the error of the rows older than 12 months (historical text). The
--    app writes controlled error texts (src/lib/notifications.ts). Out of scope, unchanged, a follow-up: the copies of an
--    address in the audit of an invitation (0015's audit_invitation) and of an activation (0029).
-- 6. ASTR3, ASTR8. admin_notification_pseudonymiser: its memberships (both ways) are stripped here and any left is
--    refused; every privilege it holds in admin is revoked and only what it needs is granted again (now with the
--    subject); anything else it holds or owns in this database stops the migration. admin.pseudonymise_notification_
--    addresses and the new admin.notification_addresses_due() (is any old row still due, also one locked by another
--    run, so the cron never says "done" too early) run only for a caller acting as service_role (current_setting
--    'role', as PostgREST sets it for the service key), never for the migration owner or another role that merely
--    inherits service_role. A cron-only identity is not possible with the Supabase service key: PostgREST takes the
--    role from the key's JWT, signed with the project's JWT secret, which the Admin does not hold (it holds the service
--    key only: frontends/admin/src/lib/supabase/service.ts), and service_role can already insert into the log and
--    bypasses RLS (test/auth_stub.sql:14). What a service-role caller can do here is what the daily timer does anyway:
--    pseudonymise rows older than 12 months, by batches, one way.
--
-- Rollback (by hand, as the migration owner, in one transaction, every statement required, after the Admin has been
-- deployed back to a version without W3). No row is deleted; admin.audit_redaction, admin.notification_pseudonym_key,
-- note_for_atlas, admin.atlas_registry_revision_log and export_definition stay (nothing reads them after it).
-- Addresses, subjects and errors already cleaned stay so (one way). admin.record_audit and admin.guard_audit_redaction
-- stay as they are (0076, ASTR9: other rules may need them). Then NOTIFY pgrst.
-- BEGIN rollback statements
--   DROP TRIGGER IF EXISTS bump_atlas_registry_revision ON admin.visit_atlas_exclusion;
--   DROP TRIGGER IF EXISTS revision_only_on_change ON admin.atlas_registry_revision;
--   DROP TRIGGER IF EXISTS starts_once ON admin.atlas_registry_revision_log;
--   DROP TRIGGER IF EXISTS clean_text ON admin.notification_log;
--   DROP FUNCTION IF EXISTS admin.set_visit_atlas_exclusion(uuid, boolean, text, text, boolean);
--   CREATE OR REPLACE FUNCTION admin.set_visit_atlas_exclusion(p_visit_id uuid, p_excluded boolean, p_reason text, p_note text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $f$ DECLARE v admin.visit; current_mark admin.visit_atlas_exclusion; saved admin.visit_atlas_exclusion; v_note text := admin.clean_note(p_note); BEGIN PERFORM admin.require_lab_writer('exclude a tube from the Atlas'); IF p_excluded IS NULL THEN RAISE EXCEPTION 'Say whether the tube is excluded from the Atlas' USING ERRCODE = '22023'; END IF; IF p_excluded AND (p_reason IS NULL OR p_reason NOT IN ('sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other')) THEN RAISE EXCEPTION 'Choose a reason from the list' USING ERRCODE = '22023'; END IF; IF NOT p_excluded AND p_reason IS NOT NULL THEN RAISE EXCEPTION 'Including a tube again takes a note, not a reason' USING ERRCODE = '22023'; END IF; IF v_note IS NULL OR char_length(v_note) < 10 THEN RAISE EXCEPTION 'Write a note of at least 10 characters' USING ERRCODE = '22023'; END IF; IF char_length(v_note) > 280 THEN RAISE EXCEPTION 'A note is 280 characters at most' USING ERRCODE = '22023'; END IF; IF admin.looks_like_record_number(v_note) THEN RAISE EXCEPTION 'A note must not contain a medical record number' USING ERRCODE = '22023'; END IF; v := admin.lock_atlas_visit(p_visit_id); IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF; SELECT * INTO current_mark FROM admin.visit_atlas_exclusion WHERE visit_id = v.id ORDER BY seq DESC LIMIT 1; IF p_excluded THEN IF current_mark.excluded THEN RAISE EXCEPTION 'This tube is already excluded from the Atlas' USING ERRCODE = '55000'; END IF; IF NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN RAISE EXCEPTION 'Only a tube requested for the Atlas can be excluded from it' USING ERRCODE = '55000'; END IF; ELSIF current_mark.excluded IS NOT TRUE THEN RAISE EXCEPTION 'This tube is not excluded from the Atlas' USING ERRCODE = '55000'; END IF; INSERT INTO admin.visit_atlas_exclusion (client_id, visit_id, seq, excluded, reason, note, created_by) VALUES (v.client_id, v.id, coalesce(current_mark.seq, 0) + 1, p_excluded, p_reason, v_note, auth.uid()) RETURNING * INTO saved; RETURN jsonb_build_object('seq', saved.seq, 'excluded', saved.excluded, 'reason', saved.reason, 'note', saved.note, 'created_by', saved.created_by, 'created_at', saved.created_at); END $f$;
--   CREATE OR REPLACE FUNCTION admin.atlas_expectations() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $f$ WITH draws AS (SELECT v.tube_token AS token, v.tube_issue AS issue, CASE WHEN admin.atlas_label(p.code) IS NOT NULL THEN admin.atlas_label(p.code) || coalesce('-D' || v.day, '') END AS label, to_char(v.received_on::timestamp, 'YYYY-MM-DD') AS received_on, CASE WHEN 'behaviour_atlas' = ANY(v.requested_for) AND v.archived_at IS NULL AND p.archived_at IS NULL AND c.archived_at IS NULL THEN 'expected' ELSE 'withdrawn' END AS state, CASE WHEN v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL THEN 'archived' WHEN NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN 'request_removed' END AS reason FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id JOIN admin.client c ON c.id = p.client_id WHERE v.tube_token IS NOT NULL) SELECT jsonb_build_object('revision', r.revision, 'count', snapshot.count, 'rows', snapshot.rows) FROM admin.atlas_registry_revision r CROSS JOIN (SELECT count(*) AS count, coalesce(jsonb_agg(to_jsonb(draws) ORDER BY token), '[]'::jsonb) AS rows FROM draws) snapshot $f$;
--   UPDATE admin.atlas_registry_revision SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) WHERE singleton;
--   CREATE OR REPLACE FUNCTION admin.bump_atlas_registry_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $f$ BEGIN UPDATE admin.atlas_registry_revision SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) WHERE singleton; RETURN NULL; END $f$;
--   CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $f$ BEGIN RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege'; END $f$;
--   CREATE OR REPLACE FUNCTION admin.record_patient_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $f$ BEGIN INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after) VALUES (auth.uid(), NEW.client_id, TG_TABLE_NAME, NEW.id, TG_OP, CASE WHEN TG_OP = 'UPDATE' THEN admin.patient_audit_row(to_jsonb(OLD)) END, admin.patient_audit_row(to_jsonb(NEW))); RETURN NULL; END $f$;
--   DROP FUNCTION IF EXISTS admin.atlas_registry_lag(bigint), admin.atlas_registry_revision_now(), admin.pseudonymise_notification_addresses(integer), admin.pseudonymise_notification_addresses(), admin.notification_addresses_due(), admin.atlas_registry_revision_on_change(), admin.atlas_export_definition(), admin.atlas_registry_revision_log_start(), admin.notification_log_clean_text();
--   DROP POLICY IF EXISTS notification_log_pseudonymise_read ON admin.notification_log;
--   DROP POLICY IF EXISTS notification_log_pseudonymise_update ON admin.notification_log;
--   DROP POLICY IF EXISTS notification_pseudonym_key_read ON admin.notification_pseudonym_key;
--   REVOKE ALL ON admin.notification_log, admin.notification_pseudonym_key FROM admin_notification_pseudonymiser;
--   REVOKE EXECUTE ON FUNCTION admin.notification_text_clean(text, integer) FROM admin_notification_pseudonymiser, service_role;
--   REVOKE USAGE ON SCHEMA admin FROM admin_notification_pseudonymiser;
--   NOTIFY pgrst, 'reload schema';
-- END rollback statements

-- ---------------------------------------------------------------- 0. the patient's audit applies the rules (risk 31 on 0071)

-- 0071's body (the latest), plus 0075's redaction: the named columns' values out of both rows (after 0071's masking),
-- and the names of those that changed (from the stored values) in the after row. No rule: exactly 0071's row. Same
-- search_path as 0071 (no pg_temp): every type is written with its schema.
CREATE OR REPLACE FUNCTION admin.record_patient_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  raw_after pg_catalog.jsonb := to_jsonb(NEW);
  raw_before pg_catalog.jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  redacted pg_catalog.text[];
BEGIN
  SELECT array_agg(r.column_name ORDER BY r.column_name) INTO redacted
    FROM admin.audit_redaction r WHERE r.table_name = TG_TABLE_NAME;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NEW.client_id, TG_TABLE_NAME, NEW.id, TG_OP,
          CASE WHEN TG_OP = 'UPDATE' THEN
            CASE WHEN redacted IS NULL THEN admin.patient_audit_row(raw_before) ELSE admin.patient_audit_row(raw_before) - redacted END END,
          CASE WHEN redacted IS NULL THEN admin.patient_audit_row(raw_after)
               ELSE (admin.patient_audit_row(raw_after) - redacted) || jsonb_build_object('redacted_fields_changed', to_jsonb(ARRAY(
                      SELECT col FROM unnest(redacted) AS col
                       WHERE coalesce(raw_before -> col, 'null'::pg_catalog.jsonb) IS DISTINCT FROM coalesce(raw_after -> col, 'null'::pg_catalog.jsonb)
                       ORDER BY col))) END);
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- 1. a rule only where it hides a private value (ASTR6)

-- The pairs a rule may name: private values nothing reads back from the audit trail. A later change that names another
-- private column replaces this function (and adds its rule).
CREATE OR REPLACE FUNCTION admin.audit_redaction_allowed(p_table text, p_column text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(p_table = 'patient' AND p_column IN ('disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level',
                                                       'died_in_hospital', 'days_to_discharge'), false) $$;
REVOKE EXECUTE ON FUNCTION admin.audit_redaction_allowed(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Why a rule for this pair would not do what it says (null when it would): not_a_column, not_audited (no enabled row
-- trigger for INSERT and UPDATE whose function applies the rules), other_writer (another enabled trigger of the table
-- writes admin.audit_event), not_private (admin.audit_redaction_allowed).
CREATE OR REPLACE FUNCTION admin.audit_redaction_problem(p_table text, p_column text) RETURNS text
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  rel regclass := to_regclass(format('admin.%I', p_table));
  appliers oid[] := ARRAY[to_regprocedure('admin.record_audit()'),
                          CASE WHEN p_table = 'patient' THEN to_regprocedure('admin.record_patient_audit()') END];
BEGIN
  IF rel IS NULL OR NOT EXISTS (SELECT FROM pg_attribute a
                                 WHERE a.attrelid = rel AND a.attname = p_column AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RETURN 'not_a_column';
  END IF;
  -- tgtype bits: 1 row, 4 insert, 16 update; tgenabled O (origin) or A (always) fire in an ordinary session.
  IF NOT EXISTS (SELECT FROM pg_trigger t
                  WHERE t.tgrelid = rel AND NOT t.tgisinternal AND t.tgenabled IN ('O', 'A')
                    AND t.tgfoid = ANY(appliers) AND t.tgtype & 21 = 21 AND t.tgattr = ''::int2vector) THEN
    RETURN 'not_audited';
  END IF;
  IF EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
              WHERE t.tgrelid = rel AND NOT t.tgisinternal AND t.tgenabled <> 'D'
                AND NOT (t.tgfoid = ANY(appliers)) AND p.prosrc ~* 'audit_event') THEN
    RETURN 'other_writer';
  END IF;
  IF NOT admin.audit_redaction_allowed(p_table, p_column) THEN RETURN 'not_private'; END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION admin.audit_redaction_problem(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 0076's body, with the checks above.
CREATE OR REPLACE FUNCTION admin.guard_audit_redaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE problem text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'admin.audit_redaction is never changed: a column stays private once named' USING ERRCODE = 'insufficient_privilege';
  END IF;
  problem := admin.audit_redaction_problem(NEW.table_name, NEW.column_name);
  IF problem = 'not_a_column' THEN
    RAISE EXCEPTION 'admin.%.% is not a column: nothing to redact', NEW.table_name, NEW.column_name USING ERRCODE = '42703';
  ELSIF problem IN ('not_audited', 'other_writer') THEN
    RAISE EXCEPTION 'admin.% is not audited by admin.record_audit alone or admin.record_patient_audit, enabled: a rule there would redact nothing', NEW.table_name
      USING ERRCODE = 'feature_not_supported';
  ELSIF problem = 'not_private' THEN
    RAISE EXCEPTION 'admin.%.% is not a private value a rule may hide (admin.audit_redaction_allowed): the audit keeps every operational column', NEW.table_name, NEW.column_name
      USING ERRCODE = 'feature_not_supported';
  END IF;
  RETURN NEW;
END $$;

-- The patient's rules (0075) are there, and every stored rule passes the checks (on 0071: through record_patient_audit).
INSERT INTO admin.audit_redaction (table_name, column_name)
  SELECT 'patient', col FROM unnest(ARRAY['disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level',
                                         'died_in_hospital', 'days_to_discharge']) AS col
ON CONFLICT (table_name, column_name) DO NOTHING;
DO $do$
DECLARE bad text;
BEGIN
  SELECT string_agg(format('admin.%s.%s (%s)', r.table_name, r.column_name, admin.audit_redaction_problem(r.table_name, r.column_name)), ', '
                    ORDER BY r.table_name, r.column_name)
    INTO bad
    FROM admin.audit_redaction r WHERE admin.audit_redaction_problem(r.table_name, r.column_name) IS NOT NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'admin.audit_redaction holds rules that hide nothing or hide an operational value: %', bad
      USING ERRCODE = 'feature_not_supported',
            HINT = 'A rule is never deleted by the app: decide with the project owner, then remove it by hand as the table owner before 0077.';
  END IF;
END $do$;

-- ---------------------------------------------------------------- 2. a note reaches the Atlas only when chosen (ASTR1)

-- 0076's body (the latest), with p_note_for_atlas: required; true writes the exclusion's note for the Atlas, which
-- shows it; an inclusion's note is never for the Atlas.
CREATE OR REPLACE FUNCTION admin.set_visit_atlas_exclusion(p_visit_id uuid, p_excluded boolean, p_reason text, p_note text, p_note_for_atlas boolean) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; current_mark admin.visit_atlas_exclusion; saved admin.visit_atlas_exclusion; v_note text := admin.clean_note(p_note);
BEGIN
  PERFORM admin.require_lab_writer('exclude a tube from the Atlas');
  IF p_excluded IS NULL THEN RAISE EXCEPTION 'Say whether the tube is excluded from the Atlas' USING ERRCODE = '22023'; END IF;
  IF p_note_for_atlas IS NULL THEN RAISE EXCEPTION 'Say whether the Atlas shows the note' USING ERRCODE = '22023'; END IF;
  IF p_excluded AND (p_reason IS NULL
      OR p_reason NOT IN ('sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other')) THEN
    RAISE EXCEPTION 'Choose a reason from the list' USING ERRCODE = '22023';
  END IF;
  IF NOT p_excluded AND p_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Including a tube again takes a note, not a reason' USING ERRCODE = '22023';
  END IF;
  IF NOT p_excluded AND p_note_for_atlas THEN
    RAISE EXCEPTION 'The note of an inclusion stays in the Admin' USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL OR char_length(v_note) < 10 THEN
    RAISE EXCEPTION 'Write a note of at least 10 characters' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_note) > 280 THEN RAISE EXCEPTION 'A note is 280 characters at most' USING ERRCODE = '22023'; END IF;
  IF admin.looks_like_record_number(v_note) THEN
    RAISE EXCEPTION 'A note must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_email_address(v_note) THEN
    RAISE EXCEPTION 'A note must not contain an email address' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051). Locked, never updated.
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  SELECT * INTO current_mark FROM admin.visit_atlas_exclusion WHERE visit_id = v.id ORDER BY seq DESC LIMIT 1;
  IF p_excluded THEN
    IF current_mark.excluded THEN RAISE EXCEPTION 'This tube is already excluded from the Atlas' USING ERRCODE = '55000'; END IF;
    IF NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN
      RAISE EXCEPTION 'Only a tube requested for the Atlas can be excluded from it' USING ERRCODE = '55000';
    END IF;
  ELSIF current_mark.excluded IS NOT TRUE THEN
    RAISE EXCEPTION 'This tube is not excluded from the Atlas' USING ERRCODE = '55000';
  END IF;
  -- The next number after the current mark (the visit is locked; the unique (visit_id, seq) refuses a second writer).
  INSERT INTO admin.visit_atlas_exclusion (client_id, visit_id, seq, excluded, reason, note, created_by, note_for_atlas)
    VALUES (v.client_id, v.id, coalesce(current_mark.seq, 0) + 1, p_excluded, p_reason, v_note, auth.uid(), p_excluded AND p_note_for_atlas)
    RETURNING * INTO saved;
  RETURN jsonb_build_object('seq', saved.seq, 'excluded', saved.excluded, 'reason', saved.reason, 'note', saved.note,
                            'created_by', saved.created_by, 'created_at', saved.created_at, 'note_for_atlas', saved.note_for_atlas);
END $$;
REVOKE EXECUTE ON FUNCTION admin.set_visit_atlas_exclusion(uuid, boolean, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_atlas_exclusion(uuid, boolean, text, text, boolean) TO authenticated;

-- The four-argument call (every Admin before this one): the same checks and mark, its note never for the Atlas; the
-- same answer as before (0055's keys).
CREATE OR REPLACE FUNCTION admin.set_visit_atlas_exclusion(p_visit_id uuid, p_excluded boolean, p_reason text, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  RETURN admin.set_visit_atlas_exclusion(p_visit_id, p_excluded, p_reason, p_note, false) - 'note_for_atlas';
END $$;

-- ---------------------------------------------------------------- 4. the revision moves only on a change (ASTR14)

-- What the Atlas reads is a function of the data and of the code of admin.atlas_expectations and of every admin function
-- it calls, at any depth. A write of the data moves the revision itself (the bump trigger); a migration moves it by hand
-- when it changes that code. The digest of that code (signature, body, settings), kept with the revision.
CREATE OR REPLACE FUNCTION admin.atlas_export_definition() RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH RECURSIVE used(fn) AS (
    SELECT 'admin.atlas_expectations()'::regprocedure::oid
    UNION
    SELECT p.oid
      FROM used u
      JOIN pg_proc q ON q.oid = u.fn
      CROSS JOIN LATERAL regexp_matches(q.prosrc, '([a-z_][a-z_0-9]*)\s*\(', 'g') AS m(name)
      JOIN pg_proc p ON p.pronamespace = 'admin'::regnamespace AND p.proname = m.name[1]
  )
  SELECT md5(string_agg(p.oid::regprocedure::text || E'\n' || p.prosrc || E'\n' || coalesce(array_to_string(p.proconfig, ','), ''),
                        E'\n--\n' ORDER BY p.oid::regprocedure::text))
    FROM used JOIN pg_proc p ON p.oid = used.fn $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_export_definition() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE admin.atlas_registry_revision ADD COLUMN IF NOT EXISTS export_definition text;

-- A direct UPDATE of the revision (trigger depth 1: a migration's statement, never the bump trigger of a write) is
-- skipped when it would move the revision in a transaction that created admin.atlas_expectations again with the same
-- code, at every depth, as when the revision was last moved by hand: applying a migration again changes nothing the
-- Atlas reads. Any other direct UPDATE goes through (a migration that changes that code, one that does not recreate the
-- function, the owner by hand) and keeps the digest of the code with it.
CREATE OR REPLACE FUNCTION admin.atlas_registry_revision_on_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE def text;
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  def := admin.atlas_export_definition();
  IF NEW.revision IS DISTINCT FROM OLD.revision
     AND OLD.export_definition = def
     AND (SELECT p.xmin FROM pg_proc p WHERE p.oid = 'admin.atlas_expectations()'::regprocedure) = pg_current_xact_id()::xid THEN
    RETURN NULL;
  END IF;
  NEW.export_definition := def;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_registry_revision_on_change() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER revision_only_on_change BEFORE UPDATE ON admin.atlas_registry_revision
  FOR EACH ROW EXECUTE FUNCTION admin.atlas_registry_revision_on_change();
-- The code of the current revision (the revision itself does not move).
UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;

-- The log is started once (0076 seeds it with the current revision): a direct INSERT (depth 1, a migration's) into a log
-- that has rows is skipped, so applying 0076 again adds none. The bump trigger's rows (depth 2) are written as before.
CREATE OR REPLACE FUNCTION admin.atlas_registry_revision_log_start() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF pg_trigger_depth() = 1 AND EXISTS (SELECT FROM admin.atlas_registry_revision_log) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_registry_revision_log_start() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER starts_once BEFORE INSERT ON admin.atlas_registry_revision_log
  FOR EACH ROW EXECUTE FUNCTION admin.atlas_registry_revision_log_start();

-- ---------------------------------------------------------------- 5. no address in a subject or an error (ASTR2, ASTR13)

-- Every address in the text becomes "[address removed]" (cut to p_max characters, the column's limit); a text without
-- one is returned as it is. The local part may be quoted ("x"@...), the at sign full-width or small (＠ ﹫). The app's
-- copy: withoutAddresses in frontends/admin/src/lib/notifications.ts.
CREATE OR REPLACE FUNCTION admin.notification_text_clean(p_text text, p_max integer) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN p_text ~ '("[^"\r\n]*"|[^[:space:]@＠﹫<>()",]+)[@＠﹫][^[:space:]@＠﹫<>()",]+'
              THEN left(regexp_replace(p_text, '("[^"\r\n]*"|[^[:space:]@＠﹫<>()",]+)[@＠﹫][^[:space:]@＠﹫<>()",]+', '[address removed]', 'g'), p_max)
              ELSE p_text END $$;
REVOKE EXECUTE ON FUNCTION admin.notification_text_clean(text, integer) FROM PUBLIC, anon, authenticated, service_role;

-- Every new row: its subject and its error without addresses, whoever writes it.
CREATE OR REPLACE FUNCTION admin.notification_log_clean_text() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  NEW.subject := admin.notification_text_clean(NEW.subject, 300);
  NEW.error := admin.notification_text_clean(NEW.error, 1000);
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.notification_log_clean_text() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER clean_text BEFORE INSERT ON admin.notification_log
  FOR EACH ROW EXECUTE FUNCTION admin.notification_log_clean_text();

-- ---------------------------------------------------------------- 6. the pseudonymiser holds only what it needs (ASTR3, ASTR8)

-- Its memberships, both ways, are stripped (whoever granted them); every privilege it holds in admin is revoked and the
-- needed ones granted again below. One membership stays: the ADMIN-only grant (no INHERIT, no SET) that PostgreSQL 16+
-- gives a creator without SUPERUSER, from the bootstrap superuser, which that creator cannot revoke. It is the case on
-- Supabase, where the migration owner (postgres) is not a superuser (staging, 2026-12-09). That owner already owns the
-- salt's table and notification_log, so the grant gives it nothing it does not have.
DO $do$
DECLARE m record;
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'admin_notification_pseudonymiser'
             AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'role admin_notification_pseudonymiser exists with login or elevated attributes; fix it by hand before 0077';
  END IF;
  FOR m IN SELECT a.roleid::regrole::text AS granted, a.member::regrole::text AS member, a.grantor::regrole::text AS grantor
             FROM pg_auth_members a
            WHERE (a.roleid = 'admin_notification_pseudonymiser'::regrole OR a.member = 'admin_notification_pseudonymiser'::regrole)
              AND NOT (a.roleid = 'admin_notification_pseudonymiser'::regrole AND a.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                    AND a.admin_option AND NOT coalesce((to_jsonb(a) ->> 'inherit_option')::boolean, true)
                    AND NOT coalesce((to_jsonb(a) ->> 'set_option')::boolean, true)
                    AND (SELECT rolsuper FROM pg_roles WHERE oid = a.grantor)
                    AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) LOOP
    EXECUTE format('REVOKE %s FROM %s GRANTED BY %s CASCADE', m.granted, m.member, m.grantor);
  END LOOP;
  IF EXISTS (SELECT FROM pg_auth_members a
              WHERE (a.roleid = 'admin_notification_pseudonymiser'::regrole OR a.member = 'admin_notification_pseudonymiser'::regrole)
                AND NOT (a.roleid = 'admin_notification_pseudonymiser'::regrole AND a.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                    AND a.admin_option AND NOT coalesce((to_jsonb(a) ->> 'inherit_option')::boolean, true)
                    AND NOT coalesce((to_jsonb(a) ->> 'set_option')::boolean, true)
                    AND (SELECT rolsuper FROM pg_roles WHERE oid = a.grantor)
                    AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user))) THEN
    RAISE EXCEPTION 'role admin_notification_pseudonymiser still has a membership; fix it by hand before 0077';
  END IF;
END $do$;
REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM admin_notification_pseudonymiser;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM admin_notification_pseudonymiser;
REVOKE ALL ON SCHEMA admin FROM admin_notification_pseudonymiser;
GRANT USAGE ON SCHEMA admin TO admin_notification_pseudonymiser;
GRANT SELECT (id, created_at, email, subject, error), UPDATE (email, subject, error) ON admin.notification_log TO admin_notification_pseudonymiser;
GRANT SELECT ON admin.notification_pseudonym_key TO admin_notification_pseudonymiser;
GRANT EXECUTE ON FUNCTION admin.notification_text_clean(text, integer) TO admin_notification_pseudonymiser;

-- 0076's body, plus: the subject loses its addresses too, with the same function as the error.
CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_user = 'admin_notification_pseudonymiser'
     AND (to_jsonb(OLD) - 'email' - 'error' - 'subject') = (to_jsonb(NEW) - 'email' - 'error' - 'subject')
     AND OLD.created_at < now() - '12 months'::pg_catalog.interval
     AND (NEW.email = OLD.email
          OR (OLD.email !~ '^pseudonym:[0-9a-f]{16}$' AND NEW.email ~ '^pseudonym:[0-9a-f]{16}$'))
     AND (NEW.error IS NOT DISTINCT FROM OLD.error OR NEW.error = admin.notification_text_clean(OLD.error, 1000))
     AND (NEW.subject = OLD.subject OR NEW.subject = admin.notification_text_clean(OLD.subject, 300))
     AND (NEW.email, NEW.error, NEW.subject) IS DISTINCT FROM (OLD.email, OLD.error, OLD.subject) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

-- The two functions are owned by the role; the membership and CREATE on the schema are lent to the migration owner and
-- the role only to replace them, and taken back right after (as in 0076).
-- By name through format(), never the keyword CURRENT_USER: on Supabase's image (supabase/postgres 17.6.1.136, its
-- supautils) a role grant naming CURRENT_USER crashes the server (staging, 2026-12-09).
DO $lend$ BEGIN EXECUTE format('GRANT admin_notification_pseudonymiser TO %I', current_user); END $lend$;
GRANT CREATE ON SCHEMA admin TO admin_notification_pseudonymiser;

-- 0076's body, plus: only a caller acting as service_role; the subject is cleaned too.
CREATE OR REPLACE FUNCTION admin.pseudonymise_notification_addresses(p_limit integer DEFAULT 500) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_salt text; n integer;
BEGIN
  IF current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Only the service role pseudonymises the email log' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'Pseudonymise 1 to 5000 rows at a time' USING ERRCODE = '22023';
  END IF;
  SELECT k.salt INTO STRICT v_salt FROM admin.notification_pseudonym_key k WHERE k.singleton;
  WITH due AS (
    SELECT l.id FROM admin.notification_log l
     WHERE l.created_at < now() - interval '12 months'
       AND (l.email !~ '^pseudonym:[0-9a-f]{16}$'
            OR l.error IS DISTINCT FROM admin.notification_text_clean(l.error, 1000)
            OR l.subject IS DISTINCT FROM admin.notification_text_clean(l.subject, 300))
     ORDER BY l.created_at, l.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE admin.notification_log l
     SET email = CASE WHEN l.email ~ '^pseudonym:[0-9a-f]{16}$' THEN l.email
                      ELSE 'pseudonym:' || left(encode(sha256(convert_to(v_salt || ':' || lower(btrim(l.email)), 'UTF8')), 'hex'), 16) END,
         error = admin.notification_text_clean(l.error, 1000),
         subject = admin.notification_text_clean(l.subject, 300)
    FROM due
   WHERE l.id = due.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Is any row older than 12 months still due, locked by another run or not? The cron asks before it says "done".
CREATE OR REPLACE FUNCTION admin.notification_addresses_due() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Only the service role pseudonymises the email log' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (SELECT FROM admin.notification_log l
                  WHERE l.created_at < now() - interval '12 months'
                    AND (l.email !~ '^pseudonym:[0-9a-f]{16}$'
                         OR l.error IS DISTINCT FROM admin.notification_text_clean(l.error, 1000)
                         OR l.subject IS DISTINCT FROM admin.notification_text_clean(l.subject, 300)));
END $$;
-- The grants first: once the role owns a function, only the role could change them.
REVOKE EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses(integer), admin.notification_addresses_due() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses(integer), admin.notification_addresses_due() TO service_role;
ALTER FUNCTION admin.pseudonymise_notification_addresses(integer) OWNER TO admin_notification_pseudonymiser;
ALTER FUNCTION admin.notification_addresses_due() OWNER TO admin_notification_pseudonymiser;
REVOKE CREATE ON SCHEMA admin FROM admin_notification_pseudonymiser;
DO $back$ BEGIN EXECUTE format('REVOKE admin_notification_pseudonymiser FROM %I', current_user); END $back$;

-- Nothing else: no membership, and in this database only its two functions, its policies and the grants above.
DO $do$
DECLARE r oid := 'admin_notification_pseudonymiser'::regrole; found text;
BEGIN
  SELECT string_agg(DISTINCT what, ', ') INTO found FROM (
    SELECT 'member of ' || a.roleid::regrole::text AS what FROM pg_auth_members a WHERE a.member = r
    UNION ALL
    SELECT 'granted to ' || a.member::regrole::text FROM pg_auth_members a WHERE a.roleid = r AND NOT (a.roleid = 'admin_notification_pseudonymiser'::regrole AND a.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                                                                                               AND a.admin_option AND NOT coalesce((to_jsonb(a) ->> 'inherit_option')::boolean, true)
                                                                                               AND NOT coalesce((to_jsonb(a) ->> 'set_option')::boolean, true)
                                                                                               AND (SELECT rolsuper FROM pg_roles WHERE oid = a.grantor)
                                                                                               AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user))
    UNION ALL
    SELECT CASE d.deptype WHEN 'o' THEN 'owner of ' WHEN 'r' THEN 'named in a policy on ' ELSE 'privileges on ' END
           || coalesce(pg_describe_object(d.classid, d.objid, d.objsubid), d.classid::regclass::text)
      FROM pg_shdepend d
     WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = r
       AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
       AND d.classid <> 'pg_auth_members'::regclass
       AND NOT (d.deptype = 'o' AND d.classid = 'pg_proc'::regclass
                AND d.objid IN ('admin.pseudonymise_notification_addresses(integer)'::regprocedure, 'admin.notification_addresses_due()'::regprocedure))
       AND NOT (d.deptype IN ('a', 'r') AND d.classid = 'pg_class'::regclass
                AND d.objid IN ('admin.notification_log'::regclass, 'admin.notification_pseudonym_key'::regclass))
       AND NOT (d.deptype = 'r' AND d.classid = 'pg_policy'::regclass
                AND d.objid IN (SELECT oid FROM pg_policy WHERE polrelid IN ('admin.notification_log'::regclass, 'admin.notification_pseudonym_key'::regclass)))
       AND NOT (d.deptype = 'a' AND d.classid = 'pg_namespace'::regclass AND d.objid = 'admin'::regnamespace)
       AND NOT (d.deptype = 'a' AND d.classid = 'pg_proc'::regclass AND d.objid = 'admin.notification_text_clean(text, integer)'::regprocedure)
  ) held;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'role admin_notification_pseudonymiser holds more than it needs: %; fix it by hand before 0077', found;
  END IF;
END $do$;

NOTIFY pgrst, 'reload schema';
