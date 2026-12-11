-- The order's link works only on the samples it locked (review of 0091, round 2, H1; leftovers of the campaign
-- "sample sync risks", batch 6, 2026-12-10). 0001-0092 are never edited. Recreated from 0070's body with the same
-- signature (CREATE OR REPLACE keeps the owner and the grants; search_path pg_catalog, admin, pg_temp). No lab data is
-- rewritten. No role, membership, CURRENT_USER, SESSION_USER or SET ROLE is touched. Running it twice is harmless.
--
-- admin.assign_order_visits (0070's body): it locks the order's live samples (FOR NO KEY UPDATE, in id order) as
-- before, keeps their ids, and every later read of the order's samples (the terms, the samples to link, the refusals,
-- the answer) takes those ids instead of reading the order's live samples again. Before, a sample restored while the
-- link was resolving its patients was read again later and linked without having been locked: a shipment holding that
-- sample (FOR SHARE, 0091) and waiting for another sample the link held made a wait cycle, and PostgreSQL aborted one
-- of them (40P01). Now that sample is left as it was, for the next link. A sample added to the order meanwhile, likewise.
--
-- Rollback of this file, back to 0070 (by hand, as the migration owner, in one transaction; then NOTIFY pgrst):
--   -- admin.assign_order_visits: its CREATE OR REPLACE FUNCTION statement in 0070 as it is (with the REVOKE and GRANT
--   -- after it).

