-- The automatic clinical workbook sync (phase 2E, 2026-11-30). 0001-0045 are never edited. Additive, except that two
-- 0045 functions are redefined with the same signatures (CREATE OR REPLACE, so running this twice is harmless for them).
-- The hourly run on the RTX reads the workbook through the signed-in browser, hashes it, parses it with the approved
-- allowlist (frontends/admin/src/lib/clinical-sheet.ts) and calls these as the service role. Nothing here sees the file.
--
-- 1. admin.receive_tube (0045) keeps the letters of a new patient's ID as typed: "SYN-002" stays "SYN-002" (0045 wrote
--    "Syn-002"). The same ID in another case is still the same patient, with its stored spelling.
-- 2. admin.apply_clinical_rows(study, rows): 0045's apply loop, unchanged, as a helper with no grant. admin.apply_clinical
--    (0045) now calls it: same checks, same result, same hash record. It only fills empty values; a different stored
--    value (lab-entered or from an earlier workbook) is a conflict, counted and left as it is.
-- 3. admin.clinical_workbook_sync: per study, when the sync last read the workbook (checked_at) and since when the
--    browser's session is refused (refused_since). Timestamps only: no hash, no file, no value. Lab staff read it.
-- 4. admin.note_clinical_sync(study, sha256): a good read. True when the hash is not the last applied one (the
--    workbook changed); stamps checked_at and ends a refused session. Service role only.
-- 5. admin.sync_clinical_workbook(study, rows, sha256): {unchanged: true} when the hash is the last applied one, else
--    applies the rows as apply_clinical does, records the hash as applied (applied_by NULL: no person) and writes one
--    audit row (entity workbook_sync, after.by = 'workbook-sync', the study code, hash and counts; never a
--    value). Service role only. The rows' patient and visit updates are audited by their own zz_audit, actor NULL.
-- 6. admin.note_clinical_sync_refused(study): true the first time since the last good read, so lab staff get one email
--    asking to sign in again in the RTX browser, not one per hour. Service role only.
-- 7. admin.clinical_sync_snapshot(study code): what the sync's preview needs, read as the definer (the service role has
--    no SELECT on these tables): the study and its client's name, its live patients with their allowlisted fields, their
--    live visits and, for a pending visit's order, its newest shipment's received_at (turned into a calendar day in
--    memory by the app, never stored). NULL when there is no such live study. Service role only.
-- sync_clinical_workbook also returns the pseudonyms of the patients it made complete (completed), for the email.

-- ---------------------------------------------------------------- 1. receive_tube keeps the typed spelling

CREATE OR REPLACE FUNCTION admin.receive_tube(p_study_id uuid, p_order_id uuid, p_code text, p_day int) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; o admin."order"; m text[] := regexp_match(btrim(p_code), '^([A-Za-z]+)-?([0-9]+)$'); v_code text;
        p admin.patient; v_patient_created boolean := false; v_visit uuid; v_visit_created boolean := false;
BEGIN
  PERFORM admin.require_lab_writer('receive tubes');
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
    IF NOT FOUND OR o.study_id IS DISTINCT FROM s.id THEN
      RAISE EXCEPTION 'order not found in study %', s.code USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  -- The Behaviour Atlas pattern: letters, an optional hyphen, digits. "Yale012", "YALE-012" and "Yale-012" are one
  -- patient; a new one is written with its letters as typed and a hyphen ("YALE012" → "YALE-012"), as
  -- readSampleLabel in frontends/admin/src/lib/sample-label.ts.
  IF m IS NULL OR length(p_code) > 80 THEN
    RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
  END IF;
  v_code := m[1] || '-' || m[2];
  IF p_day IS NOT NULL AND p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'The study day is out of range' USING ERRCODE = '22023';
  END IF;

  INSERT INTO admin.patient (client_id, study_id, code) VALUES (s.client_id, s.id, v_code)
  ON CONFLICT (study_id, lower(code)) DO NOTHING;
  v_patient_created := FOUND;
  SELECT * INTO p FROM admin.patient WHERE study_id = s.id AND lower(code) = lower(v_code);
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'patient % is archived', p.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;

  IF p_day IS NOT NULL THEN
    SELECT id INTO v_visit FROM admin.visit WHERE patient_id = p.id AND day = p_day;
  END IF;
  IF v_visit IS NULL THEN
    INSERT INTO admin.visit (client_id, patient_id, day, order_id) VALUES (s.client_id, p.id, p_day, p_order_id) RETURNING id INTO v_visit;
    v_visit_created := true;
  END IF;
  RETURN jsonb_build_object('patient_id', p.id, 'visit_id', v_visit, 'patient_created', v_patient_created, 'visit_created', v_visit_created);
