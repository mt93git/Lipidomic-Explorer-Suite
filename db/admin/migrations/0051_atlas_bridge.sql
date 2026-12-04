-- The Admin side of the Behaviour Atlas bridge (docs/integration/admin-atlas-bridge.md, points 1 to 4).
--
-- A tube token and its issue are operational identifiers, not secrets: the token is printed in movie file names. They
-- are columns of admin.visit and are read under that table's row-level security (0043: lab staff read every visit, a
-- client member the visits of its clients); nothing here widens it. Only the database generates them
-- (guard_atlas_visit): no writer supplies or changes them, whatever path writes the visit.
-- Batch writers lock patients in UUID order before locking visits. The registry revision is locked at commit by
-- deferred triggers. Apply the whole file in one transaction; the reader role is checked before creating the bridge.
-- sample_visit_fk is deferred so reassignment locks patients before the foreign key takes its visit locks.
--
-- Round 2 limits: clients can read tokens on visits they can already see. The label uses the stored study day.
-- Deployment starts without an Atlas reader role or publicly executable Admin routines, and the app leaves constraints
-- deferred. Retry a transaction if a direct visit request or concurrent patient reassignment deadlocks, two token
-- candidates collide in opposite orders, or a direct REPEATABLE READ write uses a stale snapshot. The existing audit
-- trigger can still fail if a session supplies a temporary type with the same name.