-- 0070's body; 0093: the samples locked first are the only ones it reads and writes.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int := 0; n_dated int := 0; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; bad_terms text[] := '{}'; bad_reasons text[] := '{}';
        t_samples uuid[]; t_people uuid[]; one_new_day uuid[]; held uuid[]; grp record; target admin.visit; link record;
        d_visit uuid; d_reason text; why text; created boolean; dated boolean; reused boolean; undone boolean; attempts int;
        g_linked uuid[]; g_refused jsonb; refused jsonb := '[]'; refused_ids uuid[] := '{}'; kept jsonb := '[]';
        v_hint text; v_new_code text; v_constraint text; v_twin text; locked uuid[];
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  -- ASTR10 (0068): FOR NO KEY UPDATE: a merge that copies this order onto its kept tube (a foreign key check, FOR KEY
  -- SHARE) never waits for the link while the link waits for its samples.
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time
  -- ASTR17 (0068): the order's live samples are locked before their terms are read: a correction of a PatientTerm
  -- committed while the link waited is what the link reads. 0093: those samples, and only those, are what the link
  -- reads and writes from here on. A sample restored, or added to the order, after this lock waits for the next link:
  -- the link never waits for a sample that a shipment holds while the shipment waits for one that the link holds.
  locked := ARRAY(SELECT x.id FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL ORDER BY x.id FOR NO KEY UPDATE);

  -- Each term the order's live samples name, once (ignoring case and the ends' spaces): the client's exact stored code
  -- first (as before 0061), else the person its key names (never renamed), else a new one with the canonical spelling
  -- (a term that is not letters and a number keeps its trimmed text, as before). Ambiguous terms stay unlinked; a term
  -- whose new code the table refuses is reported with its samples (ASTR5).
  FOR term IN
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) lower(btrim(x.patient_term)) AS exact, btrim(x.patient_term) AS text
      FROM admin.sample x
     WHERE x.id = ANY(locked) AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  LOOP
    v_new_code := coalesce(admin.person_standard_code(term.text), term.text);
    BEGIN
      resolved := admin.resolve_person(o.client_id, term.text, v_new_code, false, true, true);
    EXCEPTION WHEN unique_violation THEN
      -- 0069 (risk 6): the term differs from a live patient's code only by leading zeros: its samples are refused,
      -- naming the stored code; nothing is created, renamed or merged.
      GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT, v_twin = PG_EXCEPTION_DETAIL;
      IF v_hint IS DISTINCT FROM 'person_zero_variant' THEN RAISE; END IF;
      bad_terms := bad_terms || term.exact;
      bad_reasons := bad_reasons || CASE WHEN nullif(v_twin, '') IS NULL
                                         THEN 'A patient of this client already has this ID up to leading zeros: correct the PatientTerm'
                                         ELSE format('Patient %s is already recorded for this client: write %s in the PatientTerm', v_twin, v_twin) END;
      CONTINUE;
    WHEN check_violation OR not_null_violation OR invalid_parameter_value OR string_data_right_truncation THEN
      bad_terms := bad_terms || term.exact;
      bad_reasons := bad_reasons || CASE WHEN char_length(v_new_code) > 80 THEN 'A patient ID is 80 characters at most'
                                         ELSE 'This patient ID cannot be recorded: correct the PatientTerm' END;
      CONTINUE;
    END;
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
   WHERE x.id = ANY(locked) AND nullif(btrim(x.patient_term), '') IS NOT NULL
     AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     AND coalesce(cur.patient_id, m.patient_id) IS NOT NULL;

  -- ASTR5: the samples of a refused term; ASTR9 (0068): a sample whose term is record-number-like and that keeps the
  -- tube it had (a fixed reason: the term is never repeated). Reported and stored; never linked.
  SELECT coalesce(jsonb_agg(e ORDER BY n), '[]') INTO g_refused FROM (
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code, 'reason', b.reason) AS e, x.sample_number AS n
      FROM admin.sample x JOIN unnest(bad_terms, bad_reasons) AS b(term, reason) ON b.term = lower(btrim(x.patient_term))
     WHERE x.id = ANY(locked) AND NOT (x.id = ANY(t_samples))
    UNION ALL
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code,
                              'reason', 'The PatientTerm looks like a medical record number: correct it on the sample (it keeps its previous tube)'),
           x.sample_number
      FROM admin.sample x
     WHERE x.id = ANY(locked) AND x.visit_id IS NOT NULL AND admin.refuses_patient_code(x.patient_term)) r;
  IF jsonb_array_length(g_refused) > 0 THEN
    refused := refused || (SELECT jsonb_agg(e - 'sample_id') FROM jsonb_array_elements(g_refused) e);
    refused_ids := refused_ids || ARRAY(SELECT (e ->> 'sample_id')::uuid FROM jsonb_array_elements(g_refused) e);
    INSERT INTO admin.sample_link_refusal AS r (client_id, order_id, sample_id, reason, refused_by)
      SELECT o.client_id, o.id, (e ->> 'sample_id')::uuid, e ->> 'reason', auth.uid() FROM jsonb_array_elements(g_refused) e
    ON CONFLICT (sample_id) WHERE cleared_at IS NULL DO UPDATE
       SET order_id = EXCLUDED.order_id, reason = EXCLUDED.reason, refused_by = EXCLUDED.refused_by, refused_at = clock_timestamp()
     WHERE r.sample_id = EXCLUDED.sample_id;
  END IF;

  -- ASTR10 (0068): every patient of the link, then every visit of theirs, in UUID order (admin.lock_atlas_visits' order,
  -- the Atlas marking's and the merge's), before any draw: no visit is locked later in another order.
  PERFORM FROM admin.patient WHERE id = ANY(t_people) ORDER BY id FOR SHARE;
  PERFORM FROM admin.visit WHERE patient_id = ANY(t_people) ORDER BY id FOR UPDATE;

  -- ASTR16, ASTR27 (0068): samples that stay where they are: a donor's sample on a live tube of that donor (each draw of
  -- a donor is its own tube), and an archived patient's sample on one of its tubes (a historical link).
  held := ARRAY(
    SELECT x.id FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id JOIN admin.patient p ON p.id = t.patient_id
      JOIN admin.visit v ON v.id = x.visit_id AND v.patient_id = t.patient_id
     WHERE (admin.is_donor_code(p.code) AND v.archived_at IS NULL) OR p.archived_at IS NOT NULL);
  IF cardinality(held) > 0 THEN
    UPDATE admin.sample_link_refusal SET cleared_at = clock_timestamp() WHERE sample_id = ANY(held) AND cleared_at IS NULL;
  END IF;

  -- The patients with exactly one day this order needs and does not have yet (0066): only their pending tube may be
  -- dated (two new days and one pending tube: which draw it was is not known, so nothing is guessed).
  one_new_day := ARRAY(
    SELECT t.patient_id
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     WHERE NOT EXISTS (SELECT FROM admin.visit v WHERE v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term))
     GROUP BY t.patient_id
    HAVING count(DISTINCT admin.visit_day(x.time_point_term)) = 1);

  -- One draw at a time: a patient and a day; a donor's draw has no day (ASTR6) and is one shipment (ASTR16).
  FOR grp IN
    SELECT t.patient_id, admin.is_donor_code(p.code) AS donor, p.archived_at IS NOT NULL AS archived,
           CASE WHEN admin.is_donor_code(p.code) THEN NULL ELSE admin.visit_day(x.time_point_term) END AS day,
           CASE WHEN admin.is_donor_code(p.code) THEN x.shipment_id END AS shipment,
           array_agg(x.id ORDER BY x.sample_number) AS samples,
           array_agg(x.sample_code ORDER BY x.sample_number) AS codes,
           (array_agg(admin.visit_label(x.time_point_term) ORDER BY x.sample_number))[1] AS label
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
      JOIN admin.patient p ON p.id = t.patient_id
     WHERE NOT (x.id = ANY(held))
     GROUP BY 1, 2, 3, 4, 5
     ORDER BY 1, 4, 5
  LOOP
    created := false; dated := false; reused := false; undone := false; why := NULL;
    g_linked := '{}'; g_refused := '[]';
    IF grp.archived THEN
      -- ASTR27 (0068): an archived patient's tubes take no new sample, and are never dated or created for one.
      SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                          'reason', 'This patient is archived: its tubes take no new sample') ORDER BY s.n)
        INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
    ELSE
    BEGIN -- ASTR4: the visit's dating or creation and its links stand or fall together
      PERFORM FROM admin.patient WHERE id = grp.patient_id FOR SHARE; -- the patient before its visit (0051)
      attempts := 0;
      LOOP
        attempts := attempts + 1;
        IF attempts > 10 THEN
          -- ASTR22 (0068): this draw's samples are refused, never the whole order.
          RAISE EXCEPTION 'The tubes of this patient kept changing while its samples were linked: link again'
            USING HINT = 'admin.assign_order_visits:busy';
        END IF;
        d_visit := NULL; d_reason := NULL;
        IF grp.donor THEN
          -- The live tube of this donor all the draw's samples are already on stays theirs.
          SELECT v.* INTO target FROM admin.visit v
           WHERE v.id = (SELECT CASE WHEN count(DISTINCT x.visit_id) = 1 AND count(x.visit_id) = count(*) THEN min(x.visit_id::text)::uuid END
                           FROM admin.sample x WHERE x.id = ANY(grp.samples))
             AND v.patient_id = grp.patient_id AND v.archived_at IS NULL
           FOR UPDATE;
          EXIT WHEN FOUND;
          SELECT r.visit_id, r.kept_reason INTO d_visit, d_reason FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, NULL) r;
        ELSE
          -- ASTR3: the visit of that day, locked; a visit changed by a concurrent writer is re-read under the lock (and
          -- skipped when it no longer has that day), so the loop resolves the target again.
          SELECT * INTO target FROM admin.visit WHERE patient_id = grp.patient_id AND day = grp.day FOR UPDATE;
          EXIT WHEN FOUND;
          IF grp.patient_id = ANY(one_new_day) THEN
            SELECT r.visit_id, r.kept_reason INTO d_visit, d_reason FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, grp.day) r;
          END IF;
        END IF;
        why := d_reason;
        IF d_visit IS NOT NULL THEN
          -- ASTR3: the pending tube locked, then chosen again under the lock; when it changed, start over.
          SELECT * INTO target FROM admin.visit
           WHERE id = d_visit AND patient_id = grp.patient_id AND day IS NULL AND archived_at IS NULL FOR UPDATE;
          CONTINUE WHEN NOT FOUND;
          CONTINUE WHEN (SELECT r.visit_id FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, grp.day) r) IS DISTINCT FROM target.id;
          IF grp.day IS NOT NULL THEN
            BEGIN
              UPDATE admin.visit SET day = grp.day, label = coalesce(label, grp.label) WHERE id = target.id RETURNING * INTO target;
            EXCEPTION WHEN unique_violation THEN
              -- ASTR22 (0068): another writer gave that day to another tube of the patient meanwhile: that tube is
              -- the draw now; resolve the target again.
              GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
              IF v_constraint IS DISTINCT FROM 'visit_patient_id_day_key' THEN RAISE; END IF;
              CONTINUE;
            END;
            dated := true;
          END IF;
          reused := true;
          EXIT;
        END IF;
        IF grp.donor THEN
          INSERT INTO admin.visit (client_id, patient_id, order_id) VALUES (o.client_id, grp.patient_id, o.id) RETURNING * INTO target;
          created := true;
          EXIT;
        END IF;
        INSERT INTO admin.visit (client_id, patient_id, day, label) VALUES (o.client_id, grp.patient_id, grp.day, grp.label)
          ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO target;
        IF FOUND THEN created := true; EXIT; END IF;
      END LOOP;

      IF target.archived_at IS NOT NULL THEN
        -- The day is held by an archived visit (archived by hand): it takes no sample.
        SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                            'reason', 'This patient''s tube of that day is archived: it takes no sample') ORDER BY s.n)
          INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
      ELSE
        -- 0066 (risk 26): one sample at a time; a link the database refuses leaves that sample where it was.
        FOR link IN
          SELECT x.id, x.sample_code, x.visit_id FROM admin.sample x WHERE x.id = ANY(grp.samples) ORDER BY x.sample_number
        LOOP
          IF link.visit_id IS NOT DISTINCT FROM target.id THEN
            g_linked := g_linked || link.id;
            CONTINUE;
          END IF;
          BEGIN
            UPDATE admin.sample SET visit_id = target.id WHERE id = link.id;
            g_linked := g_linked || link.id;
          EXCEPTION WHEN invalid_parameter_value OR check_violation OR object_not_in_prerequisite_state THEN
            g_refused := g_refused || jsonb_build_array(jsonb_build_object('sample_id', link.id, 'sample_code', link.sample_code,
                                                                           'reason', admin.link_refusal_reason(SQLERRM)));
          END;
        END LOOP;
        IF cardinality(g_linked) = 0 AND (created OR dated) THEN
          RAISE EXCEPTION 'No sample took the tube' USING HINT = 'admin.assign_order_visits:undo';
        END IF;
      END IF;
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
      IF v_hint = 'admin.assign_order_visits:busy' THEN
        g_linked := '{}';
        SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                            'reason', 'The tubes of this patient kept changing while its samples were linked: link again') ORDER BY s.n)
          INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
      ELSIF v_hint IS DISTINCT FROM 'admin.assign_order_visits:undo' THEN
        RAISE;
      END IF;
      -- ASTR4: the tube's dating or creation is undone with the block; the refusals stay reported.
      undone := true; created := false; dated := false;
    END;
    END IF;

    IF created THEN n_visits := n_visits + 1; END IF;
    IF dated THEN n_dated := n_dated + 1; END IF;
    IF why IS NOT NULL AND NOT reused AND NOT undone THEN
      kept := kept || (SELECT jsonb_agg(jsonb_build_object('sample_code', c, 'reason', why)) FROM unnest(grp.codes) AS c);
    END IF;
    IF jsonb_array_length(g_refused) > 0 THEN
      refused := refused || (SELECT jsonb_agg(e - 'sample_id') FROM jsonb_array_elements(g_refused) e);
      refused_ids := refused_ids || ARRAY(SELECT (e ->> 'sample_id')::uuid FROM jsonb_array_elements(g_refused) e);
      -- ASTR9: kept for the lab (one open row per sample) until a later link succeeds.
      INSERT INTO admin.sample_link_refusal AS r (client_id, order_id, sample_id, reason, refused_by)
        SELECT o.client_id, o.id, (e ->> 'sample_id')::uuid, e ->> 'reason', auth.uid() FROM jsonb_array_elements(g_refused) e
      ON CONFLICT (sample_id) WHERE cleared_at IS NULL DO UPDATE
         SET order_id = EXCLUDED.order_id, reason = EXCLUDED.reason, refused_by = EXCLUDED.refused_by, refused_at = clock_timestamp()
       WHERE r.sample_id = EXCLUDED.sample_id;
    END IF;
    IF cardinality(g_linked) > 0 THEN
      UPDATE admin.sample_link_refusal SET cleared_at = clock_timestamp() WHERE sample_id = ANY(g_linked) AND cleared_at IS NULL;
    END IF;
  END LOOP;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', admin.shown_term(x.time_point_term)) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT admin.refuses_patient_code(x.patient_term)
                              AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT (x.id = ANY(refused_ids)) AND (admin.refuses_patient_code(x.patient_term)
                              OR admin.visit_day(x.time_point_term) IS NOT NULL)), '[]')),
    count(*) FILTER (WHERE x.visit_id IS NULL AND admin.refuses_patient_code(x.patient_term))
    INTO result, n_refused
    FROM admin.sample x WHERE x.id = ANY(locked);
  IF n_refused > 0 THEN
    RAISE NOTICE 'Skipped % samples with patient codes that resemble medical record numbers', n_refused;
  END IF;
  -- The keys added since 0061 only when they say something, so an answer without them is 0061's, key for key.
  IF n_dated > 0 THEN result := result || jsonb_build_object('visits_dated', n_dated); END IF;
  IF jsonb_array_length(refused) > 0 THEN result := result || jsonb_build_object('refused', refused); END IF;
  IF jsonb_array_length(kept) > 0 THEN result := result || jsonb_build_object('pending_kept', kept); END IF;
  RETURN result;
END $$;

REVOKE EXECUTE ON FUNCTION admin.assign_order_visits(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION admin.assign_order_visits(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
