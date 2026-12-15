-- "Edit label" on a registered tube (the project owner, 2026-12-15): what the printed label says can be corrected after
-- the reception. 0001-0094 are never edited; this file only adds one function.
--
-- admin.edit_tube_label(visit, code, day, received_on, conditions, reason): a null value stays as it is, the others are
-- saved together or not at all, with a reason (admin.visit_fix_reason, 0066).
--   - day, reception date and conditions: the roles that receive tubes. The rules are those of admin.set_visit_day
--     (no day for a donor, one tube per day, 0-999 with an Atlas token), except that a day already set may change; those of
--     admin.set_visit_received_on (its triggers: shipments, token); and those of admin.set_visit_conditions (0078), except
--     that the conditions are replaced (at least one stays: the row is never deleted).
--   - code: the WHOLE patient is renamed, so every tube of theirs changes its label: a lab Owner or Admin only. The code
--     is stored in its standard spelling, as a reception does; refused when another patient of the client (archived ones
--     too) is that person in any spelling, when it is record-number-like, and between a patient and a donor. The Atlas
--     guards of 0051 and 0064 apply as to any other change of a code.
--   - the client's samples that named the old code (linked to a tube of the patient, or live and not linked yet) take the
--     new one in PatientTerm, and the tube's own samples that named the old day take the new one in TimePointTerm, in the
--     spelling they had (Day_5 -> Day_6). Otherwise the next link of the order (admin.assign_order_visits) would create the
--     old patient again and move the samples to it. No result, dataset or published file changes.
--   - the token, its issue, the requests, the comment, the place and the client pseudonym stay.
-- Audited: the rows' own audit rows and one audit_event 'tube_label' with both labels and the reason.
-- Every UPDATE has a WHERE clause (0052). Running it twice is harmless.
--
-- Rollback (by hand; labels already edited stay edited, the audit trail keeps both):
--   DROP FUNCTION IF EXISTS admin.edit_tube_label(uuid, text, int, date, text[], text); NOTIFY pgrst, 'reload schema';

CREATE OR REPLACE FUNCTION admin.edit_tube_label(p_visit uuid, p_code text, p_day int, p_received_on date, p_conditions text[], p_reason text)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; p admin.patient; v_reason text; v_client uuid; v_patient uuid; v_code text; v_old_conditions text[];
        v_new_code boolean; v_new_day boolean; v_new_date boolean; v_new_conditions boolean; v_constraint text;
        v_before jsonb; v_changed uuid[] := '{}'; v_ids uuid[];
