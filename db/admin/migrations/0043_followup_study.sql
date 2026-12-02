-- Patient follow-up studies (2026-11-30). 0001-0042 are never edited; everything here is additive.
--
-- 1. admin.study groups several orders of one client (the order stays the shipping unit): code STD001 numbered like
--    order codes, a title, archived_at/archived_reason. admin."order".study_id (nullable) points at a study of the
--    order's own client (composite FK (study_id, client_id), as every other parent link).
-- 2. admin.patient is the client's pseudonym for a person inside one study ("Yale-003"): no names, birth dates or
--    calendar dates are ever stored (the code refuses anything shaped like a calendar date). status is
--    'pending_clinical' (registered from a sample label, clinical data not in yet) or 'complete'; the only clinical
--    field for now is disease_category.
-- 3. admin.visit is one blood draw of a patient: a study day (integer, negative or 0 for baseline) and an optional
--    label ("Steady state", "Crisis"); one visit per patient and day.
-- 4. admin.sample.visit_id (nullable): the samples the lab derives from that draw (plasma, neutrophils, monocytes...,
--    replicates; matrix tells them apart) point at their visit. The link lives on the sample, so a later table can
--    also attach a derived sample to another project without touching study, patient or visit.
-- 5. admin.assign_order_visits(order): for an order in a study, creates the missing patients and visits from each live
--    sample's patient_term and time_point_term and sets sample.visit_id. The day is read by admin.visit_day (D7, Day 7,
--    d07, 7, D-3, BL, T0, baseline); the visit label is the original term when it is not a plain day (BL, T0,
--    Baseline). Samples without a readable day or without a patient term are left as they are and reported back.
-- Reads: lab staff and the client's own members (can_read_client), as for orders and samples. Writes: lab writers
-- (Owner, Admin, Operator) only, through the SECURITY DEFINER functions below; every insert and update is audited
-- (zz_audit); nothing is deleted.

-- ---------------------------------------------------------------- 1-3. tables

CREATE TABLE admin.study (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_reason text,
  client_id       uuid NOT NULL REFERENCES admin.client,
  study_number    bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  code            text GENERATED ALWAYS AS ('STD' || admin.pad3(study_number)) STORED UNIQUE,
  title           text NOT NULL CHECK (title = btrim(title) AND title <> '' AND length(title) <= 200),
  created_by      uuid REFERENCES auth.users,
  UNIQUE (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);
CREATE INDEX study_client ON admin.study (client_id);

ALTER TABLE admin."order" ADD COLUMN IF NOT EXISTS study_id uuid;
ALTER TABLE admin."order" ADD CONSTRAINT order_study_fk FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id);
CREATE INDEX IF NOT EXISTS order_study ON admin."order" (study_id) WHERE study_id IS NOT NULL;

