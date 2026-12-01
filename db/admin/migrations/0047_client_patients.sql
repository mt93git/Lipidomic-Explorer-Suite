-- Patients belong to the client, not to a study (2026-11-30, decided by the maintainer). 0001-0046 are never edited.
-- The real flow: a blood tube (the "mother sample") arrives for a patient of a CLIENT (Yale-012). Receiving it names the
-- client, the patient ID and the day (or Day pending); no study is chosen. From that one tube the lab derives several
-- samples (admin.sample with visit_id) that go to orders of SEVERAL studies (lipidomics, the Behaviour Atlas...): a
-- study groups orders, so a patient appears in every study whose orders hold samples of their tubes. The clinical
-- metadata source (the hospital workbook, read through the lab's browser) is set per client in the app.
--
-- 1. admin.patient.study_id becomes nullable and is no longer set; a patient is unique per client, ignoring case:
--    (client_id, lower(code)) replaces 0043's (study_id, lower(code)). Two rows of one client with one code (the same
--    person registered in two studies) are merged first: the oldest live row is kept, the other's empty clinical
--    fields fill the kept one's, its visits move over (a visit of a day the kept patient already has hands its samples
--    to that visit and is archived), and it is archived with its code suffixed "~merged-<id>" so the index holds.
--    Nothing is deleted; every change is audited (zz_audit, no person as actor).
-- 2. admin.receive_tube(client, code, day, order): "Receive a tube" with no study. Same visit rules as 0045: the same
--    dated day reuses its visit, Day pending (day null) makes a new one each time. The order is optional and must be
--    the client's. 0045/0046's study version is dropped.
-- 3. admin.assign_order_visits (the registry save, order in a study): finds or creates the patient at client level.
-- 4. admin.client_clinical_source: per client, where its clinical metadata comes from. kind 'hospital_workbook' (the
--    clinicians' workbook, read through the lab's signed-in browser): site, https://<tenant>.sharepoint.com/
--    (personal|sites|teams)/<name>, and the file's GUID. enabled on/off. Written by lab Owners and Admins only, through
--    admin.set_client_clinical_source; read by lab staff (it names a OneDrive).
-- 5. The workbook hash and the sync's state are per client: admin.clinical_workbook rows with study_id NULL (unique per
--    client and hash; 0045/0046's per-study rows are copied there once and kept as history), and
--    admin.client_clinical_sync (checked_at, refused_since; copied from 0046's per-study admin.clinical_workbook_sync,
--    which is no longer written).
-- 6. admin.apply_clinical(client, rows, sha256) and the hourly sync's functions (note_clinical_sync,
--    sync_clinical_workbook, note_clinical_sync_refused, clinical_sync_snapshot) take a client and apply to all the
--    client's patients; admin.clinical_sync_sources() lists the enabled sources for the run. The study versions and
--    0045's note_clinical_workbook are dropped. Same allowlist, same "fill only empty values" rule, same privacy:
--    no date, no file, no cell value is ever stored or logged.
-- Reads: as 0043 for patients and visits (can_read_client); the source and sync state: lab staff of the client.
-- Writes only through the SECURITY DEFINER functions; every insert and update is audited; nothing is deleted.

-- ---------------------------------------------------------------- 1. one patient per client

ALTER TABLE admin.patient ALTER COLUMN study_id DROP NOT NULL;