BEGIN
  PERFORM admin.require_lab_writer('edit the label of a tube');
  IF p_code IS NOT NULL AND NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Only a lab Owner or Admin can rename a patient' USING ERRCODE = '42501';
  END IF;
  v_reason := admin.visit_fix_reason(p_reason);
  IF p_day IS NOT NULL AND p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'Enter the study day as a whole number' USING ERRCODE = '22023';
  END IF;
  IF p_code IS NOT NULL THEN
    IF admin.refuses_patient_code(p_code) THEN
      RAISE EXCEPTION 'Use a patient pseudonym without a medical record number' USING ERRCODE = '22023';
    END IF;
    v_code := admin.person_standard_code(p_code);
    IF v_code IS NULL OR char_length(v_code) > 80 THEN
      RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_conditions IS NOT NULL THEN -- as admin.set_visit_conditions (0078)
    IF cardinality(p_conditions) = 0 THEN RAISE EXCEPTION 'Type at least one condition' USING ERRCODE = '22023'; END IF;
    IF cardinality(p_conditions) > 6 THEN RAISE EXCEPTION 'Six conditions at most' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE char_length(t) > 30) THEN
      RAISE EXCEPTION 'A condition is 30 characters at most' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE t IS NULL OR t !~ '^[A-Za-z0-9+]+$') THEN
      RAISE EXCEPTION 'A condition is letters, digits and + only' USING ERRCODE = '22023';
    END IF;
    IF admin.looks_like_mrn(array_to_string(p_conditions, ' ')) OR admin.looks_like_mrn(array_to_string(p_conditions, '_')) THEN
      RAISE EXCEPTION 'The conditions must not contain a medical record number' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- The locks in the order of the link and the merge (0068): the client's people, the samples, the patient, its tube. A
  -- rename takes the patient for writing at once, never after a shared lock.
  SELECT client_id, patient_id INTO v_client, v_patient FROM admin.visit WHERE id = p_visit;
  IF NOT FOUND THEN RAISE EXCEPTION 'visit not found' USING ERRCODE = 'no_data_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || v_client::text));
  PERFORM FROM admin.sample x
    WHERE x.client_id = v_client AND (x.visit_id IN (SELECT w.id FROM admin.visit w WHERE w.patient_id = v_patient)
                                      OR (v_code IS NOT NULL AND x.visit_id IS NULL AND x.archived_at IS NULL))
    ORDER BY x.id FOR NO KEY UPDATE;
  IF v_code IS NOT NULL THEN PERFORM FROM admin.patient WHERE id = v_patient FOR NO KEY UPDATE; END IF;
  v := admin.lock_atlas_visit(p_visit);
  SELECT * INTO STRICT p FROM admin.patient WHERE id = v.patient_id;
  IF v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000';
  END IF;
  SELECT conditions INTO v_old_conditions FROM admin.visit_condition WHERE visit_id = v.id;

  v_new_code := v_code IS NOT NULL AND v_code <> p.code;
  v_new_day := p_day IS NOT NULL AND p_day IS DISTINCT FROM v.day;
  v_new_date := p_received_on IS NOT NULL AND p_received_on IS DISTINCT FROM v.received_on;
  v_new_conditions := p_conditions IS NOT NULL AND p_conditions IS DISTINCT FROM v_old_conditions;
  IF NOT (v_new_code OR v_new_day OR v_new_date OR v_new_conditions) THEN
    RAISE EXCEPTION 'Nothing changed on this label' USING ERRCODE = '22023';
  END IF;
  v_before := jsonb_build_object('code', p.code, 'day', v.day, 'received_on', v.received_on, 'conditions', to_jsonb(v_old_conditions));

  IF v_new_code THEN
    IF admin.is_donor_code(v_code) <> admin.is_donor_code(p.code) THEN
      RAISE EXCEPTION 'A patient cannot become a donor, or a donor a patient, by editing a label' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT FROM admin.patient o WHERE o.client_id = p.client_id AND o.id <> p.id
                  AND (lower(o.code) = lower(v_code) OR admin.person_key(o.code) = admin.person_key(v_code)
                       OR admin.patient_code_key(o.code) = admin.patient_code_key(v_code))) THEN
      RAISE EXCEPTION 'Another patient of this client is already called %', v_code USING ERRCODE = '22023';
    END IF;
    UPDATE admin.patient SET code = v_code WHERE id = p.id;
    v_ids := ARRAY(
      SELECT x.id FROM admin.sample x
       WHERE x.client_id = p.client_id
         AND (lower(btrim(x.patient_term)) = lower(p.code) OR admin.person_key(x.patient_term) = admin.person_key(p.code))
         AND (x.visit_id IN (SELECT w.id FROM admin.visit w WHERE w.patient_id = p.id) OR (x.visit_id IS NULL AND x.archived_at IS NULL)));
    UPDATE admin.sample SET patient_term = v_code WHERE id = ANY(v_ids);
    v_changed := v_changed || v_ids;
  END IF;

  IF v_new_day THEN
    IF admin.is_donor_code(p.code) THEN RAISE EXCEPTION 'A donor''s tube has no day' USING ERRCODE = '55000'; END IF;
    IF v.tube_token IS NOT NULL AND p_day NOT BETWEEN 0 AND 999 THEN
      RAISE EXCEPTION 'A tube with an Atlas token takes a day from 0 to 999' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT FROM admin.visit w WHERE w.patient_id = p.id AND w.day = p_day AND w.id <> v.id) THEN
      RAISE EXCEPTION 'This patient already has a tube of day %', p_day USING ERRCODE = '22023';
    END IF;
  END IF;
  IF v_new_day OR v_new_date THEN
    BEGIN
      UPDATE admin.visit
         SET day = coalesce(p_day, day), received_on = coalesce(p_received_on, received_on),
             -- A label that named the old day (BL, Baseline) goes with it.
             label = CASE WHEN v_new_day AND admin.visit_day(label) IS NOT NULL THEN NULL ELSE label END
       WHERE id = v.id;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'visit_patient_id_day_key' THEN RAISE; END IF;
      RAISE EXCEPTION 'This patient already has a tube of day %', p_day USING ERRCODE = '22023';
    END;
  END IF;
  IF v_new_day AND v.day IS NOT NULL THEN
    v_ids := ARRAY(SELECT x.id FROM admin.sample x WHERE x.visit_id = v.id AND admin.visit_day(x.time_point_term) = v.day);
    UPDATE admin.sample x
       SET time_point_term = CASE WHEN admin.visit_day(regexp_replace(btrim(x.time_point_term), '[0-9]{1,5}$', p_day::text)) = p_day
                                   AND btrim(x.time_point_term) !~* '^t0$'
                                  THEN regexp_replace(btrim(x.time_point_term), '[0-9]{1,5}$', p_day::text)
                                  ELSE 'D' || p_day END
     WHERE x.id = ANY(v_ids);
    v_changed := v_changed || v_ids;
  END IF;

  IF v_new_conditions THEN
    INSERT INTO admin.visit_condition AS c (visit_id, conditions, set_by, set_at)
    VALUES (v.id, p_conditions, auth.uid(), clock_timestamp())
    ON CONFLICT (visit_id) DO UPDATE SET conditions = EXCLUDED.conditions, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at
     WHERE c.visit_id = EXCLUDED.visit_id;
    -- The Atlas reads the conditions with the registry revision (0078).
    UPDATE admin.atlas_registry_revision
       SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
     WHERE singleton;
  END IF;

  SELECT * INTO STRICT v FROM admin.visit WHERE id = v.id;
  SELECT * INTO STRICT p FROM admin.patient WHERE id = v.patient_id;
  v_ids := ARRAY(SELECT DISTINCT u FROM unnest(v_changed) AS u);
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), v.client_id, 'tube_label', v.id, 'UPDATE', v_before,
          jsonb_build_object('code', p.code, 'day', v.day, 'received_on', v.received_on,
                             'conditions', to_jsonb(coalesce(CASE WHEN v_new_conditions THEN p_conditions END, v_old_conditions)),
                             'samples_changed', cardinality(v_ids), 'reason', v_reason));
  RETURN jsonb_build_object('visit_id', v.id, 'code', p.code, 'day', v.day, 'samples_changed', cardinality(v_ids));
END $$;
REVOKE EXECUTE ON FUNCTION admin.edit_tube_label(uuid, text, int, date, text[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.edit_tube_label(uuid, text, int, date, text[], text) TO authenticated;

NOTIFY pgrst, 'reload schema';
