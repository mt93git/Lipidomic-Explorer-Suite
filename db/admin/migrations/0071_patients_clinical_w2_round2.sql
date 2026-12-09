-- W2 fixes, round 2 (campaign "sample sync risks", 2026-12-09): the adversarial review of 0069 and 0070. 0001-0070 are
-- never edited.
--
-- 1. ASTR28: admin.patient_code_key keeps 0069's key for a code with the kind prefix P, Patient, D or Donor and for
--    anything that is not letters and a number (lower case, the trailing number's leading zeros removed, the code as
--    stored: P–31 with an en dash is not P-31, as in 0069); a study's code keeps 0070's ("Yale99", "Yale–099" are
--    "yale-99"). Only the ASCII letters A-Z are lowered (admin.ascii_lower), never by the database's locale, as
--    sample-label.ts patientCodeKey does: Éx-01 is "Éx-1" under any LC_CTYPE. Every key is as distinct as 0070's or
--    more, so the rebuilt unique index cannot refuse a row 0070's accepted.
-- 2. ASTR34: admin.resolve_person (0070's body) refuses a bare-number match whose stored code looks like a record number
--    with a generic message (HINT person_bare_number_hidden), so admin.receive_tube never quotes it.
-- 3. ASTR29: admin.receive_tube_label(p_label, <admin.receive_tube's arguments>): Receive a tube sends the label text it
--    split into a person and a day. After admin.receive_tube has written (holding the client's people lock until the
--    transaction ends), a live patient of the client, other than the one received, whose whole code is the label up to
--    separators, case and leading zeros (P31D5 for P31D05) undoes the reception: HINT person_label_twin, naming it
--    unless its code looks like a record number. A repeat of a recorded reception (its request key) is not re-checked.
-- 4. ASTR32: the patient row's audit (zz_audit, 0043) writes a record-number-like disease category, diagnosis or care
--    level, before and after, as "hidden: it looks like a record number" (admin.record_patient_audit). The import and
--    the sync (admin.apply_clinical_rows) read such a text value as an empty cell: it is never stored.
-- 5. ASTR31, ASTR46, ASTR47: admin.clinical_field_hold, one row per patient and field a lab Owner or Admin corrected,
--    with no value and no digest of it (0070's admin.clinical_correction_hold kept a SHA-256 of low-cardinality values:
--    it is dropped). A held field is never filled by a workbook again: a value in the workbook that is not the stored one
--    (also when the field was cleared) is a conflict, counted and listed, never silenced; the lab takes it by correcting
--    the field (admin.correct_patient_clinical, which holds the field again). The holds are rebuilt from every
--    correction already audited (0069 and 0070). The preview and the sync's email read them: admin.clinical_holds
--    (lab writers, the import's preview) and "held" in admin.clinical_sync_snapshot (service role).
-- 6. ASTR45: admin.apply_clinical_rows takes each row's patient_id (the patient the preview matched): applied only to
--    that live patient of this client whose code is the row's code, else counted unknown. A row without patient_id is
--    matched by its exact code, as 0062 (the app always sends the id).
-- ASTR33: nothing to install. Kind access_declined exists since 0069, so a database at 0068 (staging and production)
-- has no such row and 0070's CHECK validates on it (patients_clinical_w2_round2.test.js applies 0069-0071 over 0068's
-- historical rows). 0069 and its app (4a200475a) must never be deployed without 0070: ship 0069-0071 in one deploy.
-- Running it twice is harmless.

-- ---------------------------------------------------------------- 1. ASTR28: 0069's key for the reserved prefixes

-- lower() of the ASCII letters only: the same on every locale, as JavaScript's [A-Z] → [a-z].
CREATE OR REPLACE FUNCTION admin.ascii_lower(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT translate(p_text, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') $$;

DROP INDEX IF EXISTS admin.patient_client_code_key;

CREATE OR REPLACE FUNCTION admin.patient_code_key(p_code text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN r.m IS NOT NULL AND admin.ascii_lower(r.m[1]) NOT IN ('p', 'patient', 'd', 'donor')
              THEN admin.ascii_lower(r.m[1]) || '-' || coalesce(nullif(ltrim(r.m[2], '0'), ''), '0')
              ELSE regexp_replace(admin.ascii_lower(btrim(p_code)), '(^|[^0-9])0+([0-9]+)$', '\1\2') END
    FROM (SELECT admin.person_text(p_code) AS clean) t
   CROSS JOIN LATERAL (SELECT regexp_match(t.clean COLLATE "C", '^([A-Za-z]+)[ ._-]*([0-9]+)$') AS m) r $$;

REVOKE EXECUTE ON FUNCTION admin.ascii_lower(text), admin.patient_code_key(text) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE groups text;
BEGIN
  SELECT string_agg(format('client %s: %s', client_id, codes), '; ') INTO groups
    FROM (SELECT client_id, string_agg(code, ', ' ORDER BY code) AS codes
            FROM admin.patient WHERE archived_at IS NULL
           GROUP BY client_id, admin.patient_code_key(code) HAVING count(*) > 1) g;
  IF groups IS NOT NULL THEN
    RAISE EXCEPTION '0071: live patients whose codes differ only by separator, case or leading zeros: %. Archive or merge them first.', groups
      USING ERRCODE = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS patient_client_code_key ON admin.patient (client_id, admin.patient_code_key(code))
  WHERE archived_at IS NULL;

-- ---------------------------------------------------------------- 2. ASTR34: the bare-number refusal

-- 0070's body, plus (ASTR34): a bare-number match whose stored code looks like a record number is refused without it.
CREATE OR REPLACE FUNCTION admin.resolve_person(p_client_id uuid, p_text text, p_new_code text, p_create_only boolean,
                                                p_exact_first boolean, p_confirm_new boolean,
                                                OUT person_id uuid, OUT outcome text)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_key text := admin.person_key(p_text); exact admin.patient; live uuid[]; archived uuid[]; bare uuid; twin text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || p_client_id::text));
  SELECT * INTO exact FROM admin.patient p WHERE p.client_id = p_client_id AND lower(p.code) = lower(btrim(p_text));
  live := ARRAY(SELECT p.id FROM admin.patient p
                 WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.person_key(p.code) = v_key ORDER BY p.id);
  archived := ARRAY(SELECT p.id FROM admin.patient p
                     WHERE p.client_id = p_client_id AND p.archived_at IS NOT NULL AND admin.person_key(p.code) = v_key ORDER BY p.id);
  IF coalesce(p_create_only, false) AND (exact.id IS NOT NULL OR cardinality(live) + cardinality(archived) > 0) THEN
    outcome := 'taken';
  ELSIF exact.id IS NOT NULL AND (coalesce(p_exact_first, false) OR cardinality(live) <= 1) THEN
    person_id := exact.id; outcome := CASE WHEN exact.archived_at IS NULL THEN 'found' ELSE 'archived' END;
  ELSIF cardinality(live) > 1 OR (cardinality(live) = 0 AND cardinality(archived) > 1) THEN
    outcome := 'ambiguous';
  ELSIF cardinality(live) = 1 THEN
    person_id := live[1]; outcome := 'found';
  ELSIF cardinality(archived) = 1 THEN
    person_id := archived[1]; outcome := 'archived';
  ELSIF p_new_code IS NULL THEN
    outcome := 'not_a_person';
  ELSE
    IF NOT coalesce(p_confirm_new, false) AND v_key COLLATE "C" ~ '^(patient|donor):[0-9]+$' THEN
      SELECT p.id INTO bare FROM admin.patient p
       WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.person_trim(p.code) COLLATE "C" ~ '^[0-9]+$'
         AND coalesce(nullif(ltrim(admin.person_trim(p.code), '0'), ''), '0') = split_part(v_key, ':', 2)
       ORDER BY p.id LIMIT 1;
    END IF;
    IF bare IS NOT NULL AND admin.refuses_patient_code((SELECT p.code FROM admin.patient p WHERE p.id = bare)) THEN
      RAISE EXCEPTION 'An existing patient may be this person, but its stored ID looks like a medical record number and is not shown. Nothing was recorded: ask a lab Owner or Admin which patient this is.'
        USING ERRCODE = '21000', HINT = 'person_bare_number_hidden';
    ELSIF bare IS NOT NULL THEN
      person_id := bare; outcome := 'bare_number';
    ELSE
      -- 0069 (risk 6): a live patient of the client whose code differs only by case or by the leading zeros of its
      -- number (Yale-99 beside Yale-099) is that person: refused, naming the stored code (DETAIL), never guessed.
      SELECT p.code INTO twin FROM admin.patient p
       WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.patient_code_key(p.code) = admin.patient_code_key(p_new_code)
       ORDER BY p.created_at, p.id LIMIT 1;
      IF twin IS NOT NULL AND admin.refuses_patient_code(twin) THEN
        RAISE EXCEPTION 'A patient of this client already has this ID up to leading zeros. Nothing was recorded: ask a lab Owner or Admin which patient this is.'
          USING ERRCODE = '23505', HINT = 'person_zero_variant';
      ELSIF twin IS NOT NULL THEN
        RAISE EXCEPTION 'Patient % is already recorded for this client (% differs only by leading zeros): use %. Nothing was recorded.', twin, p_new_code, twin
          USING ERRCODE = '23505', HINT = 'person_zero_variant', DETAIL = twin;
      END IF;
      INSERT INTO admin.patient (client_id, code) VALUES (p_client_id, p_new_code) RETURNING id INTO person_id;
      outcome := 'created';
    END IF;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.resolve_person(uuid, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 3. ASTR29: the label, checked inside the write

CREATE OR REPLACE FUNCTION admin.receive_tube_label(
  p_label text, p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_create_only boolean DEFAULT false, p_request_key uuid DEFAULT NULL,
  p_patient_chosen boolean DEFAULT false, p_confirm_new boolean DEFAULT false
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_repeat boolean := p_request_key IS NOT NULL AND EXISTS (SELECT FROM admin.reception_request r WHERE r.request_key = p_request_key);
        result jsonb; twin text;
BEGIN
  result := admin.receive_tube(p_client_id => p_client_id, p_code => p_code, p_day => p_day, p_order_id => p_order_id,
    p_requested_by => p_requested_by, p_requested_for => p_requested_for, p_partner_recipient => p_partner_recipient,
    p_received_on => p_received_on, p_patient_id => p_patient_id, p_create_only => p_create_only, p_request_key => p_request_key,
    p_patient_chosen => p_patient_chosen, p_confirm_new => p_confirm_new);
  IF v_repeat OR nullif(btrim(p_label), '') IS NULL OR char_length(p_label) > 200 THEN RETURN result; END IF;
  -- admin.receive_tube holds the client's people lock (admin.patient:<client>) until the transaction ends: no patient
  -- of the client is created between this read and the commit.
  SELECT p.code INTO twin FROM admin.patient p
   WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND p.id IS DISTINCT FROM (result ->> 'patient_id')::uuid
     AND admin.patient_code_key(p.code) = admin.patient_code_key(p_label)
   ORDER BY p.created_at, p.id LIMIT 1;
  IF twin IS NOT NULL AND admin.refuses_patient_code(twin) THEN
    RAISE EXCEPTION 'Another patient of this client is recorded as this whole label. Nothing was recorded: ask a lab Owner or Admin which patient this is.'
      USING ERRCODE = '21000', HINT = 'person_label_twin';
  ELSIF twin IS NOT NULL THEN
    RAISE EXCEPTION 'Patient % of this client is recorded as this whole label. Nothing was recorded: read the label again and choose % or the person and day it reads as.', twin, twin
      USING ERRCODE = '21000', HINT = 'person_label_twin', DETAIL = twin;
  END IF;
  RETURN result;
END $$;

REVOKE EXECUTE ON FUNCTION admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean)
  TO authenticated;

-- ---------------------------------------------------------------- 4. ASTR32: the patient row's audit

-- A patient row (to_jsonb) as the audit keeps it: the free-text clinical fields never record-number-like.
CREATE OR REPLACE FUNCTION admin.patient_audit_row(p_row jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT p_row || jsonb_build_object(
    'disease_category', admin.clinical_audit_value(coalesce(p_row -> 'disease_category', 'null')),
    'diagnosis', admin.clinical_audit_value(coalesce(p_row -> 'diagnosis', 'null')),
    'care_level', admin.clinical_audit_value(coalesce(p_row -> 'care_level', 'null'))) $$;

-- admin.record_audit (0003) for admin.patient, both states through admin.patient_audit_row.
CREATE OR REPLACE FUNCTION admin.record_patient_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NEW.client_id, TG_TABLE_NAME, NEW.id, TG_OP,
          CASE WHEN TG_OP = 'UPDATE' THEN admin.patient_audit_row(to_jsonb(OLD)) END, admin.patient_audit_row(to_jsonb(NEW)));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS zz_audit ON admin.patient;
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.patient FOR EACH ROW EXECUTE FUNCTION admin.record_patient_audit();

-- A workbook's text value as the import keeps it: empty when blank or record-number-like (never stored).
CREATE OR REPLACE FUNCTION admin.clinical_import_text(p_value text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN admin.looks_like_mrn(v) OR admin.looks_like_record_number(v) THEN NULL ELSE v END
    FROM (SELECT nullif(btrim(p_value), '') AS v) x $$;

REVOKE EXECUTE ON FUNCTION admin.patient_audit_row(jsonb), admin.record_patient_audit(), admin.clinical_import_text(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 5. ASTR31, ASTR46, ASTR47: the corrected fields

-- The fields a lab Owner or Admin corrected, per patient (no value, no digest). Internal: no API access; never deleted;
-- not audited itself: each hold comes with its correction's audit_event row.
CREATE TABLE IF NOT EXISTS admin.clinical_field_hold (
  patient_id uuid NOT NULL REFERENCES admin.patient,
  field      text NOT NULL CHECK (field IN ('disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level', 'died_in_hospital', 'days_to_discharge')),
  held_at    timestamptz NOT NULL DEFAULT now(),
  held_by    uuid REFERENCES auth.users,
  PRIMARY KEY (patient_id, field)
);
ALTER TABLE admin.clinical_field_hold ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.clinical_field_hold FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS refuse_delete ON admin.clinical_field_hold;
-- Per statement: a DELETE is refused even when it matches no row.
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.clinical_field_hold FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.clinical_field_hold;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.clinical_field_hold FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

-- Every correction already audited (0069's, which had no hold, and 0070's) holds its field.
INSERT INTO admin.clinical_field_hold AS h (patient_id, field, held_at, held_by)
SELECT e.entity_id, e.after ->> 'field', max(e.created_at),
       (array_agg(e.actor ORDER BY e.created_at DESC, e.id DESC) FILTER (WHERE EXISTS (SELECT FROM auth.users u WHERE u.id = e.actor)))[1]
  FROM admin.audit_event e
 WHERE e.entity = 'clinical_correction'
   AND e.after ->> 'field' IN ('disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level', 'died_in_hospital', 'days_to_discharge')
   AND EXISTS (SELECT FROM admin.patient p WHERE p.id = e.entity_id)
 GROUP BY e.entity_id, e.after ->> 'field'
ON CONFLICT (patient_id, field) DO NOTHING;

-- 0070's digests of corrected values go (ASTR46): the holds above replace them.
DROP FUNCTION IF EXISTS admin.clinical_held(uuid, text, jsonb);
DROP FUNCTION IF EXISTS admin.clinical_hold_digest(jsonb);
DROP TABLE IF EXISTS admin.clinical_correction_hold;

-- A held field's workbook value that is not the stored one (also when the field is empty): a conflict.
CREATE OR REPLACE FUNCTION admin.clinical_held_conflict(p_old text, p_new text) RETURNS int
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT (p_new IS NOT NULL AND (p_old IS NULL OR lower(p_old) <> lower(p_new)))::int $$;
REVOKE EXECUTE ON FUNCTION admin.clinical_held_conflict(text, text) FROM PUBLIC, anon, authenticated, service_role;

-- 0070's body; the field corrected is held (ASTR31, ASTR46: no value kept).
CREATE OR REPLACE FUNCTION admin.correct_patient_clinical(p_patient uuid, p_field text, p_value text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE p admin.patient; q admin.patient; v_reason text := admin.clinical_clean(p_reason); v_old jsonb; v_new jsonb; v_status text;
BEGIN
  IF NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Only a lab Owner or Admin can correct clinical data' USING ERRCODE = '42501';
  END IF;
  IF p_field IS NULL OR p_field NOT IN ('disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level', 'died_in_hospital', 'days_to_discharge') THEN
    RAISE EXCEPTION 'Only a clinical field can be corrected here' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A correction needs a reason (500 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_mrn(v_reason) OR admin.looks_like_record_number(v_reason) THEN
    RAISE EXCEPTION 'A reason must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  v_new := admin.clinical_value(p_field, p_value);
  SELECT * INTO p FROM admin.patient WHERE id = p_patient;
  IF NOT FOUND THEN RAISE EXCEPTION 'Patient not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM admin.clinical_client(p.client_id); -- the client's clinical lock first, as apply_clinical takes it
  SELECT * INTO p FROM admin.patient WHERE id = p_patient FOR NO KEY UPDATE;
  IF p.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Patient % is archived: its clinical data is not corrected', p.code USING ERRCODE = '55000';
  END IF;
  v_old := coalesce(to_jsonb(p) -> p_field, 'null');
  IF v_old = v_new THEN RAISE EXCEPTION 'This is already the stored value' USING ERRCODE = '22023'; END IF;
  EXECUTE format('UPDATE admin.patient SET %1$I = (jsonb_populate_record(NULL::admin.patient, $1)).%1$I WHERE id = $2 RETURNING *', p_field)
    INTO q USING jsonb_build_object(p_field, v_new), p.id;
  v_status := CASE WHEN admin.patient_clinical_complete(q) THEN 'complete' ELSE 'pending_clinical' END;
  IF q.status IS DISTINCT FROM v_status THEN
    UPDATE admin.patient SET status = v_status WHERE id = q.id;
  END IF;
  INSERT INTO admin.clinical_field_hold AS h (patient_id, field, held_by) VALUES (p.id, p_field, auth.uid())
  ON CONFLICT (patient_id, field) DO UPDATE SET held_at = now(), held_by = EXCLUDED.held_by
   WHERE h.patient_id = EXCLUDED.patient_id AND h.field = EXCLUDED.field;
  v_old := admin.clinical_audit_value(v_old);
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), p.client_id, 'clinical_correction', p.id, 'UPDATE',
          jsonb_build_object('field', p_field, 'value', v_old), jsonb_build_object('field', p_field, 'value', v_new, 'reason', v_reason));
  RETURN jsonb_build_object('patient_id', p.id, 'field', p_field, 'old', v_old, 'new', v_new, 'status', v_status);
END $$;

REVOKE EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) TO authenticated;

-- 0070's body (0062's loop), plus: the row's patient_id (ASTR45), a record-number-like text read as empty (ASTR32), and
-- a held field never filled, its differing value a conflict (ASTR31).
CREATE OR REPLACE FUNCTION admin.apply_clinical_rows(p_client_id uuid, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit; patients uuid[]; held text[]; v_pid uuid;
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  patients := ARRAY(
    SELECT id FROM admin.patient
     WHERE client_id = p_client_id AND archived_at IS NULL
       AND (id IN (SELECT (value ->> 'patient_id')::uuid FROM jsonb_array_elements(p_rows)
                    WHERE jsonb_typeof(value) = 'object' AND value ->> 'patient_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
            OR lower(code) IN (SELECT lower(btrim(value ->> 'patient')) FROM jsonb_array_elements(p_rows)
                                WHERE jsonb_typeof(value) = 'object' AND NOT value ? 'patient_id'))
     ORDER BY id FOR NO KEY UPDATE
  );
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(r) = 'object' AND r ? 'patient_id' THEN
      -- ASTR45: the patient the preview matched, by its id, in this client, live, and with the row's code.
      v_pid := CASE WHEN r ->> 'patient_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (r ->> 'patient_id')::uuid END;
      SELECT * INTO p FROM admin.patient
       WHERE id = v_pid AND id = ANY(patients) AND client_id = p_client_id AND archived_at IS NULL
         AND lower(code) = lower(btrim(r ->> 'patient'));
    ELSE
      SELECT * INTO p FROM admin.patient
       WHERE id = ANY(patients) AND client_id = p_client_id
         AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL;
    END IF;
    IF NOT FOUND THEN n_unknown := n_unknown + 1; CONTINUE; END IF;

    v_disease := admin.clinical_import_text(r ->> 'disease_category');
    v_diagnosis := admin.clinical_import_text(r ->> 'diagnosis');
    v_age := CASE WHEN jsonb_typeof(r -> 'age') = 'number' THEN least((r ->> 'age')::numeric, 90)::int END;
    v_sex := CASE WHEN r ->> 'sex' IN ('female', 'male', 'other') THEN r ->> 'sex' END;
    v_hosp := CASE WHEN jsonb_typeof(r -> 'hospitalized') = 'boolean' THEN (r ->> 'hospitalized')::boolean END;
    v_care := admin.clinical_import_text(r ->> 'care_level');
    v_died := CASE WHEN jsonb_typeof(r -> 'died_in_hospital') = 'boolean' THEN (r ->> 'died_in_hospital')::boolean END;
    v_dtd := CASE WHEN jsonb_typeof(r -> 'days_to_discharge') = 'number' THEN (r ->> 'days_to_discharge')::int END;
    -- ASTR31: a field a lab Owner or Admin corrected is never filled by a workbook; its value there, when it is not the
    -- stored one, is a conflict (the lab takes it by correcting the field).
    held := ARRAY(SELECT h.field FROM admin.clinical_field_hold h WHERE h.patient_id = p.id);
    IF 'disease_category' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.disease_category, v_disease); v_disease := NULL; END IF;
    IF 'diagnosis' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.diagnosis, v_diagnosis); v_diagnosis := NULL; END IF;
    IF 'age' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.age::text, v_age::text); v_age := NULL; END IF;
    IF 'sex' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.sex, v_sex); v_sex := NULL; END IF;
    IF 'hospitalized' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.hospitalized::text, v_hosp::text); v_hosp := NULL; END IF;
    IF 'care_level' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.care_level, v_care); v_care := NULL; END IF;
    IF 'died_in_hospital' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.died_in_hospital::text, v_died::text); v_died := NULL; END IF;
    IF 'days_to_discharge' = ANY(held) THEN n_conflicts := n_conflicts + admin.clinical_held_conflict(p.days_to_discharge::text, v_dtd::text); v_dtd := NULL; END IF;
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
    -- 0062: never a donor's visit (no clinical course, its tube has no day): its rows are ignored, as the app drops them.
    FOR d IN SELECT value FROM jsonb_array_elements(CASE WHEN admin.is_donor_code(p.code) THEN '[]'::jsonb
                                                          ELSE coalesce(r -> 'visit_days', '[]') END) LOOP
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