DO $$
DECLARE g record; keep admin.patient; dup admin.patient; dv admin.visit; kv admin.visit;
BEGIN
  FOR g IN SELECT client_id, lower(code) AS k FROM admin.patient GROUP BY 1, 2 HAVING count(*) > 1 LOOP
    SELECT * INTO keep FROM admin.patient WHERE client_id = g.client_id AND lower(code) = g.k
     ORDER BY archived_at IS NOT NULL, created_at, id LIMIT 1;
    FOR dup IN SELECT * FROM admin.patient WHERE client_id = g.client_id AND lower(code) = g.k AND id <> keep.id ORDER BY created_at, id LOOP
      UPDATE admin.patient SET
             disease_category = coalesce(disease_category, dup.disease_category), diagnosis = coalesce(diagnosis, dup.diagnosis),
             age = coalesce(age, dup.age), sex = coalesce(sex, dup.sex), hospitalized = coalesce(hospitalized, dup.hospitalized),
             care_level = coalesce(care_level, dup.care_level), died_in_hospital = coalesce(died_in_hospital, dup.died_in_hospital),
             days_to_discharge = coalesce(days_to_discharge, dup.days_to_discharge)
       WHERE id = keep.id
      RETURNING * INTO keep;
      FOR dv IN SELECT * FROM admin.visit WHERE patient_id = dup.id ORDER BY created_at, id LOOP
        kv := NULL;
        IF dv.day IS NOT NULL THEN
          SELECT * INTO kv FROM admin.visit WHERE patient_id = keep.id AND day = dv.day;
        END IF;
        IF kv.id IS NULL THEN
          UPDATE admin.visit SET patient_id = keep.id WHERE id = dv.id;
        ELSE
          UPDATE admin.sample SET visit_id = kv.id WHERE visit_id = dv.id;
          UPDATE admin.visit SET label = coalesce(label, dv.label), collection_time = coalesce(collection_time, dv.collection_time),
                 order_id = coalesce(order_id, dv.order_id)
           WHERE id = kv.id;
          UPDATE admin.visit SET archived_at = coalesce(archived_at, now()), archived_reason = 'Merged into visit ' || kv.id || ' (0047: one patient per client)'
           WHERE id = dv.id;
        END IF;
      END LOOP;
      UPDATE admin.patient SET code = left(dup.code, 60) || '~merged-' || left(dup.id::text, 8),
             archived_at = coalesce(archived_at, now()), archived_reason = 'Merged into patient ' || keep.code || ' (0047: one patient per client)'
       WHERE id = dup.id;
      IF dup.status = 'complete' OR admin.patient_clinical_complete(keep) THEN
        UPDATE admin.patient SET status = 'complete' WHERE id = keep.id AND status <> 'complete';
      END IF;
    END LOOP;
  END LOOP;
END $$;

DROP INDEX admin.patient_study_code;
-- "Yale-003" and "yale-003" are one patient of the client.
CREATE UNIQUE INDEX patient_client_code ON admin.patient (client_id, lower(code));

-- ---------------------------------------------------------------- 2. receive a tube, for a client

DROP FUNCTION admin.receive_tube(uuid, uuid, text, int);

