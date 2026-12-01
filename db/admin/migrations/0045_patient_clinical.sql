-- Tube intake and the clinical workbook (phase 2D, 2026-11-30). 0001-0043 are never edited; 0044 is another task's.
-- Everything here is additive. PRIVACY: the hospital workbook has PHI. Only the allowlist below is ever stored; real
-- calendar dates (ED arrival, collection, discharge) are read by the app in memory to count days and never reach the
-- database. No column here can hold a date (looks_like_date refuses date-shaped text, the numbers are day counts).
--
-- 1. admin.visit.day becomes nullable: "Day pending", a tube received before its study day is known. Several pending
--    visits of one patient may coexist (NULLs are distinct for UNIQUE (patient_id, day)). visit.order_id (nullable):
--    the order of the study the tube arrived with; the app reads its received date, in memory, to match the pending
--    visit to a draw of the workbook. visit.collection_time: time of day of the draw, "HH:MM" text, never a date.
-- 2. admin.patient takes the approved clinical fields: diagnosis, age (whole years; 90 means 90 or older, so an age
--    above 89 is never stored), sex (female, male, other), hospitalized, care_level, died_in_hospital,
--    days_to_discharge (days from ED arrival to discharge). disease_category is 0043's.
-- 3. admin.clinical_workbook: one row per study and workbook SHA-256, applied (applied_at, applied_by) and/or announced
--    to lab staff by the hourly check (noticed_at). Only the hash is kept, never the file.
-- 4. admin.receive_tube(study, order, code, day): "Receive a tube". Creates the patient if new (pending_clinical) and
--    the visit (the mother sample) for that day, or a pending visit when day is null. Lab writers.
-- 5. admin.apply_clinical(study, rows jsonb, sha256): fills the allowlisted fields of the study's patients, gives pending
--    visits their day and draws their collection time. It only fills empty values: a different stored value is a
--    conflict, counted and left as it is. A patient whose required fields are all filled becomes complete. Reads only
--    the allowlisted keys of each row; anything else in the JSON is ignored. Lab writers.
-- 6. admin.note_clinical_workbook(study, sha256): the hourly check. True once per new hash (different from the last
--    applied one and not yet announced since); service role only.
-- 7. Notification kind clinical_workbook_changed (lab only, default Operator and Admin), on the 0036 matrix.
-- Reads, as 0043: lab staff and the client's own members (can_read_client). Writes only through the definer functions;
-- every insert and update is audited (zz_audit); nothing is deleted.

-- ---------------------------------------------------------------- 1-2. columns

ALTER TABLE admin.visit ALTER COLUMN day DROP NOT NULL;
ALTER TABLE admin.visit ADD COLUMN order_id uuid;
ALTER TABLE admin.visit ADD CONSTRAINT visit_order_fk FOREIGN KEY (order_id, client_id) REFERENCES admin."order" (id, client_id);
ALTER TABLE admin.visit ADD COLUMN collection_time text CHECK (collection_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE admin.patient
  ADD COLUMN diagnosis text CHECK (diagnosis = btrim(diagnosis) AND diagnosis <> '' AND length(diagnosis) <= 120 AND NOT admin.looks_like_date(diagnosis)),
  ADD COLUMN age int CHECK (age BETWEEN 0 AND 90),
  ADD COLUMN sex text CHECK (sex IN ('female', 'male', 'other')),
  ADD COLUMN hospitalized boolean,
  ADD COLUMN care_level text CHECK (care_level = btrim(care_level) AND care_level <> '' AND length(care_level) <= 80 AND NOT admin.looks_like_date(care_level)),
  ADD COLUMN died_in_hospital boolean,
  ADD COLUMN days_to_discharge int CHECK (days_to_discharge BETWEEN 0 AND 3650);

-- Complete: every field known; died in hospital and days to discharge only matter for a hospitalized patient.
-- Same rule as clinicalComplete in frontends/admin/src/lib/clinical-sheet.ts.
CREATE FUNCTION admin.patient_clinical_complete(p admin.patient) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin
  AS $$ SELECT p.disease_category IS NOT NULL AND p.diagnosis IS NOT NULL AND p.age IS NOT NULL AND p.sex IS NOT NULL
               AND p.hospitalized IS NOT NULL AND p.care_level IS NOT NULL
               AND (NOT p.hospitalized OR (p.died_in_hospital IS NOT NULL AND p.days_to_discharge IS NOT NULL)) $$;

-- ---------------------------------------------------------------- 3. clinical_workbook

CREATE TABLE admin.clinical_workbook (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_reason text,
  client_id       uuid NOT NULL REFERENCES admin.client,
  study_id        uuid NOT NULL,
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  noticed_at      timestamptz,
  applied_at      timestamptz,
  applied_by      uuid REFERENCES auth.users,
  UNIQUE (study_id, sha256),
  FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id),
  CHECK (noticed_at IS NOT NULL OR applied_at IS NOT NULL),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);