END $$;

-- ---------------------------------------------------------------- 2. one apply loop for the page and the sync

-- The study is locked by the caller. Returns {patients_updated, visits_dated, times_set, conflicts, complete, unknown}.
CREATE OR REPLACE FUNCTION admin.apply_clinical_rows(s admin.study, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit;
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO p FROM admin.patient WHERE study_id = s.id AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL FOR UPDATE;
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

CREATE OR REPLACE FUNCTION admin.apply_clinical(p_study_id uuid, p_rows jsonb, p_sha256 text DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; result jsonb;
BEGIN
  PERFORM admin.require_lab_writer('apply clinical data');
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  IF p_sha256 IS NOT NULL AND p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  result := admin.apply_clinical_rows(s, p_rows);
  IF p_sha256 IS NOT NULL THEN
    INSERT INTO admin.clinical_workbook AS w (client_id, study_id, sha256, applied_at, applied_by)
    VALUES (s.client_id, s.id, p_sha256, now(), auth.uid())
    ON CONFLICT (study_id, sha256) DO UPDATE SET applied_at = now(), applied_by = auth.uid();
  END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 3. the sync's state (timestamps only)

CREATE TABLE admin.clinical_workbook_sync (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  study_id      uuid NOT NULL UNIQUE REFERENCES admin.study,
  checked_at    timestamptz,
  refused_since timestamptz
);
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.clinical_workbook_sync FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.clinical_workbook_sync FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.clinical_workbook_sync FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.clinical_workbook_sync ENABLE ROW LEVEL SECURITY;
CREATE POLICY clinical_workbook_sync_read ON admin.clinical_workbook_sync FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.clinical_workbook_sync FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.clinical_workbook_sync TO authenticated;

-- The study for the sync: live, else an error (the run reports it; nothing is written).
CREATE OR REPLACE FUNCTION admin.sync_study(p_study_id uuid) RETURNS admin.study
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study;
BEGIN
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  RETURN s;
END $$;

-- ---------------------------------------------------------------- 4. a good read

CREATE OR REPLACE FUNCTION admin.note_clinical_sync(p_study_id uuid, p_sha256 text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; last_sha text;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  s := admin.sync_study(p_study_id);
  INSERT INTO admin.clinical_workbook_sync AS x (study_id, checked_at) VALUES (s.id, now())
  ON CONFLICT (study_id) DO UPDATE SET checked_at = now(), refused_since = NULL;
  SELECT sha256 INTO last_sha FROM admin.clinical_workbook WHERE study_id = s.id AND applied_at IS NOT NULL ORDER BY applied_at DESC LIMIT 1;
  RETURN last_sha IS DISTINCT FROM p_sha256;
END $$;

-- ---------------------------------------------------------------- 5. apply, as workbook-sync

CREATE OR REPLACE FUNCTION admin.sync_clinical_workbook(p_study_id uuid, p_rows jsonb, p_sha256 text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; last_sha text; result jsonb; open_ids text[]; completed jsonb;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  s := admin.sync_study(p_study_id);
  SELECT sha256 INTO last_sha FROM admin.clinical_workbook WHERE study_id = s.id AND applied_at IS NOT NULL ORDER BY applied_at DESC LIMIT 1;
  IF last_sha = p_sha256 THEN RETURN jsonb_build_object('unchanged', true); END IF;
  SELECT coalesce(array_agg(id::text), '{}') INTO open_ids FROM admin.patient WHERE study_id = s.id AND status <> 'complete' AND archived_at IS NULL;
  result := admin.apply_clinical_rows(s, p_rows);
  SELECT coalesce(jsonb_agg(code ORDER BY code), '[]') INTO completed FROM admin.patient
   WHERE study_id = s.id AND status = 'complete' AND id::text = ANY (open_ids);
  INSERT INTO admin.clinical_workbook AS w (client_id, study_id, sha256, applied_at, applied_by)
  VALUES (s.client_id, s.id, p_sha256, now(), NULL)
  ON CONFLICT (study_id, sha256) DO UPDATE SET applied_at = now(), applied_by = NULL;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (NULL, s.client_id, 'workbook_sync', s.id, 'INSERT', NULL,
          jsonb_build_object('by', 'workbook-sync', 'study', s.code, 'sha256', p_sha256) || result);
  RETURN jsonb_build_object('unchanged', false, 'completed', completed) || result;
END $$;

-- ---------------------------------------------------------------- 6. a refused session, announced once

CREATE OR REPLACE FUNCTION admin.note_clinical_sync_refused(p_study_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; announced boolean;
BEGIN
  s := admin.sync_study(p_study_id);
  SELECT refused_since IS NOT NULL INTO announced FROM admin.clinical_workbook_sync WHERE study_id = s.id;
  IF coalesce(announced, false) THEN RETURN false; END IF;
  INSERT INTO admin.clinical_workbook_sync AS x (study_id, refused_since) VALUES (s.id, now())
  ON CONFLICT (study_id) DO UPDATE SET refused_since = now();
  RETURN true;
END $$;

-- ---------------------------------------------------------------- 7. what the preview needs

CREATE OR REPLACE FUNCTION admin.clinical_sync_snapshot(p_study_code text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  WITH s AS (
    SELECT st.id, st.client_id, st.code, st.title, c.name AS client_name FROM admin.study st JOIN admin.client c ON c.id = st.client_id
     WHERE st.code = p_study_code AND st.archived_at IS NULL
  ), p AS (
    SELECT pa.id, pa.code, pa.status, pa.disease_category, pa.diagnosis, pa.age, pa.sex, pa.hospitalized, pa.care_level, pa.died_in_hospital, pa.days_to_discharge
      FROM admin.patient pa JOIN s ON pa.study_id = s.id WHERE pa.archived_at IS NULL
  ), v AS (
    SELECT vi.id, vi.patient_id, vi.day, vi.collection_time, vi.order_id,
           CASE WHEN vi.day IS NULL AND vi.order_id IS NOT NULL THEN
             (SELECT max(sh.received_at) FROM admin.shipment sh WHERE sh.order_id = vi.order_id AND sh.archived_at IS NULL) END AS received_at
      FROM admin.visit vi JOIN p ON vi.patient_id = p.id WHERE vi.archived_at IS NULL
  )
  SELECT jsonb_build_object('study', jsonb_build_object('id', s.id, 'client_id', s.client_id, 'code', s.code, 'title', s.title),
                            'client_name', s.client_name,
                            'patients', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.code) FROM p), '[]'),
                            'visits', coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM v), '[]'))
    FROM s $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.apply_clinical_rows(admin.study, jsonb), admin.sync_study(uuid), admin.note_clinical_sync(uuid, text),
  admin.sync_clinical_workbook(uuid, jsonb, text), admin.note_clinical_sync_refused(uuid), admin.clinical_sync_snapshot(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.note_clinical_sync(uuid, text), admin.sync_clinical_workbook(uuid, jsonb, text), admin.note_clinical_sync_refused(uuid),
  admin.clinical_sync_snapshot(text) TO service_role;

NOTIFY pgrst, 'reload schema';