-- Returns {patient_id, visit_id, patient_created, visit_created}. A second tube of a dated draw reuses its visit.
CREATE FUNCTION admin.receive_tube(p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; o admin."order"; m text[] := regexp_match(btrim(p_code), '^([A-Za-z]+)-?([0-9]+)$'); v_code text;
        p admin.patient; v_patient_created boolean; v_visit uuid; v_visit_created boolean := false;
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
  SELECT * INTO p FROM admin.patient WHERE client_id = c.id AND lower(code) = lower(v_code);
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'patient % is archived', p.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;

  IF p_day IS NOT NULL THEN
    INSERT INTO admin.visit (client_id, patient_id, day, order_id) VALUES (c.id, p.id, p_day, p_order_id)
    ON CONFLICT (patient_id, day) DO NOTHING RETURNING id INTO v_visit;
    v_visit_created := v_visit IS NOT NULL;
    IF v_visit IS NULL THEN SELECT id INTO v_visit FROM admin.visit WHERE patient_id = p.id AND day = p_day; END IF;
  ELSE
    INSERT INTO admin.visit (client_id, patient_id, day, order_id) VALUES (c.id, p.id, NULL, p_order_id) RETURNING id INTO v_visit;
    v_visit_created := true;
  END IF;
  RETURN jsonb_build_object('patient_id', p.id, 'visit_id', v_visit, 'patient_created', v_patient_created, 'visit_created', v_visit_created);
END $$;

-- ---------------------------------------------------------------- 3. the registry save, at client level

-- As 0043, with the patient found or created among the client's (no study on the patient). Still only for an order in
-- a study: an order outside any study links nothing.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE o admin."order"; n_patients int; n_visits int; result jsonb;
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one assignment per client at a time

  INSERT INTO admin.patient (client_id, code)
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) o.client_id, btrim(x.patient_term)
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  ON CONFLICT (client_id, lower(code)) DO NOTHING;
  GET DIAGNOSTICS n_patients = ROW_COUNT;

  INSERT INTO admin.visit (client_id, patient_id, day, label)
    SELECT DISTINCT ON (p.id, admin.visit_day(x.time_point_term)) o.client_id, p.id, admin.visit_day(x.time_point_term), admin.visit_label(x.time_point_term)
      FROM admin.sample x
      JOIN admin.patient p ON p.client_id = o.client_id AND lower(p.code) = lower(btrim(x.patient_term))
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY p.id, admin.visit_day(x.time_point_term), x.sample_number
  ON CONFLICT (patient_id, day) DO NOTHING;
  GET DIAGNOSTICS n_visits = ROW_COUNT;

  UPDATE admin.sample x SET visit_id = v.id
    FROM admin.patient p, admin.visit v
   WHERE x.order_id = o.id AND x.archived_at IS NULL
     AND p.client_id = o.client_id AND lower(p.code) = lower(btrim(x.patient_term))
     AND v.patient_id = p.id AND v.day = admin.visit_day(x.time_point_term)
     AND x.visit_id IS DISTINCT FROM v.id;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', x.time_point_term) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND admin.visit_day(x.time_point_term) IS NOT NULL), '[]'))
    INTO result
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 4. the client's clinical metadata source

