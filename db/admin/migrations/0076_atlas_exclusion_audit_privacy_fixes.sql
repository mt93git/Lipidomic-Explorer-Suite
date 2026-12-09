-- The review of 0075 (campaign "sample sync risks", batch W3 fixes, round 1, 2026-12-09). 0001-0075 are never edited.
-- Every function replaced here is recreated from its latest body (named in its section); CREATE OR REPLACE keeps its
-- owner, grants, SECURITY DEFINER and search_path, and the grants of every new or re-signed function are written here.
-- Every UPDATE has a WHERE clause (0052). Running it twice is harmless.
--
-- 1. ASTR1. 0075 sent the Atlas the note of every exclusion, also those written before 0075, when the patient page said
--    "the Atlas is not told": they were collected as lab-internal. admin.visit_atlas_exclusion gains note_for_atlas
--    (false for every existing mark, which stays internal); admin.set_visit_atlas_exclusion writes true on an exclusion
--    made from now on (the page says the Atlas shows its note) and refuses a note with an email address
--    (admin.looks_like_email_address), as it refuses a record number. admin.atlas_expectations() sends the reason and the
--    time of every active exclusion as before, and its note only when the mark says so and the note passes both checks
--    again at export; otherwise "note": null (bridge contract v1.8: the Atlas's reader accepts null). The revision is
--    bumped once when an excluded tube with a token exists, since its note becomes null.
-- 2. ASTR7. admin.atlas_registry_revision_log (new, one row per transaction that moved the revision: the first revision
--    it wrote) and admin.atlas_registry_lag(p_read) (lab staff only): the current revision and the first revision after
--    the one the Atlas last read (null when it is up to date), so the patient page measures a delay from the first
--    change the Atlas has not read, and keeps measuring from it while the delay lasts. Seeded with the current revision.
--    admin.bump_atlas_registry_revision (0052's body) writes it.
-- 3. ASTR6. admin.guard_audit_redaction (0075's body) also refuses a rule for a table that is not audited by
--    admin.record_audit alone (no zz_audit with it, or another trigger of its own writing admin.audit_event, as the
--    invitations' and access requests' do): such a rule would be accepted and redact nothing.
-- 4. ASTR3, ASTR5, ASTR2. The pseudonymisation of old email-log rows:
--    - ASTR3: the exception of admin.refuse_notification_log_change no longer reads the call stack or a session
--      setting. admin.pseudonymise_notification_addresses is owned by a role of its own, admin_notification_pseudonymiser
--      (NOLOGIN, no attribute, nobody is a member of it), which holds only SELECT of four columns and UPDATE of the
--      address and the error of the log's rows older than 12 months (RLS), and SELECT of the salt. The trigger lets an
--      UPDATE through only when the effective role (current_user, the definer inside that function) is that role.
--    - ASTR5: it takes p_limit (1 to 5000, default 500) and changes at most that many rows, the oldest first
--      (created_at, id), locked with SKIP LOCKED: each call is one short transaction, and two calls at once never wait
--      for each other or change one row twice. The cron route calls it again until a call changes fewer rows.
--    - ASTR2: a delivery error of such a row (notification_log.error) that names an address has every address replaced
--      by "[address removed]" (the app stops writing addresses in it too: src/lib/notifications.ts).
-- 5. ASTR9. The rollback below supersedes step 2 of 0075's: admin.record_audit is never put back to 0003's body (it reads
--    admin.audit_redaction, whose rules may belong to other changes; restoring 0003 would audit their values again).
--
-- Rollback (by hand, as the migration owner; no row is deleted). Run the statements between the markers below, as they
-- are, then, for 0075, steps 1 and 3 of its own rollback only (its step 2 is superseded: record_audit stays as it is).
-- note_for_atlas and admin.atlas_registry_revision_log stay (nothing reads them after the rollback); the role stays
-- without its function. Addresses and errors already pseudonymised stay so (one-way).
-- BEGIN rollback statements
--   DROP FUNCTION IF EXISTS admin.atlas_registry_lag(bigint);
--   DROP FUNCTION IF EXISTS admin.pseudonymise_notification_addresses(integer);
--   DROP POLICY IF EXISTS notification_log_pseudonymise_read ON admin.notification_log;
--   DROP POLICY IF EXISTS notification_log_pseudonymise_update ON admin.notification_log;
--   DROP POLICY IF EXISTS notification_pseudonym_key_read ON admin.notification_pseudonym_key;
--   REVOKE ALL ON admin.notification_log, admin.notification_pseudonym_key FROM admin_notification_pseudonymiser;
--   REVOKE USAGE ON SCHEMA admin FROM admin_notification_pseudonymiser;
--   CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $f$ BEGIN RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege'; END $f$;
--   CREATE OR REPLACE FUNCTION admin.bump_atlas_registry_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $f$ BEGIN UPDATE admin.atlas_registry_revision SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) WHERE singleton; RETURN NULL; END $f$;
--   NOTIFY pgrst, 'reload schema';
-- END rollback statements
-- Then, if wanted, admin.set_visit_atlas_exclusion and admin.atlas_expectations from 0075's rollback (step 1: 0055's and
-- 0066's bodies). admin.record_audit, admin.guard_audit_redaction and admin.audit_redaction stay.

-- ---------------------------------------------------------------- 1. only notes written for the Atlas reach it (ASTR1)

-- A text with something like an email address (a name, @, a domain with a dot and a letter), after NFKC (so a
-- full-width @ counts). The browser's copy: looksLikeEmailAddress in frontends/admin/src/lib/atlas-exclusion.ts.
CREATE OR REPLACE FUNCTION admin.looks_like_email_address(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce((normalize(p_text, NFKC) COLLATE pg_c_utf8) ~ '[^[:space:]@]@[^[:space:]@.]+\.[[:alpha:]]', false)
$$;
REVOKE EXECUTE ON FUNCTION admin.looks_like_email_address(text) FROM PUBLIC, anon, authenticated, service_role;

-- false for every mark written before this migration: those notes were written as the lab's own.
ALTER TABLE admin.visit_atlas_exclusion ADD COLUMN IF NOT EXISTS note_for_atlas boolean NOT NULL DEFAULT false;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'admin.visit_atlas_exclusion'::regclass AND conname = 'visit_atlas_exclusion_note_for_atlas') THEN
    ALTER TABLE admin.visit_atlas_exclusion ADD CONSTRAINT visit_atlas_exclusion_note_for_atlas CHECK (excluded OR NOT note_for_atlas);
  END IF;
END $do$;

-- 0055's body (the latest). Changes: a note with an email address is refused (both ways: an inclusion's note stays in
-- the Admin, but the rule is one), and an exclusion's note is written for the Atlas (note_for_atlas).
CREATE OR REPLACE FUNCTION admin.set_visit_atlas_exclusion(p_visit_id uuid, p_excluded boolean, p_reason text, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; current_mark admin.visit_atlas_exclusion; saved admin.visit_atlas_exclusion; v_note text := admin.clean_note(p_note);
BEGIN
  PERFORM admin.require_lab_writer('exclude a tube from the Atlas');
  IF p_excluded IS NULL THEN RAISE EXCEPTION 'Say whether the tube is excluded from the Atlas' USING ERRCODE = '22023'; END IF;
  IF p_excluded AND (p_reason IS NULL
      OR p_reason NOT IN ('sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other')) THEN
    RAISE EXCEPTION 'Choose a reason from the list' USING ERRCODE = '22023';
  END IF;
  IF NOT p_excluded AND p_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Including a tube again takes a note, not a reason' USING ERRCODE = '22023';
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
    VALUES (v.client_id, v.id, coalesce(current_mark.seq, 0) + 1, p_excluded, p_reason, v_note, auth.uid(), p_excluded)
    RETURNING * INTO saved;
  RETURN jsonb_build_object('seq', saved.seq, 'excluded', saved.excluded, 'reason', saved.reason, 'note', saved.note,
                            'created_by', saved.created_by, 'created_at', saved.created_at);
END $$;

-- 0075's body (the latest), with the note sent only when written for the Atlas and still clean of a record number and
-- an email address; otherwise null. Reason and time as before.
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
                       'reason', m.reason,
                       'note', CASE WHEN m.note_for_atlas AND NOT admin.looks_like_record_number(m.note)
                                         AND NOT admin.looks_like_email_address(m.note) THEN m.note END,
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

-- ---------------------------------------------------------------- 2. when the Atlas fell behind (ASTR7)

-- One row per transaction that moved the revision: the first revision it wrote. The Atlas only ever reads the last
-- revision of a committed transaction, so the first row after the revision it read is the first change it missed.
-- Nobody reads it but admin.atlas_registry_lag; nobody writes it but admin.bump_atlas_registry_revision and this file.
CREATE TABLE IF NOT EXISTS admin.atlas_registry_revision_log (
  xact     xid8 PRIMARY KEY DEFAULT pg_current_xact_id(),
  revision bigint NOT NULL UNIQUE,
  at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.atlas_registry_revision_log FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.atlas_registry_revision_log FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
ALTER TABLE admin.atlas_registry_revision_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.atlas_registry_revision_log FROM PUBLIC, anon, authenticated, service_role;

-- 0052's body (the latest), plus the transaction's first revision in the log.
CREATE OR REPLACE FUNCTION admin.bump_atlas_registry_revision() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r bigint;
BEGIN
  -- At commit, readers see the revision and its inputs together under MVCC.
  UPDATE admin.atlas_registry_revision
     SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
   WHERE singleton
  RETURNING revision INTO r;
  IF r IS NOT NULL THEN
    INSERT INTO admin.atlas_registry_revision_log (revision) VALUES (r) ON CONFLICT (xact) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;

-- The excluded tubes' notes become null (section 1): the revision moves once when such a tube has a token.
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton
   AND EXISTS (SELECT FROM admin.visit v
                WHERE v.tube_token IS NOT NULL
                  AND (SELECT m.excluded FROM admin.visit_atlas_exclusion m WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1));
-- The log starts at the current revision: an Atlas behind it is measured from here at the earliest.
INSERT INTO admin.atlas_registry_revision_log (revision)
  SELECT revision FROM admin.atlas_registry_revision WHERE singleton
ON CONFLICT DO NOTHING;

-- The current revision and, when p_read (the revision the Atlas last read) is older, the first revision after it
-- (null when the Atlas is up to date or p_read is unknown). Lab staff only.
CREATE OR REPLACE FUNCTION admin.atlas_registry_lag(p_read bigint) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r bigint; first_pending bigint;
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'Only lab staff read the Atlas registry revision' USING ERRCODE = '42501';
  END IF;
  SELECT revision INTO r FROM admin.atlas_registry_revision WHERE singleton;
  IF p_read IS NOT NULL AND p_read < r THEN
    SELECT coalesce(min(l.revision), r) INTO first_pending FROM admin.atlas_registry_revision_log l WHERE l.revision > p_read;
  END IF;
  RETURN jsonb_build_object('revision', r, 'first_pending', first_pending);
END $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_registry_lag(bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.atlas_registry_lag(bigint) TO authenticated;

-- ---------------------------------------------------------------- 3. a rule only where it redacts (ASTR6)

-- 0075's body, plus: the table must be audited by admin.record_audit, and by no other trigger writing the audit trail.
CREATE OR REPLACE FUNCTION admin.guard_audit_redaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE rel regclass;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'admin.audit_redaction is never changed: a column stays private once named' USING ERRCODE = 'insufficient_privilege';
  END IF;
  rel := to_regclass(format('admin.%I', NEW.table_name));
  IF NOT EXISTS (SELECT FROM pg_attribute a
                  WHERE a.attrelid = rel
                    AND a.attname = NEW.column_name AND a.attnum > 0 AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'admin.%.% is not a column: nothing to redact', NEW.table_name, NEW.column_name USING ERRCODE = '42703';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger t
                  WHERE t.tgrelid = rel AND NOT t.tgisinternal AND t.tgfoid = 'admin.record_audit()'::regprocedure)
     OR EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
                 WHERE t.tgrelid = rel AND NOT t.tgisinternal AND t.tgfoid <> 'admin.record_audit()'::regprocedure
                   AND p.prosrc ~* 'audit_event') THEN
    RAISE EXCEPTION 'admin.% is not audited by admin.record_audit alone: a rule there would redact nothing', NEW.table_name
      USING ERRCODE = 'feature_not_supported';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 4. old email-log rows (ASTR3, ASTR5, ASTR2)

DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'admin_notification_pseudonymiser') THEN
    CREATE ROLE admin_notification_pseudonymiser NOLOGIN;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'admin_notification_pseudonymiser'
             AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'role admin_notification_pseudonymiser exists with login or elevated attributes; fix it by hand before 0076';
  END IF;
END $do$;
GRANT USAGE ON SCHEMA admin TO admin_notification_pseudonymiser;
GRANT SELECT (id, created_at, email, error), UPDATE (email, error) ON admin.notification_log TO admin_notification_pseudonymiser;
GRANT SELECT ON admin.notification_pseudonym_key TO admin_notification_pseudonymiser;
DROP POLICY IF EXISTS notification_log_pseudonymise_read ON admin.notification_log;
CREATE POLICY notification_log_pseudonymise_read ON admin.notification_log FOR SELECT TO admin_notification_pseudonymiser
  USING (created_at < now() - interval '12 months');
DROP POLICY IF EXISTS notification_log_pseudonymise_update ON admin.notification_log;
CREATE POLICY notification_log_pseudonymise_update ON admin.notification_log FOR UPDATE TO admin_notification_pseudonymiser
  USING (created_at < now() - interval '12 months') WITH CHECK (created_at < now() - interval '12 months');
DROP POLICY IF EXISTS notification_pseudonym_key_read ON admin.notification_pseudonym_key;
CREATE POLICY notification_pseudonym_key_read ON admin.notification_pseudonym_key FOR SELECT TO admin_notification_pseudonymiser
  USING (true);

-- 0075's body, with the exception decided by the effective role instead of the call stack and a setting. That role is
-- reached only through admin.pseudonymise_notification_addresses (its owner; nobody is a member of it). An address
-- becomes a pseudonym; an error loses its addresses; nothing else changes, and only on a row older than 12 months.
CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_user = 'admin_notification_pseudonymiser'
     AND (to_jsonb(OLD) - 'email' - 'error') = (to_jsonb(NEW) - 'email' - 'error')
     AND OLD.created_at < now() - '12 months'::pg_catalog.interval
     AND (NEW.email = OLD.email
          OR (OLD.email !~ '^pseudonym:[0-9a-f]{16}$' AND NEW.email ~ '^pseudonym:[0-9a-f]{16}$'))
     AND (NEW.error IS NOT DISTINCT FROM OLD.error
          OR NEW.error = left(regexp_replace(OLD.error, '[^[:space:]@<>()",]+@[^[:space:]@<>()",]+', '[address removed]', 'g'), 1000))
     AND (NEW.email, NEW.error) IS DISTINCT FROM (OLD.email, OLD.error) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

-- 0075's body, by batches. The membership and CREATE on the schema are lent to the migration owner and the role only
-- for the change of owner, and taken back right after (PostgreSQL asks for both).
-- By name through format(), never the keyword CURRENT_USER: on Supabase's image (supabase/postgres 17.6.1.136, its
-- supautils) a role grant naming CURRENT_USER crashes the server (staging, 2026-12-09).
DO $lend$ BEGIN EXECUTE format('GRANT admin_notification_pseudonymiser TO %I', current_user); END $lend$;
GRANT CREATE ON SCHEMA admin TO admin_notification_pseudonymiser;
DROP FUNCTION IF EXISTS admin.pseudonymise_notification_addresses();
CREATE OR REPLACE FUNCTION admin.pseudonymise_notification_addresses(p_limit integer DEFAULT 500) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_salt text; n integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'Pseudonymise 1 to 5000 rows at a time' USING ERRCODE = '22023';
  END IF;
  SELECT k.salt INTO STRICT v_salt FROM admin.notification_pseudonym_key k WHERE k.singleton;
  WITH due AS (
    SELECT l.id FROM admin.notification_log l
     WHERE l.created_at < now() - interval '12 months'
       AND (l.email !~ '^pseudonym:[0-9a-f]{16}$' OR l.error ~ '[^[:space:]@<>()",]+@[^[:space:]@<>()",]+')
     ORDER BY l.created_at, l.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE admin.notification_log l
     SET email = CASE WHEN l.email ~ '^pseudonym:[0-9a-f]{16}$' THEN l.email
                      ELSE 'pseudonym:' || left(encode(sha256(convert_to(v_salt || ':' || lower(btrim(l.email)), 'UTF8')), 'hex'), 16) END,
         error = CASE WHEN l.error ~ '[^[:space:]@<>()",]+@[^[:space:]@<>()",]+'
                      THEN left(regexp_replace(l.error, '[^[:space:]@<>()",]+@[^[:space:]@<>()",]+', '[address removed]', 'g'), 1000)
                      ELSE l.error END
    FROM due
   WHERE l.id = due.id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
-- The grants first: once the role owns it, only the role could change them.
REVOKE EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.pseudonymise_notification_addresses(integer) TO service_role;
ALTER FUNCTION admin.pseudonymise_notification_addresses(integer) OWNER TO admin_notification_pseudonymiser;
REVOKE CREATE ON SCHEMA admin FROM admin_notification_pseudonymiser;
DO $back$ BEGIN EXECUTE format('REVOKE admin_notification_pseudonymiser FROM %I', current_user); END $back$;

NOTIFY pgrst, 'reload schema';
