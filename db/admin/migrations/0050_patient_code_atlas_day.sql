-- Keep medical record numbers out of patient codes and require a known day for manual Atlas marking.

-- Seven consecutive digits, allowing punctuation or whitespace between adjacent digits.
CREATE OR REPLACE FUNCTION admin.looks_like_mrn(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT coalesce(p_text ~ '[0-9]([[:punct:][:space:]]*[0-9]){6}', false) $$;

REVOKE EXECUTE ON FUNCTION admin.looks_like_mrn(text) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE n_legacy bigint;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_constraint
     WHERE conrelid = 'admin.patient'::regclass AND conname = 'patient_code_not_mrn'
  ) THEN
    ALTER TABLE admin.patient ADD CONSTRAINT patient_code_not_mrn
      CHECK (NOT admin.looks_like_mrn(code)) NOT VALID;
  END IF;

  SELECT count(*) INTO n_legacy FROM admin.patient WHERE admin.looks_like_mrn(code);
  IF n_legacy = 0 THEN
    ALTER TABLE admin.patient VALIDATE CONSTRAINT patient_code_not_mrn;
  ELSE
    RAISE NOTICE 'patient_code_not_mrn left unvalidated: % existing patient rows fail the check', n_legacy;
  END IF;
END $$;

-- Replace 0047 bodies, preserving signatures and grants.
-- Returns {patient_id, visit_id, patient_created, visit_created}. A second tube of a dated draw reuses its visit.
CREATE OR REPLACE FUNCTION admin.receive_tube(p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL) RETURNS jsonb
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

CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE o admin."order"; n_patients int; n_visits int; n_refused bigint; result jsonb;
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
       AND NOT admin.looks_like_mrn(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  ON CONFLICT (client_id, lower(code)) DO NOTHING;
  GET DIAGNOSTICS n_patients = ROW_COUNT;

  INSERT INTO admin.visit (client_id, patient_id, day, label)
    SELECT DISTINCT ON (p.id, admin.visit_day(x.time_point_term)) o.client_id, p.id, admin.visit_day(x.time_point_term), admin.visit_label(x.time_point_term)
      FROM admin.sample x
      JOIN admin.patient p ON p.client_id = o.client_id AND lower(p.code) = lower(btrim(x.patient_term))
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND admin.visit_day(x.time_point_term) IS NOT NULL
       AND NOT admin.looks_like_mrn(x.patient_term)
     ORDER BY p.id, admin.visit_day(x.time_point_term), x.sample_number
  ON CONFLICT (patient_id, day) DO NOTHING;
  GET DIAGNOSTICS n_visits = ROW_COUNT;

  UPDATE admin.sample x SET visit_id = v.id
    FROM admin.patient p, admin.visit v
   WHERE x.order_id = o.id AND x.archived_at IS NULL
     AND p.client_id = o.client_id AND lower(p.code) = lower(btrim(x.patient_term))
     AND NOT admin.looks_like_mrn(x.patient_term)
     AND v.patient_id = p.id AND v.day = admin.visit_day(x.time_point_term)
     AND x.visit_id IS DISTINCT FROM v.id;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', x.time_point_term) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT admin.looks_like_mrn(x.patient_term)
                              AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND (admin.looks_like_mrn(x.patient_term)
                              OR admin.visit_day(x.time_point_term) IS NOT NULL)), '[]')),
    count(*) FILTER (WHERE x.visit_id IS NULL AND admin.looks_like_mrn(x.patient_term))
    INTO result, n_refused
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
  IF n_refused > 0 THEN
    RAISE NOTICE 'Skipped % samples with patient codes that resemble medical record numbers', n_refused;
  END IF;
  RETURN result;
END $$;

-- Replace the 0044 body, preserving its signature and grants.
CREATE OR REPLACE FUNCTION admin.set_sample_destination(p_sample_id uuid, p_destination text, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE x admin.sample; d admin.sample_destination; v_code text;
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');
  IF p_destination IS DISTINCT FROM 'behaviour_atlas' THEN
    RAISE EXCEPTION 'unknown sample destination %', p_destination USING ERRCODE = '22023';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the sample goes there' USING ERRCODE = '22023'; END IF;
  SELECT * INTO x FROM admin.sample WHERE id = p_sample_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sample % not found', p_sample_id USING ERRCODE = 'no_data_found'; END IF;
  SELECT * INTO d FROM admin.sample_destination WHERE sample_id = x.id AND destination = p_destination;

  IF NOT p_on THEN
    IF d.id IS NOT NULL AND d.unmarked_at IS NULL THEN
      UPDATE admin.sample_destination SET unmarked_at = now(), unmarked_by = auth.uid() WHERE id = d.id;
    END IF;
    RETURN;
  END IF;

  IF x.archived_at IS NOT NULL THEN RAISE EXCEPTION 'sample % is archived', x.sample_code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF x.visit_id IS NULL THEN
    RAISE EXCEPTION 'sample % is not linked to a visit (patient and day); it has no Atlas code', x.sample_code USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT p.code || '-D' || v.day INTO v_code FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE v.id = x.visit_id;
  IF v_code IS NULL THEN
    RAISE EXCEPTION 'The visit day is pending for sample %; set the day before marking it for the Atlas', x.sample_code
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_code !~ '^([A-Za-z]+)-?(\d+)-D(\d+)$' THEN
    RAISE EXCEPTION 'the Atlas code % of sample % does not match the Atlas pattern (letters, digits, -D and a day of 0 or more)', v_code, x.sample_code
      USING ERRCODE = 'check_violation';
  END IF;

  IF d.id IS NULL THEN
    INSERT INTO admin.sample_destination (client_id, sample_id, destination, marked_by) VALUES (x.client_id, x.id, p_destination, auth.uid());
  ELSIF d.unmarked_at IS NOT NULL THEN
    UPDATE admin.sample_destination SET unmarked_at = NULL, unmarked_by = NULL, marked_at = now(), marked_by = auth.uid() WHERE id = d.id;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