DO $$
BEGIN
  CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.clinical_workbook FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
  CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.clinical_workbook FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
  CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.clinical_workbook FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
  ALTER TABLE admin.clinical_workbook ENABLE ROW LEVEL SECURITY;
  CREATE POLICY clinical_workbook_read ON admin.clinical_workbook FOR SELECT TO authenticated USING (admin.can_read_client(client_id));
  REVOKE ALL ON admin.clinical_workbook FROM PUBLIC, anon, authenticated;
  GRANT SELECT ON admin.clinical_workbook TO authenticated;
END $$;

-- ---------------------------------------------------------------- 4. receive_tube

-- Returns {patient_id, visit_id, patient_created, visit_created}. A second tube of a dated draw reuses its visit.
CREATE FUNCTION admin.receive_tube(p_study_id uuid, p_order_id uuid, p_code text, p_day int) RETURNS jsonb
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
  -- patient, written "Yale-012" (as patientPseudonym in frontends/admin/src/lib/sample-label.ts).
  IF m IS NULL OR length(p_code) > 80 THEN
    RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
  END IF;
  v_code := upper(left(m[1], 1)) || lower(substr(m[1], 2)) || '-' || m[2];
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

-- ---------------------------------------------------------------- 5. apply_clinical

-- One stored value against one new value: 1 when both are known and differ (a conflict, nothing is overwritten).
CREATE FUNCTION admin.clinical_conflict(p_old text, p_new text) RETURNS int
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT (p_old IS NOT NULL AND p_new IS NOT NULL AND lower(p_old) <> lower(p_new))::int $$;

-- p_rows: [{patient, disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital,
--   days_to_discharge, draws: [{day, collection_time}], visit_days: [{visit_id, day}]}], as the app's preview built
-- them. Returns {patients_updated, visits_dated, times_set, conflicts, complete, unknown}: unknown counts rows whose
-- patient is not in the study (nothing is created from the workbook).
CREATE FUNCTION admin.apply_clinical(p_study_id uuid, p_rows jsonb, p_sha256 text DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit;
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  PERFORM admin.require_lab_writer('apply clinical data');
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  IF p_sha256 IS NOT NULL AND p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;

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

  IF p_sha256 IS NOT NULL THEN
    INSERT INTO admin.clinical_workbook AS w (client_id, study_id, sha256, applied_at, applied_by)
    VALUES (s.client_id, s.id, p_sha256, now(), auth.uid())
    ON CONFLICT (study_id, sha256) DO UPDATE SET applied_at = now(), applied_by = auth.uid();
  END IF;
  RETURN jsonb_build_object('patients_updated', n_patients, 'visits_dated', n_visits, 'times_set', n_times,
                            'conflicts', n_conflicts, 'complete', n_complete, 'unknown', n_unknown);
END $$;

-- ---------------------------------------------------------------- 6. the hourly check

CREATE FUNCTION admin.note_clinical_workbook(p_study_id uuid, p_sha256 text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; last_applied admin.clinical_workbook; w admin.clinical_workbook;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE;
  IF NOT FOUND OR s.archived_at IS NOT NULL THEN RETURN false; END IF;
  SELECT * INTO last_applied FROM admin.clinical_workbook WHERE study_id = s.id AND applied_at IS NOT NULL ORDER BY applied_at DESC LIMIT 1;
  IF last_applied.sha256 = p_sha256 THEN RETURN false; END IF;
  SELECT * INTO w FROM admin.clinical_workbook WHERE study_id = s.id AND sha256 = p_sha256;
  IF FOUND AND w.noticed_at IS NOT NULL AND w.noticed_at >= coalesce(last_applied.applied_at, '-infinity') THEN RETURN false; END IF;
  INSERT INTO admin.clinical_workbook AS x (client_id, study_id, sha256, noticed_at) VALUES (s.client_id, s.id, p_sha256, now())
  ON CONFLICT (study_id, sha256) DO UPDATE SET noticed_at = now();
  RETURN true;
END $$;

-- ---------------------------------------------------------------- 7. notification kind

ALTER TABLE admin.notification_pref DROP CONSTRAINT notification_pref_kind_check;
ALTER TABLE admin.notification_pref ADD CONSTRAINT notification_pref_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed'));
ALTER TABLE admin.notification_log DROP CONSTRAINT notification_log_kind_check;
ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested', 'invitation', 'activation',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed'));
ALTER TABLE admin.notification_rule DROP CONSTRAINT notification_rule_kind_check;
ALTER TABLE admin.notification_rule ADD CONSTRAINT notification_rule_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed'));
ALTER TABLE admin.notification_rule DROP CONSTRAINT notification_rule_lab_only;
ALTER TABLE admin.notification_rule ADD CONSTRAINT notification_rule_lab_only
  CHECK (kind NOT IN ('order_requested', 'gate_failed', 'results_missing', 'access_requested', 'clinical_workbook_changed')
         OR NOT (client_admin OR requester OR client_members));
