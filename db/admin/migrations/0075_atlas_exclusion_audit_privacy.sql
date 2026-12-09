-- The bridge and privacy (campaign "sample sync risks", batch W3, 2026-12-08). 0001-0068 are never edited. Every
-- function replaced here is recreated from its latest body (named in its section) with the same signature, so CREATE OR
-- REPLACE keeps its owner, grants, SECURITY DEFINER and search_path; every new function has its grants written here.
-- Every UPDATE has a WHERE clause (0052). Running it twice is harmless (IF NOT EXISTS, OR REPLACE, ON CONFLICT DO
-- NOTHING; the revision bump of section 1 only moves the revision forward again).
--
-- 1. Risk 5 (Admin side). Decided by the project owner (2026-12-08): an exclusion from the Atlas made in the Admin (0055,
--    admin.visit_atlas_exclusion) reaches the Atlas as a WARNING, never as an automatic exclusion. Bridge contract v1.8
--    (docs/integration/admin-atlas-bridge.md): every row of admin.atlas_expectations() gains the key "admin_exclusion":
--    null when the visit has no active exclusion (no mark, or its latest mark is an inclusion), otherwise
--    {"reason": <0055's reason code>, "note": <the mark's note>, "excluded_at": <ISO 8601 UTC time of that mark>}. The
--    row's state and reason are computed as before (an excluded tube stays "expected"); every other key is unchanged.
--    Every new mark (exclusion or inclusion again; the table is append-only) bumps the registry revision at commit, as a
--    write of a visit does (0051, 0052's function), so the Atlas reads the registry again. The tubes already excluded
--    when this migration runs gain the key now: the revision is bumped once here when such a tube has a token.
--    admin.atlas_registry_revision_now(): the current revision, for the patient page (lab staff only), which warns when
--    the revision the Atlas last read (its status file, point 5) has been older than the current one for over 2 hours.
-- 2. Risk 31. The audit trail no longer keeps the values of the clinical fields of admin.patient (0045: disease_category,
--    diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge). admin.audit_redaction (new,
--    lab-only, one row per audited table and column) names the columns whose VALUES are left out of both the before
--    and the after row of admin.audit_event; admin.record_audit (0003's body) reads it and adds to the after row the key
--    "redacted_fields_changed": the names of those columns that changed (on an INSERT: that are not null), sorted. A
--    table without a row in admin.audit_redaction is audited exactly as before. Existing audit rows are not touched
--    (audit_event stays append-only). Another change can name more private columns with an INSERT into
--    admin.audit_redaction, without replacing admin.record_audit again; a name that is not a column of that admin table
--    is refused.
-- 3. Risk 32. The recipient address of an admin.notification_log row older than 12 months is replaced by a stable
--    pseudonym, 'pseudonym:' + the first 16 hex digits of SHA-256(salt + ':' + the lower-cased, trimmed address): the same
--    address always gives the same pseudonym, so the log still tells how many emails one person received, never who.
--    The salt is random, made here once, in admin.notification_pseudonym_key (new; nobody reads it but the function
--    below; never audited, so it is not copied into audit_event). admin.pseudonymise_notification_addresses() (new,
--    SECURITY DEFINER, service role only) does it and answers how many rows changed; the Admin's
--    POST /api/cron/pseudonymise-notifications (ADMIN_CRON_SECRET) calls it from a server timer. The append-only rule of
--    0028 (admin.refuse_notification_log_change) gains ONE exception: an UPDATE made by that function's own statement,
--    of a row older than 12 months, that changes only the address, from a real address to a pseudonym. Every other
--    UPDATE, every DELETE and TRUNCATE is still refused.
--
-- Rollback (by hand, as the migration owner; no row is deleted):
--   1. DROP TRIGGER IF EXISTS bump_atlas_registry_revision ON admin.visit_atlas_exclusion; run again the body of
--      admin.atlas_expectations from 0066_one_draw_one_visit.sql (the Atlas then reads null for every exclusion: tell
--      the Atlas's maintainer, its reader accepts a row without the key); DROP FUNCTION IF EXISTS
--      admin.atlas_registry_revision_now(). The revision only moves forward: do not lower it.
--   2. Run again the body of admin.record_audit from 0003_rules.sql (clinical values are audited again from then on).
--      admin.audit_redaction stays (nothing reads it after the rollback).
--   3. Run again the body of admin.refuse_notification_log_change from 0028_notifications.sql; DROP FUNCTION IF EXISTS
--      admin.pseudonymise_notification_addresses(); admin.notification_pseudonym_key stays (keep the salt: a later
--      re-apply then gives the same pseudonyms). Addresses already pseudonymised stay pseudonymised (one-way).
--   4. NOTIFY pgrst, 'reload schema'.

-- ---------------------------------------------------------------- 1. the exclusion reaches the Atlas (risk 5)

-- 0066's body (the latest; 0067 and 0068 keep it), plus admin_exclusion from the visit's latest mark when it excludes.
CREATE OR REPLACE FUNCTION admin.atlas_expectations() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
    WITH draws AS (
      SELECT v.tube_token AS token, v.tube_issue AS issue,
             CASE WHEN admin.atlas_label(p.code) IS NOT NULL
                  THEN admin.atlas_label(p.code) || coalesce('-D' || v.day, '') END AS label,
             to_char(v.received_on::timestamp, 'YYYY-MM-DD') AS received_on,
             CASE WHEN 'behaviour_atlas' = ANY(v.requested_for) AND v.archived_at IS NULL AND p.archived_at IS NULL AND c.archived_at IS NULL
                  THEN 'expected' ELSE 'withdrawn' END AS state,
             CASE WHEN v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL THEN 'archived'
                  WHEN NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN 'request_removed' END AS reason,
             (SELECT CASE WHEN m.excluded THEN jsonb_build_object(
                       'reason', m.reason, 'note', m.note,
                       'excluded_at', to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END
                FROM admin.visit_atlas_exclusion m
               WHERE m.visit_id = v.id
               ORDER BY m.seq DESC LIMIT 1) AS admin_exclusion
        FROM admin.visit v
        JOIN admin.patient p ON p.id = v.patient_id
        JOIN admin.client c ON c.id = p.client_id
       WHERE v.tube_token IS NOT NULL
    )
    SELECT jsonb_build_object('revision', r.revision, 'count', snapshot.count, 'rows', snapshot.rows)
      FROM admin.atlas_registry_revision r
      CROSS JOIN (SELECT count(*) AS count, coalesce(jsonb_agg(to_jsonb(draws) ORDER BY token), '[]'::jsonb) AS rows
                    FROM draws) snapshot $$;

-- Every new mark changes what the Atlas reads: the revision moves at commit, as for a write of a visit (0051's
-- constraint triggers, 0052's function). The table is append-only (0055), so INSERT is its only write.
-- (A constraint trigger has no OR REPLACE: created only when missing.)
DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'admin.visit_atlas_exclusion'::regclass AND tgname = 'bump_atlas_registry_revision') THEN
    CREATE CONSTRAINT TRIGGER bump_atlas_registry_revision AFTER INSERT ON admin.visit_atlas_exclusion
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION admin.bump_atlas_registry_revision();
  END IF;
END $do$;

-- The tubes already excluded now carry the key: bumped only when one of them has a token.
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton
   AND EXISTS (SELECT FROM admin.visit v
                WHERE v.tube_token IS NOT NULL
                  AND (SELECT m.excluded FROM admin.visit_atlas_exclusion m WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1));

-- The current registry revision, for the patient page's warning (lab staff only; anyone else is refused).
CREATE OR REPLACE FUNCTION admin.atlas_registry_revision_now() RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r bigint;
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'Only lab staff read the Atlas registry revision' USING ERRCODE = '42501';
  END IF;
  SELECT revision INTO r FROM admin.atlas_registry_revision WHERE singleton;
  RETURN r;
END $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_registry_revision_now() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.atlas_registry_revision_now() TO authenticated;

-- ---------------------------------------------------------------- 2. the audit keeps which clinical fields changed (risk 31)

-- One row per audited admin table and column whose values the audit trail never keeps. Lab-only: lab staff read it;
-- nobody writes it but a migration (no grant). Never updated or deleted: a column stays private once named.
CREATE TABLE IF NOT EXISTS admin.audit_redaction (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  table_name  text NOT NULL,
  column_name text NOT NULL,
  UNIQUE (table_name, column_name)
);

-- A name that is not a column of that admin table would redact nothing: refused. Never changed once written.
CREATE OR REPLACE FUNCTION admin.guard_audit_redaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'admin.audit_redaction is never changed: a column stays private once named' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute a
                  WHERE a.attrelid = to_regclass(format('admin.%I', NEW.table_name))
                    AND a.attname = NEW.column_name AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'admin.%.% is not a column: nothing to redact', NEW.table_name, NEW.column_name USING ERRCODE = '42703';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_audit_redaction() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER guard_audit_redaction BEFORE INSERT OR UPDATE ON admin.audit_redaction
  FOR EACH ROW EXECUTE FUNCTION admin.guard_audit_redaction();
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.audit_redaction FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.audit_redaction FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.audit_redaction FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.audit_redaction ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_redaction_read ON admin.audit_redaction;
CREATE POLICY audit_redaction_read ON admin.audit_redaction FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.audit_redaction FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.audit_redaction TO authenticated;

-- 0003's body. The client and the entity are read from the whole row first; then the named columns' values are left out
-- of both rows, and the after row says which of them changed. A table with no named column: exactly 0003's row. Same
-- search_path as 0003 (no pg_temp): every type is written with its schema, so a caller's temporary type is never used.
CREATE OR REPLACE FUNCTION admin.record_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  after_row pg_catalog.jsonb := to_jsonb(NEW);
  before_row pg_catalog.jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
  redacted pg_catalog.text[];
BEGIN
  SELECT array_agg(r.column_name ORDER BY r.column_name) INTO redacted
    FROM admin.audit_redaction r WHERE r.table_name = TG_TABLE_NAME;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(),
          CASE WHEN TG_TABLE_NAME = 'client' THEN NEW.id ELSE (after_row ->> 'client_id')::pg_catalog.uuid END,
          TG_TABLE_NAME, NEW.id, TG_OP,
          CASE WHEN redacted IS NULL THEN before_row ELSE before_row - redacted END,
          CASE WHEN redacted IS NULL THEN after_row
               ELSE (after_row - redacted) || jsonb_build_object('redacted_fields_changed', to_jsonb(ARRAY(
                      SELECT col FROM unnest(redacted) AS col
                       WHERE coalesce(before_row -> col, 'null'::pg_catalog.jsonb) IS DISTINCT FROM coalesce(after_row -> col, 'null'::pg_catalog.jsonb)
                       ORDER BY col))) END);
  RETURN NULL;
END $$;

-- The clinical fields of a patient (0043's disease_category, 0045's allowlist).
INSERT INTO admin.audit_redaction (table_name, column_name)
  SELECT 'patient', col FROM unnest(ARRAY['disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level',
                                         'died_in_hospital', 'days_to_discharge']) AS col
ON CONFLICT (table_name, column_name) DO NOTHING;

-- ---------------------------------------------------------------- 3. old notification addresses pseudonymised (risk 32)

-- The salt of the pseudonyms: one row, random, made once. No grant and no policy: only the definer function reads it.
CREATE TABLE IF NOT EXISTS admin.notification_pseudonym_key (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  created_at timestamptz NOT NULL DEFAULT now(),
  salt       text NOT NULL CHECK (salt ~ '^[0-9a-f]{64}$')
);
CREATE OR REPLACE FUNCTION admin.refuse_notification_pseudonym_key_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'admin.notification_pseudonym_key is never changed or deleted (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_notification_pseudonym_key_change() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER refuse_update BEFORE UPDATE ON admin.notification_pseudonym_key
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_notification_pseudonym_key_change();
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.notification_pseudonym_key FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.notification_pseudonym_key FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
ALTER TABLE admin.notification_pseudonym_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.notification_pseudonym_key FROM PUBLIC, anon, authenticated, service_role;
-- 2 x gen_random_uuid() (244 random bits, no pgcrypto), as the invitation tokens of 0015.
INSERT INTO admin.notification_pseudonym_key (salt)
  VALUES (encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'))
ON CONFLICT (singleton) DO NOTHING;

-- 0028's body, with the one exception of section 3. Nobody but the migration owner can UPDATE this table at all (0028's
-- grants: the app role reads, the service role inserts); the exception keeps the owner's own statements append-only
-- too, except the one statement of admin.pseudonymise_notification_addresses. Both are checked: that function marks its
-- transaction for its one UPDATE (admin.notification_log_pseudonymise, a transaction-local setting it clears right
-- after), and the PL/pgSQL call stack (PG_CONTEXT) shows, after this function's own frame, an UPDATE of this table run
-- by a function of that name (the first "PL/pgSQL function" frame after this one).
CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE ctx pg_catalog.text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    GET DIAGNOSTICS ctx = PG_CONTEXT;
    IF current_setting('admin.notification_log_pseudonymise', true) = 'on'
       AND split_part(ctx, E'\n', 2) LIKE 'SQL statement "UPDATE admin.notification_log %'
       AND substring(ctx from '\nPL/pgSQL function ([^\n]*)') ~ '^(admin\.)?pseudonymise_notification_addresses\(\) line [0-9]+ at SQL statement$'
       AND (to_jsonb(OLD) - 'email') = (to_jsonb(NEW) - 'email')
       AND OLD.created_at < now() - '12 months'::pg_catalog.interval
       AND OLD.email !~ '^pseudonym:[0-9a-f]{16}$'
       AND NEW.email ~ '^pseudonym:[0-9a-f]{16}$' THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

-- Replaces the address of every row older than 12 months that is not a pseudonym yet. Answers how many changed.
CREATE OR REPLACE FUNCTION admin.pseudonymise_notification_addresses() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_salt text; n integer;
BEGIN
  SELECT k.salt INTO STRICT v_salt FROM admin.notification_pseudonym_key k WHERE k.singleton;
  PERFORM set_config('admin.notification_log_pseudonymise', 'on', true);
  UPDATE admin.notification_log l
     SET email = 'pseudonym:' || left(encode(sha256(convert_to(v_salt || ':' || lower(btrim(l.email)), 'UTF8')), 'hex'), 16)
   WHERE l.created_at < now() - interval '12 months'
     AND l.email !~ '^pseudonym:[0-9a-f]{16}$';
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('admin.notification_log_pseudonymise', '', true);
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses() TO service_role;

NOTIFY pgrst, 'reload schema';