-- Finish the reader role checks before creating bridge objects or granting access. As in the original role policy,
-- revoke what the owner can revoke in admin and refuse other holdings in this database or at cluster level.
DO $$
DECLARE reader oid; found text;
BEGIN
  SELECT oid INTO reader FROM pg_roles WHERE rolname = 'atlas_reader';
  IF reader IS NULL THEN RETURN; END IF;

  IF EXISTS (SELECT FROM pg_roles WHERE oid = reader
             AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'role atlas_reader exists with login or elevated attributes; fix it by hand before 0051';
  END IF;

  REVOKE ALL ON ALL TABLES IN SCHEMA admin FROM atlas_reader;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA admin FROM atlas_reader;
  REVOKE ALL ON ALL ROUTINES IN SCHEMA admin FROM atlas_reader;
  REVOKE ALL ON SCHEMA admin FROM atlas_reader;

  SELECT string_agg(DISTINCT what, ', ') INTO found FROM (
    SELECT 'member of ' || roleid::regrole::text AS what FROM pg_auth_members WHERE member = reader
    UNION ALL
    SELECT CASE d.deptype WHEN 'o' THEN 'owner of ' WHEN 'r' THEN 'named in a policy on ' ELSE 'privileges on ' END
           || coalesce(pg_describe_object(d.classid, d.objid, d.objsubid), d.classid::regclass::text)
      FROM pg_shdepend d
     WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = reader
       AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
       AND d.classid <> 'pg_auth_members'::regclass
       AND NOT (d.deptype = 'a' AND d.objsubid = 0
                AND d.classid = 'pg_namespace'::regclass AND d.objid = 'admin'::regnamespace)
  ) held;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'role atlas_reader holds more than EXECUTE on admin.atlas_expectations(): %; fix it by hand before 0051', found;
  END IF;
END $$;

CREATE FUNCTION admin.is_atlas_bridge_code(p_code text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(p_code COLLATE "C" ~ '^[A-Za-z]{1,12}-[0-9]{1,6}$'
                  AND p_code COLLATE "C" !~ '^[Dd]-'
                  AND NOT admin.looks_like_mrn(p_code), false) $$;

ALTER TABLE admin.visit
  ADD COLUMN tube_token text UNIQUE CHECK (tube_token COLLATE "C" ~ '^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$'),
  ADD COLUMN tube_issue uuid,
  ADD COLUMN requested_by uuid REFERENCES auth.users,
  ADD COLUMN requested_for text[] NOT NULL DEFAULT '{}',
  ADD COLUMN partner_recipient text,
  ADD COLUMN received_on date,
  ADD COLUMN atlas_requested_at timestamptz,
  ADD COLUMN requested_for_cleared_at timestamptz,
  ADD CONSTRAINT visit_requested_for_allowed CHECK (requested_for <@ ARRAY['behaviour_atlas', 'partner_centre']),
  ADD CONSTRAINT visit_atlas_request_has_token CHECK (NOT ('behaviour_atlas' = ANY(requested_for)) OR tube_token IS NOT NULL),
  ADD CONSTRAINT visit_tube_has_issue CHECK ((tube_token IS NULL) = (tube_issue IS NULL)),
  ADD CONSTRAINT visit_tube_reception_date CHECK (
    tube_token IS NULL OR (received_on IS NOT NULL AND received_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31')
  ),
  ADD CONSTRAINT visit_tube_day_range CHECK (tube_token IS NULL OR day BETWEEN 0 AND 999);

CREATE UNIQUE INDEX visit_pending_reception ON admin.visit (patient_id, received_on) WHERE day IS NULL;

-- PostgreSQL still checks that the sample points to a visit of its own client at commit.
ALTER TABLE admin.sample ALTER CONSTRAINT sample_visit_fk DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE admin.atlas_registry_revision (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL
);
INSERT INTO admin.atlas_registry_revision (revision) VALUES (floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
ALTER TABLE admin.atlas_registry_revision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.atlas_registry_revision FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.atlas_registry_revision
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.atlas_registry_revision
  FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

CREATE FUNCTION admin.new_atlas_tube_token() RETURNS text
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE alphabet constant text := 'BCDFGHJKLMNPQRSTVWXZ23456789';
        token text := 'T-'; random_byte integer;
BEGIN
  WHILE length(token) < 7 LOOP
    -- The first byte of a v4 UUID has no version/variant bits. Reject 252..255 before taking the remainder.
    random_byte := get_byte(uuid_send(gen_random_uuid()), 0);
    IF random_byte < 252 THEN
      token := token || substr(alphabet, random_byte % 28 + 1, 1);
    END IF;
  END LOOP;
  RETURN token;
END $$;

-- Trim Unicode 17 separators and controls (Z, Cc, Cf) after NFKC, independently of the database locale.
-- U+0000 cannot occur in PostgreSQL text.
CREATE FUNCTION admin.atlas_partner_recipient(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT nullif(regexp_replace(normalize(p_text, NFKC) COLLATE "C",
                               '^' || blank || '+|' || blank || '+$', '', 'g'), '')
    FROM (VALUES (U&'[\0001-\0020\007f-\00a0\00ad\0600-\0605\061c\06dd\070f\0890-\0891\08e2\1680\180e' ||
                  U&'\2000-\200f\2028-\202f\205f-\2064\2066-\206f\3000\feff\fff9-\fffb\+0110bd\+0110cd' ||
                  U&'\+013430-\+01343f\+01bca0-\+01bca3\+01d173-\+01d17a\+0e0001\+0e0020-\+0e007f]')) AS chars(blank) $$;

-- Unicode 17 General_Category=Decimal_Number (Nd). The explicit ranges keep the count locale-independent.
-- The visit guard passes the stored, NFKC-normalised recipient.
CREATE FUNCTION admin.atlas_partner_recipient_has_mrn(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(regexp_count(p_text COLLATE "C",
    U&'[\0030-\0039\0660-\0669\06f0-\06f9\07c0-\07c9\0966-\096f\09e6-\09ef\0a66-\0a6f\0ae6-\0aef' ||
    U&'\0b66-\0b6f\0be6-\0bef\0c66-\0c6f\0ce6-\0cef\0d66-\0d6f\0de6-\0def\0e50-\0e59\0ed0-\0ed9' ||
    U&'\0f20-\0f29\1040-\1049\1090-\1099\17e0-\17e9\1810-\1819\1946-\194f\19d0-\19d9\1a80-\1a89' ||
    U&'\1a90-\1a99\1b50-\1b59\1bb0-\1bb9\1c40-\1c49\1c50-\1c59\a620-\a629\a8d0-\a8d9\a900-\a909' ||
    U&'\a9d0-\a9d9\a9f0-\a9f9\aa50-\aa59\abf0-\abf9\ff10-\ff19\+0104a0-\+0104a9\+010d30-\+010d39' ||
    U&'\+010d40-\+010d49\+011066-\+01106f\+0110f0-\+0110f9\+011136-\+01113f\+0111d0-\+0111d9' ||
    U&'\+0112f0-\+0112f9\+011450-\+011459\+0114d0-\+0114d9\+011650-\+011659\+0116c0-\+0116c9' ||
    U&'\+0116d0-\+0116e3\+011730-\+011739\+0118e0-\+0118e9\+011950-\+011959\+011bf0-\+011bf9' ||
    U&'\+011c50-\+011c59\+011d50-\+011d59\+011da0-\+011da9\+011de0-\+011de9\+011f50-\+011f59' ||
    U&'\+016130-\+016139\+016a60-\+016a69\+016ac0-\+016ac9\+016b50-\+016b59\+016d70-\+016d79' ||
    U&'\+01ccf0-\+01ccf9\+01d7ce-\+01d7ff\+01e140-\+01e149\+01e2f0-\+01e2f9\+01e4f0-\+01e4f9' ||
    U&'\+01e5f1-\+01e5fa\+01e950-\+01e959\+01fbf0-\+01fbf9]') >= 7, false) $$;

CREATE FUNCTION admin.guard_atlas_visit() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE had_request boolean := false; patient_code text; candidate text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.tube_token IS NOT NULL THEN
      RAISE EXCEPTION 'Delete of a visit with an Atlas token is not allowed' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.requested_for_cleared_at IS NOT NULL THEN
      RAISE EXCEPTION 'The Atlas request clearance time is generated by the database; it cannot be written'
        USING ERRCODE = '428C9';
    END IF;
    IF NEW.tube_token IS NOT NULL OR NEW.tube_issue IS NOT NULL OR NEW.atlas_requested_at IS NOT NULL THEN
      RAISE EXCEPTION 'The Atlas token, its issue and the first request time are generated by the database; they cannot be written'
        USING ERRCODE = '428C9';
    END IF;
  ELSE
    had_request := 'behaviour_atlas' = ANY(OLD.requested_for);
    IF NEW.requested_for_cleared_at IS DISTINCT FROM OLD.requested_for_cleared_at THEN
      RAISE EXCEPTION 'The Atlas request clearance time is generated by the database; it cannot be written'
        USING ERRCODE = '428C9';
    END IF;
    IF (OLD.tube_token IS NOT NULL AND (NEW.tube_token, NEW.tube_issue, NEW.patient_id)
                              IS DISTINCT FROM (OLD.tube_token, OLD.tube_issue, OLD.patient_id))
       OR (OLD.atlas_requested_at IS NOT NULL AND NEW.atlas_requested_at IS DISTINCT FROM OLD.atlas_requested_at) THEN
      RAISE EXCEPTION 'Cannot change the Atlas token, issue, patient or first request time after issuance'
        USING ERRCODE = '55000';
    END IF;
    IF (NEW.tube_token, NEW.tube_issue, NEW.atlas_requested_at)
       IS DISTINCT FROM (OLD.tube_token, OLD.tube_issue, OLD.atlas_requested_at) THEN
      RAISE EXCEPTION 'The Atlas token, its issue and the first request time are generated by the database; they cannot be written'
        USING ERRCODE = '428C9';
    END IF;
    IF had_request AND NOT ('behaviour_atlas' = ANY(NEW.requested_for)) THEN
      NEW.requested_for_cleared_at := clock_timestamp();
    END IF;
  END IF;

  NEW.partner_recipient := admin.atlas_partner_recipient(NEW.partner_recipient);

  IF NEW.requested_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.requested_by IS DISTINCT FROM OLD.requested_by)
     AND NOT (admin.is_lab_staff(NEW.requested_by) OR admin.is_client_member(NEW.requested_by, NEW.client_id)) THEN
    RAISE EXCEPTION 'The requester must be lab staff or a live client member' USING ERRCODE = '22023';
  END IF;
  IF 'partner_centre' = ANY(NEW.requested_for) AND NEW.partner_recipient IS NULL THEN
    RAISE EXCEPTION 'A partner recipient is required for a partner centre request' USING ERRCODE = '22023';
  END IF;
  IF admin.atlas_partner_recipient_has_mrn(NEW.partner_recipient) THEN
    RAISE EXCEPTION 'The partner recipient must not contain a medical record number' USING ERRCODE = '22023';
  END IF;

  IF 'behaviour_atlas' = ANY(NEW.requested_for) AND NOT had_request THEN
    -- The row lock serializes issuance with a change of the patient's code.
    SELECT code INTO patient_code FROM admin.patient WHERE id = NEW.patient_id FOR SHARE;
    IF NOT admin.is_atlas_bridge_code(patient_code) THEN
      RAISE EXCEPTION 'The patient code is not an Atlas bridge code' USING ERRCODE = '22023';
    END IF;
    IF NEW.received_on IS NULL OR NEW.received_on NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' THEN
      RAISE EXCEPTION 'Enter a valid reception date before requesting the Atlas' USING ERRCODE = '55000';
    END IF;
    IF NEW.day NOT BETWEEN 0 AND 999 THEN
      RAISE EXCEPTION 'The Atlas visit day must be between 0 and 999' USING ERRCODE = '22023';
    END IF;
    IF NEW.tube_token IS NULL THEN
      -- Every path retries a taken token. The candidate's lock lasts until commit, so a writer of the same candidate
      -- waits for this one and then sees it taken.
      LOOP
        candidate := admin.new_atlas_tube_token();
        PERFORM pg_advisory_xact_lock(hashtext('admin.atlas_tube_token:' || candidate));
        EXIT WHEN NOT EXISTS (SELECT FROM admin.visit WHERE tube_token = candidate);
      END LOOP;
      NEW.tube_token := candidate;
      NEW.tube_issue := gen_random_uuid();
      NEW.atlas_requested_at := clock_timestamp();
    END IF;
  END IF;
  IF NEW.tube_token IS NOT NULL
     AND (NEW.received_on IS NULL OR NEW.received_on NOT BETWEEN DATE '0001-01-01' AND DATE '9999-12-31') THEN
    RAISE EXCEPTION 'A visit with an Atlas token requires a valid reception date'
      USING ERRCODE = '23514', CONSTRAINT = 'visit_tube_reception_date';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER guard_atlas_visit BEFORE INSERT OR UPDATE OR DELETE ON admin.visit
  FOR EACH ROW EXECUTE FUNCTION admin.guard_atlas_visit();

CREATE FUNCTION admin.guard_atlas_patient_code() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF NOT admin.is_atlas_bridge_code(NEW.code) AND EXISTS (
    SELECT FROM admin.visit WHERE patient_id = OLD.id AND tube_token IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A patient with an issued Atlas token must keep a bridge code' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER guard_atlas_patient_code BEFORE UPDATE ON admin.patient
  FOR EACH ROW WHEN (OLD.code IS DISTINCT FROM NEW.code) EXECUTE FUNCTION admin.guard_atlas_patient_code();

-- Lock a visit after its patient (the order of receive_tube and of the clinical import, 0047). Returns the locked row.
CREATE FUNCTION admin.lock_atlas_visit(p_visit_id uuid) RETURNS admin.visit
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; v_patient uuid;
BEGIN
  LOOP
    SELECT patient_id INTO v_patient FROM admin.visit WHERE id = p_visit_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'visit % not found', p_visit_id USING ERRCODE = 'no_data_found'; END IF;
    PERFORM FROM admin.patient WHERE id = v_patient FOR SHARE;
    SELECT * INTO v FROM admin.visit WHERE id = p_visit_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'visit % not found', p_visit_id USING ERRCODE = 'no_data_found'; END IF;
    EXIT WHEN v.patient_id = v_patient;
  END LOOP;
  RETURN v;
END $$;

-- Lock every patient in UUID order before attempting any visit write.
CREATE FUNCTION admin.lock_atlas_visits(p_visit_ids uuid[]) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE patients uuid[]; locked_visit record;
BEGIN
  patients := ARRAY(SELECT DISTINCT patient_id FROM admin.visit WHERE id = ANY(p_visit_ids));
  PERFORM id FROM admin.patient WHERE id = ANY(patients) ORDER BY id FOR SHARE;
  FOR locked_visit IN
    SELECT id, patient_id FROM admin.visit WHERE id = ANY(p_visit_ids) ORDER BY id FOR UPDATE
  LOOP
    IF locked_visit.patient_id <> ALL(patients) THEN
      RAISE EXCEPTION 'A visit changed patient while locking Atlas visits' USING ERRCODE = '40001';
    END IF;
  END LOOP;
END $$;

-- Apply new request metadata to the locked draw. The unique constraint arbitrates token collisions.
CREATE FUNCTION admin.merge_visit_requests(p_visit_id uuid, p_requested_by uuid, p_requested_for text[], p_partner_recipient text)
  RETURNS admin.visit LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; constraint_name text;
BEGIN
  LOOP
    BEGIN
      UPDATE admin.visit
         SET requested_by = coalesce(requested_by, p_requested_by),
             requested_for = ARRAY(SELECT DISTINCT destination
                                     FROM unnest(requested_for || p_requested_for) AS d(destination)
                                    ORDER BY destination),
             partner_recipient = coalesce(admin.atlas_partner_recipient(p_partner_recipient), partner_recipient)
       WHERE id = p_visit_id RETURNING * INTO STRICT v;
      RETURN v;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS constraint_name = CONSTRAINT_NAME;
      IF constraint_name IS DISTINCT FROM 'visit_tube_token_key' THEN RAISE; END IF;
    END;
  END LOOP;
END $$;

-- Replace the RPC signature so the existing three- and four-argument calls resolve through defaults.
DROP FUNCTION admin.receive_tube(uuid, text, int, uuid);
CREATE FUNCTION admin.receive_tube(
  p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; o admin."order"; m text[] := regexp_match(btrim(p_code), '^([A-Za-z]+)-?([0-9]+)$'); v_code text;
        p admin.patient; v admin.visit; v_patient_created boolean; v_visit_created boolean;
        reception_date date := coalesce(p_received_on, (clock_timestamp() AT TIME ZONE 'America/New_York')::date);
BEGIN
  PERFORM admin.require_lab_writer('receive tubes');
  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
    IF NOT FOUND OR o.client_id <> c.id THEN
      RAISE EXCEPTION 'order not found for client %', c.name USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  IF admin.looks_like_mrn(p_code) THEN
    RAISE EXCEPTION 'Use a patient pseudonym without a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The Behaviour Atlas pattern: letters, an optional hyphen, digits. "Yale012", "YALE-012" and "Yale-012" are one
  -- patient; a new one keeps its letters as typed with a hyphen (as 0046 and readSampleLabel in sample-label.ts).
  IF m IS NULL OR length(p_code) > 80 THEN
    RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
  END IF;
  v_code := m[1] || '-' || m[2];
  IF p_day IS NOT NULL AND p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'The study day is out of range' USING ERRCODE = '22023';
  END IF;

  INSERT INTO admin.patient (client_id, code) VALUES (c.id, v_code) ON CONFLICT (client_id, lower(code)) DO NOTHING;
  v_patient_created := FOUND;
  SELECT * INTO p FROM admin.patient WHERE client_id = c.id AND lower(code) = lower(v_code) FOR SHARE;
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'patient % is archived', p.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;

  -- The draw is the dated visit, or the pending one of that reception date. When a concurrent writer moves the existing
  -- draw (its day or reception date) between the conflict and the lock, try again: the draw is then a new visit.
  LOOP
    IF p_day IS NOT NULL THEN
      INSERT INTO admin.visit (client_id, patient_id, day, order_id, received_on)
        VALUES (c.id, p.id, p_day, p_order_id, reception_date)
        ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO v;
    ELSE
      INSERT INTO admin.visit (client_id, patient_id, order_id, received_on)
        VALUES (c.id, p.id, p_order_id, reception_date)
        ON CONFLICT (patient_id, received_on) WHERE day IS NULL DO NOTHING RETURNING * INTO v;
    END IF;
    v_visit_created := FOUND;
    EXIT WHEN v_visit_created;
    IF p_day IS NOT NULL THEN
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = p_day FOR UPDATE;
    ELSE
      SELECT * INTO v FROM admin.visit
       WHERE patient_id = p.id AND day IS NULL AND received_on = reception_date FOR UPDATE;
    END IF;
    EXIT WHEN FOUND;
  END LOOP;

  IF NOT v_visit_created OR p_requested_by IS NOT NULL OR cardinality(p_requested_for) > 0 OR p_partner_recipient IS NOT NULL THEN
    -- A reused visit gets one audited update per reception, even when the merged metadata is the same.
    v := admin.merge_visit_requests(v.id, p_requested_by, p_requested_for, p_partner_recipient);
  END IF;
  RETURN jsonb_build_object('patient_id', p.id, 'visit_id', v.id, 'patient_created', v_patient_created,
                            'visit_created', v_visit_created, 'tube_token', v.tube_token, 'tube_issue', v.tube_issue,
                            'received_on', v.received_on);
END $$;

CREATE FUNCTION admin.set_visit_atlas_request(p_visit_id uuid, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.require_lab_writer('choose whether a visit is requested for the Atlas');
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the visit is requested for the Atlas' USING ERRCODE = '22023'; END IF;
  PERFORM admin.lock_atlas_visit(p_visit_id);
  IF p_on THEN
    PERFORM admin.merge_visit_requests(p_visit_id, NULL, ARRAY['behaviour_atlas'], NULL);
  ELSE
    UPDATE admin.visit SET requested_for = array_remove(requested_for, 'behaviour_atlas') WHERE id = p_visit_id;
  END IF;
END $$;

CREATE FUNCTION admin.set_visit_received_on(p_visit_id uuid, p_received_on date) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.require_lab_writer('correct the reception date');
  PERFORM admin.lock_atlas_visit(p_visit_id);
  UPDATE admin.visit SET received_on = p_received_on WHERE id = p_visit_id;
END $$;

CREATE FUNCTION admin.mark_atlas_sample(p_sample_id uuid, p_on boolean, p_automatic boolean) RETURNS boolean
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE x admin.sample; d admin.sample_destination; v admin.visit; patient_code text;
BEGIN
  SELECT * INTO x FROM admin.sample WHERE id = p_sample_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sample % not found', p_sample_id USING ERRCODE = 'no_data_found'; END IF;
  SELECT * INTO d FROM admin.sample_destination WHERE sample_id = x.id AND destination = 'behaviour_atlas';

  IF NOT p_on THEN
    IF d.id IS NOT NULL AND d.unmarked_at IS NULL THEN
      UPDATE admin.sample_destination SET unmarked_at = now(), unmarked_by = auth.uid() WHERE id = d.id;
    END IF;
    RETURN false;
  END IF;

  -- As in 0049, a staff unmark stops the automatic path. A live mark does not: its sample may have moved to another
  -- visit (assign_order_visits, 0050), which then gets the request unless that visit's request was cleared.
  IF p_automatic AND d.unmarked_at IS NOT NULL THEN RETURN false; END IF;
  IF x.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'sample % is archived', x.sample_code USING ERRCODE = '55000';
  END IF;
  IF x.visit_id IS NULL THEN
    RAISE EXCEPTION 'sample % is not linked to a visit (patient and day); it has no Atlas code', x.sample_code USING ERRCODE = '55000';
  END IF;
  v := admin.lock_atlas_visit(x.visit_id);
  IF p_automatic AND (
    v.archived_at IS NOT NULL OR v.day IS NULL OR v.day < 0
    OR EXISTS (SELECT FROM admin.patient WHERE id = v.patient_id AND archived_at IS NOT NULL)
    OR (v.requested_for_cleared_at IS NOT NULL AND NOT ('behaviour_atlas' = ANY(v.requested_for)))
  ) THEN
    RETURN false;
  END IF;
  IF v.day IS NULL THEN
    RAISE EXCEPTION 'The visit day is pending for sample %; set the day before marking it for the Atlas', x.sample_code
      USING ERRCODE = '55000';
  END IF;
  IF v.day < 0 THEN
    SELECT code INTO patient_code FROM admin.patient WHERE id = v.patient_id;
    RAISE EXCEPTION 'the Atlas code % of sample % must have a day of 0 or more', patient_code || '-D' || v.day, x.sample_code
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN
    PERFORM admin.merge_visit_requests(v.id, NULL, ARRAY['behaviour_atlas'], NULL);
  END IF;

  IF d.id IS NULL THEN
    INSERT INTO admin.sample_destination (client_id, sample_id, destination, marked_by)
      VALUES (x.client_id, x.id, 'behaviour_atlas', auth.uid());
  ELSIF d.unmarked_at IS NOT NULL THEN
    UPDATE admin.sample_destination SET unmarked_at = NULL, unmarked_by = NULL, marked_at = now(), marked_by = auth.uid() WHERE id = d.id;
  ELSE
    RETURN false; -- already marked: only its visit's request may have been added
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION admin.set_sample_destination(p_sample_id uuid, p_destination text, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');
  IF p_destination IS DISTINCT FROM 'behaviour_atlas' THEN
    RAISE EXCEPTION 'unknown sample destination %', p_destination USING ERRCODE = '22023';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the sample goes there' USING ERRCODE = '22023'; END IF;
  PERFORM admin.mark_atlas_sample(p_sample_id, p_on, false);
END $$;

-- A sample's live mark follows its reassignment, regardless of matrix or how the mark was added.
-- Use the whole statement's moved samples to lock the destination patients in the batch order.
DO $do$
BEGIN
  CREATE FUNCTION admin.request_atlas_for_reassigned_samples() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  DECLARE visits uuid[]; v_id uuid;
  BEGIN
    visits := ARRAY(
      SELECT DISTINCT n.visit_id FROM new_samples n
        JOIN old_samples o ON o.id = n.id
        JOIN admin.visit v ON v.id = n.visit_id AND v.client_id = n.client_id
        JOIN admin.sample_destination d ON d.sample_id = n.id
          AND d.destination = 'behaviour_atlas' AND d.unmarked_at IS NULL
       WHERE n.visit_id IS DISTINCT FROM o.visit_id
       ORDER BY n.visit_id
    );
    PERFORM admin.lock_atlas_visits(visits);
    FOREACH v_id IN ARRAY visits LOOP
      -- The locks keep the point 1 eligibility checks valid through the request.
      IF EXISTS (
        SELECT FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
         WHERE v.id = v_id AND v.requested_for_cleared_at IS NULL
           AND v.received_on IS NOT NULL AND admin.is_atlas_bridge_code(p.code)
           AND NOT ('behaviour_atlas' = ANY(v.requested_for))
           AND EXISTS (SELECT FROM new_samples n WHERE n.visit_id = v.id AND n.client_id = v.client_id)
      ) THEN
        PERFORM admin.merge_visit_requests(v_id, NULL, ARRAY['behaviour_atlas'], NULL);
      END IF;
    END LOOP;
    RETURN NULL;
  END $$;
  REVOKE EXECUTE ON FUNCTION admin.request_atlas_for_reassigned_samples() FROM PUBLIC, anon, authenticated, service_role;
END $do$;

CREATE TRIGGER request_atlas_for_reassigned_samples AFTER UPDATE ON admin.sample
  REFERENCING OLD TABLE AS old_samples NEW TABLE AS new_samples
  FOR EACH STATEMENT EXECUTE FUNCTION admin.request_atlas_for_reassigned_samples();

-- Keep one RPC for the 0049 callers and return why any eligible sample could not be marked.
DROP FUNCTION admin.auto_mark_atlas_samples(uuid[]);
CREATE FUNCTION admin.auto_mark_atlas_samples(p_sample_ids uuid[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE selected_samples uuid[]; selected_visits uuid[]; selected_sample uuid;
        n_marked integer := 0; skipped jsonb := '[]';
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');

  SELECT ARRAY(
    SELECT x.id FROM admin.sample x
    JOIN admin.visit v ON v.id = x.visit_id AND v.archived_at IS NULL
    JOIN admin.patient p ON p.id = v.patient_id AND p.archived_at IS NULL
    WHERE x.id = ANY(p_sample_ids) AND x.archived_at IS NULL AND v.day >= 0
    ORDER BY x.id FOR UPDATE OF x
  ) INTO selected_samples;

  selected_visits := ARRAY(SELECT DISTINCT visit_id FROM admin.sample WHERE id = ANY(selected_samples));
  PERFORM admin.lock_atlas_visits(selected_visits);

  FOREACH selected_sample IN ARRAY selected_samples LOOP
    BEGIN
      IF admin.mark_atlas_sample(selected_sample, true, true) THEN n_marked := n_marked + 1; END IF;
    EXCEPTION WHEN invalid_parameter_value OR object_not_in_prerequisite_state THEN
      skipped := skipped || jsonb_build_array(jsonb_build_object('sample_id', selected_sample, 'reason', SQLERRM));
    END;
  END LOOP;
  RETURN jsonb_build_object('marked', n_marked, 'skipped', skipped);
END $$;

DO $do$
BEGIN
  CREATE FUNCTION admin.bump_atlas_registry_revision() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  BEGIN
    -- At commit, readers see the revision and its inputs together under MVCC.
    UPDATE admin.atlas_registry_revision
       SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
    RETURN NULL;
  END $$;
  REVOKE EXECUTE ON FUNCTION admin.bump_atlas_registry_revision() FROM PUBLIC, anon, authenticated, service_role;
END $do$;

CREATE CONSTRAINT TRIGGER bump_atlas_registry_revision AFTER INSERT OR UPDATE OR DELETE ON admin.visit
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION admin.bump_atlas_registry_revision();
CREATE CONSTRAINT TRIGGER bump_atlas_registry_revision AFTER UPDATE ON admin.patient
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.code IS DISTINCT FROM NEW.code OR OLD.client_id IS DISTINCT FROM NEW.client_id
                     OR OLD.archived_at IS DISTINCT FROM NEW.archived_at)
  EXECUTE FUNCTION admin.bump_atlas_registry_revision();
CREATE CONSTRAINT TRIGGER bump_atlas_registry_revision AFTER UPDATE ON admin.client
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.archived_at IS DISTINCT FROM NEW.archived_at)
  EXECUTE FUNCTION admin.bump_atlas_registry_revision();

-- 0047's clinical apply loop. Lock all matched patients first, then process rows in workbook order.
-- A day outside 0 to 999 is a conflict for a visit with an Atlas token.
-- Same signature; CREATE OR REPLACE keeps 0047's grants.
CREATE OR REPLACE FUNCTION admin.apply_clinical_rows(p_client_id uuid, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit; patients uuid[];
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  patients := ARRAY(
    SELECT id FROM admin.patient
     WHERE client_id = p_client_id AND archived_at IS NULL
       AND lower(code) IN (SELECT lower(btrim(value ->> 'patient')) FROM jsonb_array_elements(p_rows))
     ORDER BY id FOR NO KEY UPDATE
  );
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO p FROM admin.patient
     WHERE id = ANY(patients) AND client_id = p_client_id
       AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL;
    IF NOT FOUND THEN n_unknown := n_unknown + 1; CONTINUE; END IF;

    v_disease := nullif(btrim(r ->> 'disease_category'), '');
    v_diagnosis := nullif(btrim(r ->> 'diagnosis'), '');
    v_age := CASE WHEN jsonb_typeof(r -> 'age') = 'number' THEN least((r ->> 'age')::numeric, 90)::int END;
    v_sex := CASE WHEN r ->> 'sex' IN ('female', 'male', 'other') THEN r ->> 'sex' END;
    v_hosp := CASE WHEN jsonb_typeof(r -> 'hospitalized') = 'boolean' THEN (r ->> 'hospitalized')::boolean END;
    v_care := nullif(btrim(r ->> 'care_level'), '');
    v_died := CASE WHEN jsonb_typeof(r -> 'died_in_hospital') = 'boolean' THEN (r ->> 'died_in_hospital')::boolean END;
    v_dtd := CASE WHEN jsonb_typeof(r -> 'days_to_discharge') = 'number' THEN (r ->> 'days_to_discharge')::int END;
    n_conflicts := n_conflicts + admin.clinical_conflict(p.disease_category, v_disease) + admin.clinical_conflict(p.diagnosis, v_diagnosis)
      + admin.clinical_conflict(p.age::text, v_age::text) + admin.clinical_conflict(p.sex, v_sex)
      + admin.clinical_conflict(p.hospitalized::text, v_hosp::text) + admin.clinical_conflict(p.care_level, v_care)
      + admin.clinical_conflict(p.died_in_hospital::text, v_died::text) + admin.clinical_conflict(p.days_to_discharge::text, v_dtd::text);

    UPDATE admin.patient SET disease_category = coalesce(disease_category, v_disease), diagnosis = coalesce(diagnosis, v_diagnosis),
           age = coalesce(age, v_age), sex = coalesce(sex, v_sex), hospitalized = coalesce(hospitalized, v_hosp),
           care_level = coalesce(care_level, v_care), died_in_hospital = coalesce(died_in_hospital, v_died),
           days_to_discharge = coalesce(days_to_discharge, v_dtd)
     WHERE id = p.id
       AND (disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge)
           IS DISTINCT FROM (coalesce(disease_category, v_disease), coalesce(diagnosis, v_diagnosis), coalesce(age, v_age), coalesce(sex, v_sex),
                             coalesce(hospitalized, v_hosp), coalesce(care_level, v_care), coalesce(died_in_hospital, v_died), coalesce(days_to_discharge, v_dtd))
    RETURNING * INTO q;
    IF FOUND THEN n_patients := n_patients + 1; ELSE q := p; END IF;
    IF q.status <> 'complete' AND admin.patient_clinical_complete(q) THEN
      UPDATE admin.patient SET status = 'complete' WHERE id = q.id;
      n_complete := n_complete + 1;
    END IF;

    -- A pending visit of this patient gets the day of the draw the app matched (by the order's received date).
    FOR d IN SELECT value FROM jsonb_array_elements(coalesce(r -> 'visit_days', '[]')) LOOP
      v_day := CASE WHEN jsonb_typeof(d -> 'day') = 'number' THEN (d ->> 'day')::int END;
      SELECT * INTO v FROM admin.visit WHERE id = (CASE WHEN d ->> 'visit_id' ~ '^[0-9a-f-]{36}$' THEN (d ->> 'visit_id')::uuid END)
                                          AND patient_id = p.id AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND OR v_day IS NULL OR v.day IS NOT NULL
         OR (v.tube_token IS NOT NULL AND v_day NOT BETWEEN 0 AND 999)
         OR EXISTS (SELECT 1 FROM admin.visit WHERE patient_id = p.id AND day = v_day) THEN
        n_conflicts := n_conflicts + 1;
        CONTINUE;
      END IF;
      UPDATE admin.visit SET day = v_day WHERE id = v.id;
      n_visits := n_visits + 1;
    END LOOP;

    -- Each draw's time of day goes on the patient's visit of that day.
    FOR d IN SELECT value FROM jsonb_array_elements(coalesce(r -> 'draws', '[]')) LOOP
      v_day := CASE WHEN jsonb_typeof(d -> 'day') = 'number' THEN (d ->> 'day')::int END;
      v_time := CASE WHEN d ->> 'collection_time' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN d ->> 'collection_time' END;
      IF v_day IS NULL OR v_time IS NULL THEN CONTINUE; END IF;
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = v_day AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      IF v.collection_time IS NULL THEN
        UPDATE admin.visit SET collection_time = v_time WHERE id = v.id;
        n_times := n_times + 1;
      ELSE
        n_conflicts := n_conflicts + admin.clinical_conflict(v.collection_time, v_time);
      END IF;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('patients_updated', n_patients, 'visits_dated', n_visits, 'times_set', n_times,
                            'conflicts', n_conflicts, 'complete', n_complete, 'unknown', n_unknown);
END $$;

-- New roles start with login and elevated attributes disabled. On PostgreSQL 16+ the non-superuser
-- that creates the role receives its administrative membership.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'atlas_reader') THEN
    CREATE ROLE atlas_reader NOLOGIN;
  END IF;
END $$;

-- Create the reader function and restrict its privileges together.
DO $do$
BEGIN
  CREATE FUNCTION admin.atlas_expectations() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
    WITH draws AS (
      SELECT v.tube_token AS token, v.tube_issue AS issue,
             CASE WHEN admin.is_atlas_bridge_code(p.code)
                  THEN p.code || coalesce('-D' || v.day, '') END AS label,
             to_char(v.received_on::timestamp, 'YYYY-MM-DD') AS received_on,
             CASE WHEN 'behaviour_atlas' = ANY(v.requested_for) AND p.archived_at IS NULL AND c.archived_at IS NULL
                  THEN 'expected' ELSE 'withdrawn' END AS state,
             CASE WHEN p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL THEN 'archived'
                  WHEN NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN 'request_removed' END AS reason
        FROM admin.visit v
        JOIN admin.patient p ON p.id = v.patient_id
        JOIN admin.client c ON c.id = p.client_id
       WHERE v.tube_token IS NOT NULL
    )
    SELECT jsonb_build_object('revision', r.revision, 'count', snapshot.count, 'rows', snapshot.rows)
      FROM admin.atlas_registry_revision r
      CROSS JOIN (SELECT count(*) AS count, coalesce(jsonb_agg(to_jsonb(draws) ORDER BY token), '[]'::jsonb) AS rows
                    FROM draws) snapshot $$;
  REVOKE EXECUTE ON FUNCTION admin.atlas_expectations() FROM PUBLIC, anon, authenticated, service_role;
END $do$;

REVOKE EXECUTE ON FUNCTION
  admin.is_atlas_bridge_code(text), admin.new_atlas_tube_token(), admin.atlas_partner_recipient(text),
  admin.atlas_partner_recipient_has_mrn(text),
  admin.guard_atlas_visit(), admin.guard_atlas_patient_code(), admin.lock_atlas_visit(uuid), admin.lock_atlas_visits(uuid[]),
  admin.merge_visit_requests(uuid, uuid, text[], text), admin.mark_atlas_sample(uuid, boolean, boolean),
  admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date),
  admin.auto_mark_atlas_samples(uuid[]), admin.set_visit_atlas_request(uuid, boolean), admin.set_visit_received_on(uuid, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date),
  admin.auto_mark_atlas_samples(uuid[]), admin.set_visit_atlas_request(uuid, boolean),
  admin.set_visit_received_on(uuid, date) TO authenticated;

GRANT atlas_reader TO authenticator;
GRANT USAGE ON SCHEMA admin TO atlas_reader;
GRANT EXECUTE ON FUNCTION admin.atlas_expectations() TO atlas_reader;

NOTIFY pgrst, 'reload schema';