-- A pseudonym never carries a calendar date (2026-03-01, 01/03/2026, 1.3.26).
CREATE FUNCTION admin.looks_like_date(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p_text ~ '\d{4}[-/.]\d{1,2}[-/.]\d{1,2}' OR p_text ~ '\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}' $$;

CREATE TABLE admin.patient (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  archived_at      timestamptz,
  archived_reason  text,
  client_id        uuid NOT NULL REFERENCES admin.client,
  study_id         uuid NOT NULL,
  code             text NOT NULL CHECK (code = btrim(code) AND code <> '' AND length(code) <= 80 AND NOT admin.looks_like_date(code)),
  status           text NOT NULL DEFAULT 'pending_clinical' CHECK (status IN ('pending_clinical', 'complete')),
  disease_category text CHECK (disease_category = btrim(disease_category) AND disease_category <> '' AND length(disease_category) <= 120),
  UNIQUE (id, client_id),
  FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);
-- "Yale-003" and "yale-003" are one patient of the study.
CREATE UNIQUE INDEX patient_study_code ON admin.patient (study_id, lower(code));

CREATE TABLE admin.visit (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_reason text,
  client_id       uuid NOT NULL REFERENCES admin.client,
  patient_id      uuid NOT NULL,
  day             int NOT NULL CHECK (day BETWEEN -99999 AND 99999),
  label           text CHECK (label = btrim(label) AND label <> '' AND length(label) <= 80 AND NOT admin.looks_like_date(label)),
  UNIQUE (patient_id, day),
  UNIQUE (id, client_id),
  FOREIGN KEY (patient_id, client_id) REFERENCES admin.patient (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);

-- ---------------------------------------------------------------- 4. sample.visit_id

ALTER TABLE admin.sample ADD COLUMN IF NOT EXISTS visit_id uuid;
ALTER TABLE admin.sample ADD CONSTRAINT sample_visit_fk FOREIGN KEY (visit_id, client_id) REFERENCES admin.visit (id, client_id);
CREATE INDEX IF NOT EXISTS sample_visit ON admin.sample (visit_id) WHERE visit_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['study', 'patient', 'visit'] LOOP
    EXECUTE format('CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.%I FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.record_audit()', t);
    EXECUTE format('ALTER TABLE admin.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON admin.%I FOR SELECT TO authenticated USING (admin.can_read_client(client_id))', t || '_read', t);
    EXECUTE format('REVOKE ALL ON admin.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON admin.%I TO authenticated', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- 5. functions

-- The study day a time point term names: "D7", "Day 7", "d07", "day_7", "7" give 7; a minus right before the digits
-- is a sign ("D-3", "Day -3", "-3" give -3); "BL", "T0" and "baseline" give 0. Anything else (Crisis, T1, W2): null.
-- Same rules as visitDay in frontends/admin/src/lib/study.ts.
CREATE FUNCTION admin.visit_day(p_term text) RETURNS int
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE t text := lower(btrim(p_term)); m text[];
BEGIN
  IF t IS NULL OR t = '' THEN RETURN NULL; END IF;
  IF t IN ('bl', 'baseline', 't0') THEN RETURN 0; END IF;
  m := regexp_match(t, '^(d|days?)?[\s_.]*-(\d{1,5})$');
  IF m IS NOT NULL THEN RETURN -(m[2]::int); END IF;
  m := regexp_match(t, '^(d|days?)?[\s_.-]*(\d{1,5})$');
  IF m IS NOT NULL THEN RETURN m[2]::int; END IF;
  RETURN NULL;
END $$;

-- The visit label a term gives: null for a plain day (D7, Day 7, 7, D-3), else the trimmed term (BL, T0, Baseline).
CREATE FUNCTION admin.visit_label(p_term text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin
  AS $$ SELECT CASE WHEN admin.visit_day(p_term) IS NULL OR lower(btrim(p_term)) IN ('bl', 'baseline', 't0') THEN nullif(btrim(p_term), '') END $$;

CREATE FUNCTION admin.create_study(p_client_id uuid, p_title text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; v_title text := nullif(btrim(p_title), ''); new_id uuid;
BEGIN
  PERFORM admin.require_lab_writer('create studies');
  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'client % is archived; it cannot receive new studies', c.name USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_title IS NULL OR length(v_title) > 200 THEN
    RAISE EXCEPTION 'Enter the study title (200 characters at most)' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.study (client_id, title, created_by) VALUES (c.id, v_title, auth.uid()) RETURNING id INTO new_id;
  RETURN new_id;
END $$;

-- Put an order in one of its client's live studies, or take it out (p_study_id null).
CREATE FUNCTION admin.set_order_study(p_order_id uuid, p_study_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE o admin."order"; s admin.study;
BEGIN
  PERFORM admin.require_lab_writer('change an order''s study');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.archived_at IS NOT NULL THEN RAISE EXCEPTION 'order % is archived', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_study_id IS NOT NULL THEN
    SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR SHARE;
    IF NOT FOUND OR s.client_id <> o.client_id THEN
      RAISE EXCEPTION 'study not found for the client of order %', o.code USING ERRCODE = 'no_data_found';
    END IF;
    IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  END IF;
  UPDATE admin."order" SET study_id = p_study_id WHERE id = o.id AND study_id IS DISTINCT FROM p_study_id;
END $$;

-- For an order in a study: create the missing patients (pending_clinical) and visits from the samples' terms and link
-- each sample whose term gives a day to its visit. Returns
-- {linked, visits, patients_created, visits_created, without_day: [{sample_code, time_point_term}], without_patient: [sample_code]}
-- where linked and visits count the order's live samples now linked and their distinct visits.
CREATE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE o admin."order"; n_patients int; n_visits int; result jsonb;
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM 1 FROM admin.study WHERE id = o.study_id FOR UPDATE; -- one assignment per study at a time

  INSERT INTO admin.patient (client_id, study_id, code)
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) o.client_id, o.study_id, btrim(x.patient_term)
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  ON CONFLICT (study_id, lower(code)) DO NOTHING;
  GET DIAGNOSTICS n_patients = ROW_COUNT;

  INSERT INTO admin.visit (client_id, patient_id, day, label)
    SELECT DISTINCT ON (p.id, admin.visit_day(x.time_point_term)) o.client_id, p.id, admin.visit_day(x.time_point_term), admin.visit_label(x.time_point_term)
      FROM admin.sample x
      JOIN admin.patient p ON p.study_id = o.study_id AND lower(p.code) = lower(btrim(x.patient_term))
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY p.id, admin.visit_day(x.time_point_term), x.sample_number
  ON CONFLICT (patient_id, day) DO NOTHING;
  GET DIAGNOSTICS n_visits = ROW_COUNT;

  UPDATE admin.sample x SET visit_id = v.id
    FROM admin.patient p, admin.visit v
   WHERE x.order_id = o.id AND x.archived_at IS NULL
     AND p.study_id = o.study_id AND lower(p.code) = lower(btrim(x.patient_term))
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

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.looks_like_date(text), admin.visit_day(text), admin.visit_label(text),
  admin.create_study(uuid, text), admin.set_order_study(uuid, uuid), admin.assign_order_visits(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
-- The checks and parsers are used by the tables' CHECKs and the definer functions only; the app calls these three.
GRANT EXECUTE ON FUNCTION admin.create_study(uuid, text), admin.set_order_study(uuid, uuid), admin.assign_order_visits(uuid)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