INSERT INTO admin.notification_rule (kind, lab_roles) VALUES ('clinical_workbook_changed', '{admin,operator}');

CREATE OR REPLACE FUNCTION admin.set_my_notification_pref(p_kind text, p_enabled boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to change your email notifications' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                                      'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed') THEN
    RAISE EXCEPTION 'Unknown kind of email notification' USING ERRCODE = '22023';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'Say whether this email notification is on or off' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.notification_pref AS f (user_id, kind, enabled) VALUES (auth.uid(), p_kind, p_enabled)
  ON CONFLICT (user_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled WHERE f.enabled IS DISTINCT FROM EXCLUDED.enabled;
END $$;

-- As 0040, with the new kind among the lab-only ones.
CREATE OR REPLACE FUNCTION admin.set_notification_rule(p_kind text, p_lab_roles text[], p_step_owner boolean, p_client_admin boolean,
                                                       p_requester boolean, p_client_members boolean, p_days int) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE v_roles text[];
BEGIN
  IF NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Lab Owner or Admin access is required to change who gets which email' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR NOT EXISTS (SELECT 1 FROM admin.notification_rule WHERE kind = p_kind) THEN
    RAISE EXCEPTION 'Unknown kind of email notification' USING ERRCODE = '22023';
  END IF;
  IF p_step_owner IS NULL OR p_client_admin IS NULL OR p_requester IS NULL OR p_client_members IS NULL THEN
    RAISE EXCEPTION 'Say for each audience whether it gets this email' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), '{}') INTO v_roles FROM unnest(coalesce(p_lab_roles, '{}')) r;
  IF NOT v_roles <@ ARRAY['owner', 'admin', 'operator']::text[] THEN
    RAISE EXCEPTION 'Lab staff are chosen by role: owner, admin or operator' USING ERRCODE = '22023';
  END IF;
  IF p_step_owner AND p_kind <> 'gate_failed' THEN
    RAISE EXCEPTION 'Only a failed gate goes to the owner of the step' USING ERRCODE = '22023';
  END IF;
  IF p_kind IN ('order_requested', 'gate_failed', 'results_missing', 'access_requested', 'clinical_workbook_changed')
     AND (p_client_admin OR p_requester OR p_client_members) THEN
    RAISE EXCEPTION 'This email is written for the lab; it goes to lab staff only' USING ERRCODE = '22023';
  END IF;
  IF (p_kind = 'results_missing') <> (p_days IS NOT NULL) OR p_days NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'The results check waits 1 to 60 days after acquisition; other events have no delay' USING ERRCODE = '22023';
  END IF;
  UPDATE admin.notification_rule
     SET lab_roles = v_roles, step_owner = p_step_owner, client_admin = p_client_admin, requester = p_requester,
         client_members = p_client_members, days = p_days, updated_at = now(), updated_by = auth.uid()
   WHERE kind = p_kind
     AND (lab_roles, step_owner, client_admin, requester, client_members, days)
         IS DISTINCT FROM (v_roles, p_step_owner, p_client_admin, p_requester, p_client_members, p_days);
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.patient_clinical_complete(admin.patient), admin.clinical_conflict(text, text),
  admin.receive_tube(uuid, uuid, text, int), admin.apply_clinical(uuid, jsonb, text), admin.note_clinical_workbook(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.receive_tube(uuid, uuid, text, int), admin.apply_clinical(uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin.note_clinical_workbook(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