REVOKE EXECUTE ON FUNCTION admin.apply_clinical_rows(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ASTR47: the held fields of a client's live patients, for the import's preview (lab writers): [{patient_id, field}].
CREATE OR REPLACE FUNCTION admin.clinical_holds(p_client_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.require_lab_writer('read the corrected clinical fields');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('patient_id', h.patient_id, 'field', h.field) ORDER BY h.patient_id, h.field)
                     FROM admin.clinical_field_hold h JOIN admin.patient p ON p.id = h.patient_id
                    WHERE p.client_id = p_client_id AND p.archived_at IS NULL), '[]');
END $$;

REVOKE EXECUTE ON FUNCTION admin.clinical_holds(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.clinical_holds(uuid) TO authenticated;

-- 0066's body, plus each patient's held fields (ASTR47), for the sync's preview and email.
CREATE OR REPLACE FUNCTION admin.clinical_sync_snapshot(p_client_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  WITH c AS (
    SELECT id, name FROM admin.client WHERE id = p_client_id AND archived_at IS NULL
  ), p AS (
    SELECT pa.id, pa.code, pa.status, pa.disease_category, pa.diagnosis, pa.age, pa.sex, pa.hospitalized, pa.care_level, pa.died_in_hospital, pa.days_to_discharge,
           ARRAY(SELECT h.field FROM admin.clinical_field_hold h WHERE h.patient_id = pa.id ORDER BY h.field) AS held
      FROM admin.patient pa JOIN c ON pa.client_id = c.id WHERE pa.archived_at IS NULL
  ), v AS (
    SELECT vi.id, vi.patient_id, vi.day, vi.collection_time, vi.order_id,
           CASE WHEN vi.day IS NULL AND vi.order_id IS NOT NULL THEN
             (SELECT max(sh.received_at) FROM admin.shipment sh WHERE sh.order_id = vi.order_id AND sh.archived_at IS NULL) END AS received_at,
           to_char(vi.received_on::timestamp, 'YYYY-MM-DD') AS received_on
      FROM admin.visit vi JOIN p ON vi.patient_id = p.id WHERE vi.archived_at IS NULL
  )
  SELECT jsonb_build_object('client', jsonb_build_object('id', c.id, 'name', c.name),
                            'patients', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.code) FROM p), '[]'),
                            'visits', coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM v), '[]'))
    FROM c $$;

REVOKE EXECUTE ON FUNCTION admin.clinical_sync_snapshot(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.clinical_sync_snapshot(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- BEGIN;
--   DROP INDEX IF EXISTS admin.patient_client_code_key;
--   -- patient_code_key, resolve_person, correct_patient_clinical, apply_clinical_rows: 0070's bodies (CREATE OR REPLACE;
--   -- grants as there); clinical_sync_snapshot: 0066's body; then CREATE UNIQUE INDEX patient_client_code_key as in 0070.
--   -- 0070's clinical_correction_hold, clinical_hold_digest and clinical_held: as in 0070 (its holds are not restored:
--   -- the field holds below have no value to rebuild them from).
--   DROP TRIGGER zz_audit ON admin.patient;
--   CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.patient FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
--   DROP FUNCTION admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean),
--     admin.clinical_holds(uuid), admin.clinical_held_conflict(text, text), admin.record_patient_audit(), admin.patient_audit_row(jsonb),
--     admin.clinical_import_text(text);
--   DROP TABLE admin.clinical_field_hold;
--   DROP FUNCTION admin.ascii_lower(text);  -- after patient_code_key is restored
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
