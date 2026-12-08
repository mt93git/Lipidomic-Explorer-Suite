-- One blood draw, one visit (campaign "sample sync risks", batch W1-A: risks 4, 13, 26 and 29; 2026-12-08).
-- 0001-0065 are never edited. Every function replaced here is recreated from its latest body (named below) with the same
-- signature, so CREATE OR REPLACE keeps its owner, grants, SECURITY DEFINER and search_path; the new ones are revoked
-- from everybody and granted to authenticated only where the app calls them.
--
-- Risk 4. One draw could become two visits, and a "Day pending" tube could not be dated by hand:
--   - admin.set_visit_day(visit, day, reason) (new): lab writers date a live pending visit (day NULL) of a live patient by
--     hand, with a reason. Refused for a donor's tube (A3-18: a donor's tube has no day), for a day the patient already
--     has on another visit (the answer points to merging the two tubes) and, on a visit with an Atlas token, for a day
--     outside 0-999 (0051's visit_tube_day_range). The token, its issue, the requests and the reception date are never
--     touched; admin.guard_atlas_visit and the 0064 label rules apply as to any other write of the visit. Audited: the
--     visit's own audit row (zz_audit) and one audit_event 'visit_day' with the reason.
--   - admin.assign_order_visits (0061's body): before creating a dated visit for a patient's new day, it reuses that
--     patient's pending visit (live, day NULL, not a donor's) when it is compatible: received on the order's reception
--     day (the newest live shipment's received_at, lab calendar day), or the only pending visit of that patient. Only when
--     the order names exactly one new day for that patient (two new days and one pending tube: which draw it was is not
--     known, so nothing is guessed), never across patients, and never a tube with a token for a day outside 0-999.
--     Otherwise exactly as before. Its answer gains 'visits_dated' (pending visits reused), only when
--     there is one.
--   - admin.merge_visits(keep, drop, reason) (new): lab writers merge a duplicate tube into the one that stays, for two
--     live visits of the same live patient. Refused when both have a day (they are two draws), when only the dropped one
--     holds an Atlas token (keep the tube with the token: a token is immutable and cannot move), when both hold one and
--     only the dropped one has the day (keep the dated one), when the two tubes have different conditions, and when their
--     two comments together exceed 280 characters. The kept visit takes the dropped one's day, reception date, label,
--     time of draw and order where it has none; the samples (archived ones too), the comment (0054), the conditions
--     (0065) and the requests (0051/0055: what for, who asked, the partner recipient where the kept one has none; an
--     Atlas request removed on the kept visit is not added back) move to it. The dropped visit is archived, never
--     deleted; its token, issue and Atlas exclusions (0055) stay on it, so admin.atlas_expectations reports it withdrawn
--     ('archived'). Audited: the rows' own audit rows and one audit_event 'visit_merge' with the reason.
--   - admin.clinical_sync_snapshot (0047's body) also returns each visit's own received_on, which the app already prefers
--     over the order's shipment date (clinical-import.ts snapshotOf, database review R25).
-- Risk 26. A sample whose link the database refuses (a day outside 0-999 for the Atlas, raised by guard_atlas_visit through
--   the reassignment trigger) no longer aborts the whole order: admin.assign_order_visits links sample by sample and
--   reports the refused ones in 'refused' ([{sample_code, reason}], only when there is one), leaving them where they were.
-- Risk 13. Nothing here: the app lists an order's unlinked samples and offers "Link again" (admin.assign_order_visits).
-- Risk 29. admin.atlas_expectations (0064's body) reports a token whose VISIT is archived as withdrawn, reason 'archived'
--   (a value it already used for an archived patient or client). The JSON shape is unchanged.
-- Every UPDATE has a WHERE clause (0052). Running it twice is harmless.
--
-- Rollback (by hand, only if no merge or hand-set day must be kept; merged visits stay archived and their samples stay
-- on the kept visit, the audit trail keeps both):
--   DROP FUNCTION IF EXISTS admin.set_visit_day(uuid, int, text);
--   DROP FUNCTION IF EXISTS admin.merge_visits(uuid, uuid, text);
--   DROP FUNCTION IF EXISTS admin.visit_fix_reason(text);
--   then run again the bodies of admin.assign_order_visits from 0061_patient_rule_in_database.sql (section 5),
--   admin.atlas_expectations from 0064_legacy_donor_atlas_label.sql and admin.clinical_sync_snapshot from
--   0047_client_patients.sql (CREATE OR REPLACE keeps their grants), and NOTIFY pgrst, 'reload schema'.

-- ---------------------------------------------------------------- 1. the reason of a hand correction

-- The reason typed for a hand-set day or a merge, as it is checked and stored: cleaned as a note (admin.clean_note, 0055),
-- 10 to 280 characters, never record-number-like (admin.looks_like_record_number). The refusals never repeat it.
CREATE OR REPLACE FUNCTION admin.visit_fix_reason(p_reason text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_reason text := admin.clean_note(p_reason);
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) < 10 THEN
    RAISE EXCEPTION 'Write a reason of at least 10 characters' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_reason) > 280 THEN RAISE EXCEPTION 'A reason is 280 characters at most' USING ERRCODE = '22023'; END IF;
  IF admin.looks_like_record_number(v_reason) THEN
    RAISE EXCEPTION 'A reason must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  RETURN v_reason;
END $$;
REVOKE EXECUTE ON FUNCTION admin.visit_fix_reason(text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 2. Set day (risk 4a)

CREATE OR REPLACE FUNCTION admin.set_visit_day(p_visit uuid, p_day int, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; p admin.patient; v_reason text;
BEGIN
  PERFORM admin.require_lab_writer('set the day of a tube');
  IF p_day IS NULL OR p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'Enter the study day as a whole number' USING ERRCODE = '22023';
  END IF;
  v_reason := admin.visit_fix_reason(p_reason);
  -- The visit after its patient, as every writer of a visit (0051).
  v := admin.lock_atlas_visit(p_visit);
  SELECT * INTO p FROM admin.patient WHERE id = v.patient_id;
  IF v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000';
  END IF;
  IF v.day IS NOT NULL THEN RAISE EXCEPTION 'This tube already has a day' USING ERRCODE = '55000'; END IF;
  IF admin.is_donor_code(p.code) THEN
    RAISE EXCEPTION 'A donor''s tube has no day' USING ERRCODE = '55000';
  END IF;
  IF v.tube_token IS NOT NULL AND p_day NOT BETWEEN 0 AND 999 THEN
    RAISE EXCEPTION 'A tube with an Atlas token takes a day from 0 to 999' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT FROM admin.visit WHERE patient_id = v.patient_id AND day = p_day AND id <> v.id) THEN
    RAISE EXCEPTION 'This patient already has a tube of day %: merge the two tubes instead (Merge into...)', p_day
      USING ERRCODE = '23505', HINT = 'visit_day_taken';
  END IF;
  BEGIN
    UPDATE admin.visit SET day = p_day WHERE id = v.id RETURNING * INTO STRICT v;
  EXCEPTION WHEN unique_violation THEN
    -- Another writer gave that day to another tube of the patient after the check above.
    RAISE EXCEPTION 'This patient already has a tube of day %: merge the two tubes instead (Merge into...)', p_day
      USING ERRCODE = '23505', HINT = 'visit_day_taken';
  END;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), v.client_id, 'visit_day', v.id, 'INSERT', NULL,
          jsonb_build_object('visit_id', v.id, 'patient_id', v.patient_id, 'day', v.day, 'reason', v_reason));
  RETURN jsonb_build_object('visit_id', v.id, 'day', v.day);
END $$;
REVOKE EXECUTE ON FUNCTION admin.set_visit_day(uuid, int, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_day(uuid, int, text) TO authenticated;

-- ---------------------------------------------------------------- 3. Merge into... (risk 4c)

CREATE OR REPLACE FUNCTION admin.merge_visits(p_keep uuid, p_drop uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE k admin.visit; d admin.visit; p admin.patient; v_reason text;
        k_day int; k_received date; d_received date; moved_for text[]; n_samples int;
        kc admin.visit_comment; dc admin.visit_comment; kcond admin.visit_condition; dcond admin.visit_condition;
        joined text;
BEGIN
  PERFORM admin.require_lab_writer('merge two tubes');
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN
    RAISE EXCEPTION 'Choose two different tubes' USING ERRCODE = '22023';
  END IF;
  v_reason := admin.visit_fix_reason(p_reason);
  IF NOT EXISTS (SELECT FROM admin.visit WHERE id = p_keep) OR NOT EXISTS (SELECT FROM admin.visit WHERE id = p_drop) THEN
    RAISE EXCEPTION 'visit not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- Both patients, then both visits, in UUID order (0051's batch order).
  PERFORM admin.lock_atlas_visits(ARRAY[p_keep, p_drop]);
  SELECT * INTO STRICT k FROM admin.visit WHERE id = p_keep;
  SELECT * INTO STRICT d FROM admin.visit WHERE id = p_drop;
  IF k.patient_id <> d.patient_id THEN
    RAISE EXCEPTION 'Only two tubes of the same patient can be merged' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT p FROM admin.patient WHERE id = k.patient_id;
  IF k.archived_at IS NOT NULL OR d.archived_at IS NOT NULL OR p.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000';
  END IF;
  IF k.day IS NOT NULL AND d.day IS NOT NULL THEN
    RAISE EXCEPTION 'The two tubes have different days: they are two draws, not one' USING ERRCODE = '22023';
  END IF;
  IF d.tube_token IS NOT NULL AND k.tube_token IS NULL THEN
    RAISE EXCEPTION 'Keep the tube that has the Atlas token: merge the other tube into it' USING ERRCODE = '55000';
  END IF;
  IF d.tube_token IS NOT NULL AND d.day IS NOT NULL THEN
    RAISE EXCEPTION 'Both tubes have an Atlas token: keep the one with the day' USING ERRCODE = '55000';
  END IF;
  k_day := coalesce(k.day, d.day);
  IF k.tube_token IS NOT NULL AND k_day NOT BETWEEN 0 AND 999 THEN
    RAISE EXCEPTION 'A tube with an Atlas token takes a day from 0 to 999' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO kcond FROM admin.visit_condition WHERE visit_id = k.id;
  SELECT * INTO dcond FROM admin.visit_condition WHERE visit_id = d.id;
  IF kcond.visit_id IS NOT NULL AND dcond.visit_id IS NOT NULL AND kcond.conditions IS DISTINCT FROM dcond.conditions THEN
    RAISE EXCEPTION 'The two tubes have different conditions: they are two draws, not one' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO kc FROM admin.visit_comment WHERE visit_id = k.id;
  SELECT * INTO dc FROM admin.visit_comment WHERE visit_id = d.id;
  IF kc.comment IS NOT NULL AND dc.comment IS NOT NULL AND kc.comment <> dc.comment THEN
    joined := kc.comment || ' / ' || dc.comment;
    IF char_length(joined) > 280 THEN
      RAISE EXCEPTION 'Together the two comments are over 280 characters: shorten one first' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- The dropped visit lets go of its day (it has no token then) and, when the kept visit takes the same date or another
  -- pending tube of the patient has it, of its reception date (one pending visit per patient and date, 0051).
  k_received := coalesce(k.received_on, d.received_on);
  d_received := CASE WHEN d.tube_token IS NULL AND d.received_on IS NOT NULL
                      AND (d.received_on = k_received
                           OR EXISTS (SELECT FROM admin.visit w WHERE w.patient_id = d.patient_id AND w.day IS NULL
                                         AND w.received_on = d.received_on AND w.id <> d.id AND w.id <> k.id))
                     THEN NULL ELSE d.received_on END;
  IF d.day IS NOT NULL OR d_received IS DISTINCT FROM d.received_on THEN
    UPDATE admin.visit SET day = NULL, received_on = d_received WHERE id = d.id;
  END IF;
  UPDATE admin.visit
     SET day = k_day, received_on = k_received, label = coalesce(label, d.label),
         collection_time = coalesce(collection_time, d.collection_time), order_id = coalesce(order_id, d.order_id)
   WHERE id = k.id
     AND (day, received_on, label, collection_time, order_id)
         IS DISTINCT FROM (k_day, k_received, coalesce(label, d.label), coalesce(collection_time, d.collection_time), coalesce(order_id, d.order_id));

  -- The requests (0051, 0055): what the kept visit does not have yet; an Atlas request removed on it stays removed.
  moved_for := ARRAY(SELECT r FROM unnest(d.requested_for) AS r
                      WHERE NOT (r = ANY(k.requested_for))
                        AND NOT (r = 'behaviour_atlas' AND k.requested_for_cleared_at IS NOT NULL)
                      ORDER BY r);
  IF cardinality(moved_for) > 0 OR (k.requested_by IS NULL AND d.requested_by IS NOT NULL)
     OR (k.partner_recipient IS NULL AND d.partner_recipient IS NOT NULL) THEN
    PERFORM admin.merge_visit_requests(k.id, d.requested_by, moved_for,
                                       CASE WHEN k.partner_recipient IS NULL THEN d.partner_recipient END);
  END IF;

  -- The samples, archived ones too (the reassignment trigger requests the kept visit as it would for any move).
  UPDATE admin.sample SET visit_id = k.id WHERE visit_id = d.id;
  GET DIAGNOSTICS n_samples = ROW_COUNT;

  -- The comment (0054; one row per visit, never deleted: the dropped visit keeps its own row).
  IF dc.comment IS NOT NULL AND kc.comment IS NULL THEN
    INSERT INTO admin.visit_comment AS vc (visit_id, comment, comment_by, comment_at)
    VALUES (k.id, dc.comment, dc.comment_by, dc.comment_at)
    ON CONFLICT (visit_id) DO UPDATE
       SET comment = EXCLUDED.comment, comment_by = EXCLUDED.comment_by, comment_at = EXCLUDED.comment_at
     WHERE vc.visit_id = EXCLUDED.visit_id;
  ELSIF joined IS NOT NULL THEN
    UPDATE admin.visit_comment SET comment = joined, comment_by = auth.uid(), comment_at = clock_timestamp()
     WHERE visit_id = k.id;
  END IF;
  -- The conditions (0065; written once: copied only when the kept visit has none).
  IF dcond.visit_id IS NOT NULL AND kcond.visit_id IS NULL THEN
    INSERT INTO admin.visit_condition (visit_id, conditions, set_by, set_at)
    VALUES (k.id, dcond.conditions, dcond.set_by, dcond.set_at) ON CONFLICT (visit_id) DO NOTHING;
  END IF;

  -- The dropped visit is archived; its token (if any) stays on it and is reported withdrawn.
  UPDATE admin.visit SET archived_at = now(), archived_reason = 'Merged into another tube: ' || v_reason WHERE id = d.id;

  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), k.client_id, 'visit_merge', k.id, 'INSERT', NULL,
          jsonb_build_object('kept', k.id, 'dropped', d.id, 'patient_id', k.patient_id, 'day', k_day,
                             'samples_moved', n_samples, 'dropped_token', d.tube_token, 'reason', v_reason));
  RETURN jsonb_build_object('kept', k.id, 'dropped', d.id, 'day', k_day, 'samples_moved', n_samples,
                            'dropped_token_withdrawn', d.tube_token IS NOT NULL);
END $$;
REVOKE EXECUTE ON FUNCTION admin.merge_visits(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.merge_visits(uuid, uuid, text) TO authenticated;

-- ---------------------------------------------------------------- 4. admin.assign_order_visits (risks 4b and 26)

-- 0061's body, plus: a compatible pending visit is dated instead of a second visit created (section 4b of the header),
-- and the samples are linked one by one, a refused one reported in 'refused' instead of aborting the order.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int; n_dated int := 0; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; t_samples uuid[]; t_people uuid[];
        v_received date; pair record; reused admin.visit; link record; refused jsonb := '[]'; refused_ids uuid[] := '{}';
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time

  -- Each term the order's live samples name, once (ignoring case and the ends' spaces): the client's exact stored code
  -- first (as before 0061), else the person its key names (never renamed), else a new one with the canonical spelling
  -- (a term that is not letters and a number keeps its trimmed text, as before). Ambiguous terms stay unlinked.
  FOR term IN
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) lower(btrim(x.patient_term)) AS exact, btrim(x.patient_term) AS text
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  LOOP
    resolved := admin.resolve_person(o.client_id, term.text, coalesce(admin.person_standard_code(term.text), term.text), false, true, true);
    IF resolved.outcome IN ('found', 'archived', 'created') THEN
      terms := terms || term.exact;
      people := people || resolved.person_id;
      IF resolved.outcome = 'created' THEN n_patients := n_patients + 1; END IF;
    END IF;
  END LOOP;

  -- Each sample's patient: the one of the visit it is already linked to while its PatientTerm still names that patient
  -- (the exact code or the person key; a rerun never moves it to an alias), else the one its term resolved to.
  SELECT coalesce(array_agg(x.id ORDER BY x.sample_number), '{}'),
         coalesce(array_agg(coalesce(cur.patient_id, m.patient_id) ORDER BY x.sample_number), '{}')
    INTO t_samples, t_people
    FROM admin.sample x
    LEFT JOIN LATERAL (SELECT v.patient_id FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
                        WHERE v.id = x.visit_id AND (lower(p.code) = lower(btrim(x.patient_term))
                                                     OR admin.person_key(p.code) = admin.person_key(x.patient_term))) cur ON true
    LEFT JOIN unnest(terms, people) AS m(term, patient_id) ON m.term = lower(btrim(x.patient_term))
   WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
     AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     AND coalesce(cur.patient_id, m.patient_id) IS NOT NULL;

  -- 0066 (risk 4): the order's reception day (its newest live shipment, on the lab's calendar, as admin.receive_tube).
  SELECT (max(sh.received_at) AT TIME ZONE 'America/New_York')::date INTO v_received
    FROM admin.shipment sh WHERE sh.order_id = o.id AND sh.archived_at IS NULL;
  -- A patient with exactly one day this order needs and does not have yet: its compatible pending visit (live, day NULL,
  -- not a donor's) takes that day, rather than a second visit being created for the same draw. The reception day's
  -- visit first, else the patient's only pending visit; a tube with an Atlas token only for a day of 0 to 999.
  FOR pair IN
    SELECT t.patient_id, min(admin.visit_day(x.time_point_term)) AS day,
           (array_agg(admin.visit_label(x.time_point_term) ORDER BY x.sample_number))[1] AS label
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     WHERE NOT EXISTS (SELECT FROM admin.visit v WHERE v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term))
     GROUP BY t.patient_id
    HAVING count(DISTINCT admin.visit_day(x.time_point_term)) = 1
     ORDER BY t.patient_id
  LOOP
    PERFORM FROM admin.patient WHERE id = pair.patient_id FOR SHARE; -- the patient before its visit (0051)
    SELECT v.* INTO reused
      FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
     WHERE v.patient_id = pair.patient_id AND v.day IS NULL AND v.archived_at IS NULL AND NOT admin.is_donor_code(p.code)
       AND (v.tube_token IS NULL OR pair.day BETWEEN 0 AND 999)
       AND (v.received_on = v_received
            OR NOT EXISTS (SELECT FROM admin.visit w WHERE w.patient_id = v.patient_id AND w.day IS NULL
                              AND w.archived_at IS NULL AND w.id <> v.id))
     ORDER BY (v.received_on IS NOT DISTINCT FROM v_received) DESC, v.id
     LIMIT 1
       FOR UPDATE OF v;
    IF FOUND THEN
      UPDATE admin.visit SET day = pair.day, label = coalesce(label, pair.label) WHERE id = reused.id;
      n_dated := n_dated + 1;
    END IF;
  END LOOP;

  INSERT INTO admin.visit (client_id, patient_id, day, label)
    SELECT DISTINCT ON (t.patient_id, admin.visit_day(x.time_point_term)) o.client_id, t.patient_id, admin.visit_day(x.time_point_term), admin.visit_label(x.time_point_term)
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     ORDER BY t.patient_id, admin.visit_day(x.time_point_term), x.sample_number
  ON CONFLICT (patient_id, day) DO NOTHING;
  GET DIAGNOSTICS n_visits = ROW_COUNT;

  -- 0066 (risk 26): one sample at a time. A link the database refuses (the reassignment trigger asking the Atlas for a
  -- day outside 0-999, a label taken by another patient, a visit not ready for the Atlas) leaves that sample where it
  -- was and is reported; the other samples are linked.
  FOR link IN
    SELECT x.id, x.sample_code, v.id AS visit_id
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
      JOIN admin.visit v ON v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term)
     WHERE x.visit_id IS DISTINCT FROM v.id
     ORDER BY x.sample_number
  LOOP
    BEGIN
      UPDATE admin.sample SET visit_id = link.visit_id WHERE id = link.id;
    EXCEPTION WHEN invalid_parameter_value OR check_violation OR object_not_in_prerequisite_state THEN
      refused := refused || jsonb_build_array(jsonb_build_object('sample_code', link.sample_code, 'reason', SQLERRM));
      refused_ids := refused_ids || link.id;
    END;
  END LOOP;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', x.time_point_term) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT admin.refuses_patient_code(x.patient_term)
                              AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT (x.id = ANY(refused_ids)) AND (admin.refuses_patient_code(x.patient_term)
                              OR admin.visit_day(x.time_point_term) IS NOT NULL)), '[]')),
    count(*) FILTER (WHERE x.visit_id IS NULL AND admin.refuses_patient_code(x.patient_term))
    INTO result, n_refused
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
  IF n_refused > 0 THEN
    RAISE NOTICE 'Skipped % samples with patient codes that resemble medical record numbers', n_refused;
  END IF;
  -- The two new keys only when they say something, so an answer without them is 0061's, key for key.
  IF n_dated > 0 THEN result := result || jsonb_build_object('visits_dated', n_dated); END IF;
  IF jsonb_array_length(refused) > 0 THEN result := result || jsonb_build_object('refused', refused); END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 5. admin.atlas_expectations (risk 29)

-- 0064's body; an archived VISIT is withdrawn too, reason 'archived' (as an archived patient or client). Same keys.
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

-- ---------------------------------------------------------------- 6. admin.clinical_sync_snapshot (risk 4)

-- 0047's body, plus each visit's own reception date (received_on), which the sync's preview prefers over its order's.
CREATE OR REPLACE FUNCTION admin.clinical_sync_snapshot(p_client_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  WITH c AS (
    SELECT id, name FROM admin.client WHERE id = p_client_id AND archived_at IS NULL
  ), p AS (
    SELECT pa.id, pa.code, pa.status, pa.disease_category, pa.diagnosis, pa.age, pa.sex, pa.hospitalized, pa.care_level, pa.died_in_hospital, pa.days_to_discharge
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

NOTIFY pgrst, 'reload schema';