-- A SharePoint site address: https, a *.sharepoint.com host, /personal|sites|teams/<name>, nothing after it. Same rule
-- as clinicalSourceSite in frontends/admin/src/lib/clinical-source.ts and workbookCdpConfig in lib/workbook-cdp.ts.
CREATE FUNCTION admin.sharepoint_site_ok(p_site text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p_site ~ '^https://([A-Za-z0-9-]+\.)+sharepoint\.com/(personal|sites|teams)/[A-Za-z0-9_.-]+$' AND length(p_site) <= 300 $$;

CREATE TABLE admin.client_clinical_source (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  client_id  uuid NOT NULL UNIQUE REFERENCES admin.client,
  kind       text NOT NULL DEFAULT 'hospital_workbook' CHECK (kind IN ('hospital_workbook')),
  site       text NOT NULL CHECK (admin.sharepoint_site_ok(site)),
  file_id    text NOT NULL CHECK (file_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  enabled    boolean NOT NULL DEFAULT true,
  set_by     uuid REFERENCES auth.users,
  set_at     timestamptz NOT NULL DEFAULT now()
);

-- The sync's state per client (timestamps only: no hash, no file, no value).
CREATE TABLE admin.client_clinical_sync (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  client_id     uuid NOT NULL UNIQUE REFERENCES admin.client,
  checked_at    timestamptz,
  refused_since timestamptz
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_clinical_source', 'client_clinical_sync'] LOOP
    EXECUTE format('CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.%I FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.record_audit()', t);
    EXECUTE format('ALTER TABLE admin.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON admin.%I FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()) AND admin.can_read_client(client_id))', t || '_read', t);
    EXECUTE format('REVOKE ALL ON admin.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON admin.%I TO authenticated', t);
  END LOOP;
END $$;

-- Set (or change, or turn off) a client's hospital workbook. Lab Owner or Admin only. The site loses a trailing slash;
-- the file id is a GUID, stored in lower case. Setting what is already set changes nothing (no audit row).
CREATE FUNCTION admin.set_client_clinical_source(p_client_id uuid, p_site text, p_file_id text, p_enabled boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; v_site text := regexp_replace(btrim(coalesce(p_site, '')), '/+$', ''); v_file text := lower(btrim(coalesce(p_file_id, '')));
BEGIN
  IF NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Lab Owner or Admin access is required to set a client''s clinical metadata source' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Say whether the automatic sync is on or off' USING ERRCODE = '22023'; END IF;
  IF c.archived_at IS NOT NULL AND p_enabled THEN
    RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT admin.sharepoint_site_ok(v_site) THEN
    RAISE EXCEPTION 'The site must be the workbook''s SharePoint address, https://<tenant>.sharepoint.com/personal/<name> (or /sites/<name>)' USING ERRCODE = '22023';
  END IF;
  IF v_file !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'The file ID must be the workbook''s GUID, like 0a1b2c3d-0000-4000-8000-000000000001' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.client_clinical_source AS s (client_id, site, file_id, enabled, set_by) VALUES (c.id, v_site, v_file, p_enabled, auth.uid())
  ON CONFLICT (client_id) DO UPDATE SET site = EXCLUDED.site, file_id = EXCLUDED.file_id, enabled = EXCLUDED.enabled, set_by = auth.uid(), set_at = now()
   WHERE (s.site, s.file_id, s.enabled) IS DISTINCT FROM (EXCLUDED.site, EXCLUDED.file_id, EXCLUDED.enabled);
END $$;

-- ---------------------------------------------------------------- 5. hash and sync state per client (migrated)

ALTER TABLE admin.clinical_workbook ALTER COLUMN study_id DROP NOT NULL;
CREATE UNIQUE INDEX clinical_workbook_client_sha ON admin.clinical_workbook (client_id, sha256) WHERE study_id IS NULL;

-- One client row per hash the client's studies saw: the latest notice and application, and who applied it last.
INSERT INTO admin.clinical_workbook (client_id, sha256, noticed_at, applied_at, applied_by)
SELECT DISTINCT ON (w.client_id, w.sha256) w.client_id, w.sha256, max(w.noticed_at) OVER k, max(w.applied_at) OVER k, w.applied_by
  FROM admin.clinical_workbook w
 WHERE w.study_id IS NOT NULL AND w.archived_at IS NULL
WINDOW k AS (PARTITION BY w.client_id, w.sha256)
 ORDER BY w.client_id, w.sha256, w.applied_at DESC NULLS LAST, w.created_at DESC;

-- Per client, the state of its most recently touched study.
INSERT INTO admin.client_clinical_sync (client_id, checked_at, refused_since)
SELECT DISTINCT ON (s.client_id) s.client_id, w.checked_at, w.refused_since
  FROM admin.clinical_workbook_sync w JOIN admin.study s ON s.id = w.study_id
 ORDER BY s.client_id, greatest(w.checked_at, w.refused_since) DESC NULLS LAST;

-- ---------------------------------------------------------------- 6. apply, per client

DROP FUNCTION admin.apply_clinical(uuid, jsonb, text);
DROP FUNCTION admin.apply_clinical_rows(admin.study, jsonb);
DROP FUNCTION admin.note_clinical_workbook(uuid, text);
DROP FUNCTION admin.note_clinical_sync(uuid, text);
DROP FUNCTION admin.sync_clinical_workbook(uuid, jsonb, text);
DROP FUNCTION admin.note_clinical_sync_refused(uuid);
DROP FUNCTION admin.clinical_sync_snapshot(text);
DROP FUNCTION admin.sync_study(uuid);

-- 0046's apply loop over the client's patients (the caller has checked the client and holds its lock). Returns
-- {patients_updated, visits_dated, times_set, conflicts, complete, unknown}; unknown: rows naming no live patient of
-- the client (nothing is created from the workbook).
CREATE FUNCTION admin.apply_clinical_rows(p_client_id uuid, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit;
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO p FROM admin.patient WHERE client_id = p_client_id AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL FOR UPDATE;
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

-- The client for a clinical write: live, else an error; serializes applies of one client.
CREATE FUNCTION admin.clinical_client(p_client_id uuid) RETURNS admin.client
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.clinical:' || c.id::text));
  RETURN c;
END $$;

-- The client's last applied workbook hash (NULL when none).
CREATE FUNCTION admin.last_clinical_sha(p_client_id uuid) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin
  AS $$ SELECT sha256 FROM admin.clinical_workbook WHERE client_id = p_client_id AND study_id IS NULL AND applied_at IS NOT NULL
         ORDER BY applied_at DESC LIMIT 1 $$;

-- The manual upload or paste (lab writers): as 0045, for all the client's patients.
CREATE FUNCTION admin.apply_clinical(p_client_id uuid, p_rows jsonb, p_sha256 text DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; result jsonb;
BEGIN
  PERFORM admin.require_lab_writer('apply clinical data');
  c := admin.clinical_client(p_client_id);
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  IF p_sha256 IS NOT NULL AND p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  result := admin.apply_clinical_rows(c.id, p_rows);
  IF p_sha256 IS NOT NULL THEN
    INSERT INTO admin.clinical_workbook AS w (client_id, sha256, applied_at, applied_by) VALUES (c.id, p_sha256, now(), auth.uid())
    ON CONFLICT (client_id, sha256) WHERE study_id IS NULL DO UPDATE SET applied_at = now(), applied_by = auth.uid();
  END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- the hourly sync, per enabled source (service role)

-- The client of an enabled source, for the sync: else an error (the run reports it; nothing is written).
CREATE FUNCTION admin.sync_client(p_client_id uuid) RETURNS admin.client
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  c := admin.clinical_client(p_client_id);
  IF NOT EXISTS (SELECT 1 FROM admin.client_clinical_source WHERE client_id = c.id AND enabled) THEN
    RAISE EXCEPTION 'client % has no clinical metadata source turned on', c.name USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN c;
END $$;

-- The run's list: [{client_id, client_name, site, file_id}] for every enabled source of a live client.
CREATE FUNCTION admin.clinical_sync_sources() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('client_id', c.id, 'client_name', c.name, 'site', s.site, 'file_id', s.file_id) ORDER BY c.name, c.id), '[]')
    FROM admin.client_clinical_source s JOIN admin.client c ON c.id = s.client_id
   WHERE s.enabled AND s.kind = 'hospital_workbook' AND c.archived_at IS NULL $$;

-- A good read: stamps checked_at, ends a refused session; true when the hash is not the last applied one.
CREATE FUNCTION admin.note_clinical_sync(p_client_id uuid, p_sha256 text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  INSERT INTO admin.client_clinical_sync AS x (client_id, checked_at) VALUES (c.id, now())
  ON CONFLICT (client_id) DO UPDATE SET checked_at = now(), refused_since = NULL;
  RETURN admin.last_clinical_sha(c.id) IS DISTINCT FROM p_sha256;
END $$;

-- Apply as "workbook-sync": {unchanged: true} for the last applied hash, else the counts and the pseudonyms made
-- complete; one audit row (entity workbook_sync, the hash and counts, never a value).
CREATE FUNCTION admin.sync_clinical_workbook(p_client_id uuid, p_rows jsonb, p_sha256 text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; result jsonb; open_ids uuid[]; completed jsonb;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  IF admin.last_clinical_sha(c.id) = p_sha256 THEN RETURN jsonb_build_object('unchanged', true); END IF;
  SELECT coalesce(array_agg(id), '{}') INTO open_ids FROM admin.patient WHERE client_id = c.id AND status <> 'complete' AND archived_at IS NULL;
  result := admin.apply_clinical_rows(c.id, p_rows);
  SELECT coalesce(jsonb_agg(code ORDER BY code), '[]') INTO completed FROM admin.patient WHERE id = ANY (open_ids) AND status = 'complete';
  INSERT INTO admin.clinical_workbook AS w (client_id, sha256, applied_at, applied_by) VALUES (c.id, p_sha256, now(), NULL)
  ON CONFLICT (client_id, sha256) WHERE study_id IS NULL DO UPDATE SET applied_at = now(), applied_by = NULL;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (NULL, c.id, 'workbook_sync', c.id, 'INSERT', NULL, jsonb_build_object('by', 'workbook-sync', 'sha256', p_sha256) || result);
  RETURN jsonb_build_object('unchanged', false, 'completed', completed) || result;
END $$;

-- A refused session: true the first time since the last good read (one email, not one per hour).
CREATE FUNCTION admin.note_clinical_sync_refused(p_client_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; announced boolean;
BEGIN
  c := admin.sync_client(p_client_id);
  SELECT refused_since IS NOT NULL INTO announced FROM admin.client_clinical_sync WHERE client_id = c.id;
  IF coalesce(announced, false) THEN RETURN false; END IF;
  INSERT INTO admin.client_clinical_sync AS x (client_id, refused_since) VALUES (c.id, now())
  ON CONFLICT (client_id) DO UPDATE SET refused_since = now();
  RETURN true;
END $$;

-- What the sync's preview needs, read as the definer: the client, its live patients with their allowlisted fields, their
-- live visits and, for a pending visit's order, its newest shipment's received_at (a calendar day in memory only).
-- NULL when there is no such live client.
CREATE FUNCTION admin.clinical_sync_snapshot(p_client_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  WITH c AS (
    SELECT id, name FROM admin.client WHERE id = p_client_id AND archived_at IS NULL
  ), p AS (
    SELECT pa.id, pa.code, pa.status, pa.disease_category, pa.diagnosis, pa.age, pa.sex, pa.hospitalized, pa.care_level, pa.died_in_hospital, pa.days_to_discharge
      FROM admin.patient pa JOIN c ON pa.client_id = c.id WHERE pa.archived_at IS NULL
  ), v AS (
    SELECT vi.id, vi.patient_id, vi.day, vi.collection_time, vi.order_id,
           CASE WHEN vi.day IS NULL AND vi.order_id IS NOT NULL THEN
             (SELECT max(sh.received_at) FROM admin.shipment sh WHERE sh.order_id = vi.order_id AND sh.archived_at IS NULL) END AS received_at
      FROM admin.visit vi JOIN p ON vi.patient_id = p.id WHERE vi.archived_at IS NULL
  )
  SELECT jsonb_build_object('client', jsonb_build_object('id', c.id, 'name', c.name),
                            'patients', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.code) FROM p), '[]'),
                            'visits', coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM v), '[]'))
    FROM c $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.receive_tube(uuid, text, int, uuid), admin.sharepoint_site_ok(text),
  admin.set_client_clinical_source(uuid, text, text, boolean), admin.apply_clinical_rows(uuid, jsonb), admin.clinical_client(uuid),
  admin.last_clinical_sha(uuid), admin.apply_clinical(uuid, jsonb, text), admin.sync_client(uuid), admin.clinical_sync_sources(),
  admin.note_clinical_sync(uuid, text), admin.sync_clinical_workbook(uuid, jsonb, text), admin.note_clinical_sync_refused(uuid),
  admin.clinical_sync_snapshot(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.receive_tube(uuid, text, int, uuid), admin.set_client_clinical_source(uuid, text, text, boolean),
  admin.apply_clinical(uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin.clinical_sync_sources(), admin.note_clinical_sync(uuid, text), admin.sync_clinical_workbook(uuid, jsonb, text),
  admin.note_clinical_sync_refused(uuid), admin.clinical_sync_snapshot(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
