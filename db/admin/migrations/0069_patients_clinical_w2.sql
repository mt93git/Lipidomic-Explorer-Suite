-- Patients and clinical data (campaign "sample sync risks", batch W2, 2026-12-08). 0001-0068 are never edited.
--
-- 1. Risk 6: one live patient per code up to the leading zeros of its number. A study's prefix keeps its number as
--    written (0061), while uniqueness was lower(code) (0047), so Yale-99 and Yale-099 could become two people of one
--    client, and the workbook matcher then refuses to guess between them. admin.patient_code_key(code): the code in lower
--    case, trimmed, with the leading zeros of its trailing number removed (Yale-099 and yale-99 are "yale-99"; Yale-100
--    stays "yale-100"). A UNIQUE index per client on the live patients' key makes the database refuse a second one;
--    admin.resolve_person (0061's body) refuses to create one first, with SQLSTATE 23505, HINT person_zero_variant and
--    the stored code in DETAIL, so admin.receive_tube (0068, unchanged: it calls resolve_person) answers with an error
--    naming it, and admin.assign_order_visits (0068's body) refuses that term's samples with a reason naming it (stored
--    in sample_link_refusal, as ASTR5's refused terms). Existing patients are never renamed or merged: the migration
--    stops, naming the groups, if any client already has two such live patients (none on 2026-12-08: production 49 live
--    patients, staging 9). Archived patients are outside the index, as before.
-- 2. Risk 12: admin.correct_patient_clinical(p_patient, p_field, p_value, p_reason), lab Owner and Admin only. The
--    fields are the ones the sync fills (disease_category, diagnosis, age, sex, hospitalized, care_level,
--    died_in_hospital, days_to_discharge); the value is read as the workbook parser reads a cell (clinical-sheet.ts:
--    readText, readAge, readSex, readCareLevel, readYesNo, readCount) and an empty value clears the field. One audit row
--    (entity clinical_correction) with the old value, the new one and the reason, beside the patient's own zz_audit row;
--    the patient's status is recomputed both ways (a cleared required field sends it back to pending_clinical).
--    Serialised with the client's clinical applies (admin.clinical_client's lock).
-- 3. Risk 14: the sync's last good read (client_clinical_sync.checked_at) was stamped by admin.note_clinical_sync before
--    anything was applied, so a failed apply read "no change". note_clinical_sync now only ends a refused session
--    (refused_since = NULL, as before); admin.sync_clinical_workbook (0053's body) stamps checked_at with now() when it
--    succeeds (the same instant as applied_at), and the new admin.note_clinical_sync_ok(p_client_id) (service role) stamps
--    a read that needed no apply. A failed run stamps nothing, so the page can warn when the last good read is old.
--    Risk 23: client_clinical_sync.rows_truncated, set by admin.note_clinical_sync_rows (service role) after each read:
--    the reader stopped at its row limit, which the page's status line then says.
-- 4. Risk 34: notification_log kind access_declined (the email to a declined access requester), logged without a user
--    like invitation (no account yet). Like the account emails (0029) it has no notification rule or preference row.
-- 5. F10: admin.accept_invitation(p_token, p_user_id, p_name DEFAULT NULL) writes the name the invited person gave
--    (trimmed, spaces collapsed, 1 to 120 characters) on their new client_member or lab_staff row, after 0023's trigger
--    named a client member from the access request or the email. The two-argument call keeps working (p_name NULL:
--    as before). Service role only, as 0015.
-- Running it twice is harmless.

-- ---------------------------------------------------------------- 1. risk 6: the code key and its unique index

CREATE OR REPLACE FUNCTION admin.patient_code_key(p_code text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT regexp_replace(lower(btrim(p_code)), '(^|[^0-9])0+([0-9]+)$', '\1\2') $$;

-- Existing pairs are never renamed or merged here: the lab decides. The deploy stops, naming them.
DO $$
DECLARE groups text;
BEGIN
  SELECT string_agg(format('client %s: %s', client_id, codes), '; ') INTO groups
    FROM (SELECT client_id, string_agg(code, ', ' ORDER BY code) AS codes
            FROM admin.patient WHERE archived_at IS NULL
           GROUP BY client_id, admin.patient_code_key(code) HAVING count(*) > 1) g;
  IF groups IS NOT NULL THEN
    RAISE EXCEPTION '0069: live patients whose codes differ only by leading zeros: %. Archive or merge them first.', groups
      USING ERRCODE = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS patient_client_code_key ON admin.patient (client_id, admin.patient_code_key(code))
  WHERE archived_at IS NULL;

REVOKE EXECUTE ON FUNCTION admin.patient_code_key(text) FROM PUBLIC, anon, authenticated, service_role;

-- 0061's body, plus: a new code that is a live patient's code up to leading zeros is refused (person_zero_variant).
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
    IF bare IS NOT NULL THEN
      person_id := bare; outcome := 'bare_number';
    ELSE
      -- 0069 (risk 6): a live patient of the client whose code differs only by case or by the leading zeros of its
      -- number (Yale-99 beside Yale-099) is that person: refused, naming the stored code (DETAIL), never guessed.
      SELECT p.code INTO twin FROM admin.patient p
       WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.patient_code_key(p.code) = admin.patient_code_key(p_new_code)
       ORDER BY p.created_at, p.id LIMIT 1;
      IF twin IS NOT NULL THEN
        RAISE EXCEPTION 'Patient % is already recorded for this client (% differs only by leading zeros): use %. Nothing was recorded.', twin, p_new_code, twin
          USING ERRCODE = '23505', HINT = 'person_zero_variant', DETAIL = twin;
      END IF;
      INSERT INTO admin.patient (client_id, code) VALUES (p_client_id, p_new_code) RETURNING id INTO person_id;
      outcome := 'created';
    END IF;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.resolve_person(uuid, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 0068's body, plus: a term refused by resolve_person as person_zero_variant refuses its samples, naming the stored code.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int := 0; n_dated int := 0; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; bad_terms text[] := '{}'; bad_reasons text[] := '{}';
        t_samples uuid[]; t_people uuid[]; one_new_day uuid[]; held uuid[]; grp record; target admin.visit; link record;
        d_visit uuid; d_reason text; why text; created boolean; dated boolean; reused boolean; undone boolean; attempts int;
        g_linked uuid[]; g_refused jsonb; refused jsonb := '[]'; refused_ids uuid[] := '{}'; kept jsonb := '[]';
        v_hint text; v_new_code text; v_constraint text; v_twin text;
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  -- ASTR10 (0068): FOR NO KEY UPDATE: a merge that copies this order onto its kept tube (a foreign key check, FOR KEY
  -- SHARE) never waits for the link while the link waits for its samples.
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time
  -- ASTR17 (0068): the order's live samples are locked before their terms are read: a correction of a PatientTerm
  -- committed while the link waited is what the link reads.
  PERFORM FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL ORDER BY x.id FOR NO KEY UPDATE;

  -- Each term the order's live samples name, once (ignoring case and the ends' spaces): the client's exact stored code
  -- first (as before 0061), else the person its key names (never renamed), else a new one with the canonical spelling
  -- (a term that is not letters and a number keeps its trimmed text, as before). Ambiguous terms stay unlinked; a term
  -- whose new code the table refuses is reported with its samples (ASTR5).
  FOR term IN
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) lower(btrim(x.patient_term)) AS exact, btrim(x.patient_term) AS text
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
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
      bad_reasons := bad_reasons || format('Patient %s is already recorded for this client: write %s in the PatientTerm', v_twin, v_twin);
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
   WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
     AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     AND coalesce(cur.patient_id, m.patient_id) IS NOT NULL;

  -- ASTR5: the samples of a refused term; ASTR9 (0068): a sample whose term is record-number-like and that keeps the
  -- tube it had (a fixed reason: the term is never repeated). Reported and stored; never linked.
  SELECT coalesce(jsonb_agg(e ORDER BY n), '[]') INTO g_refused FROM (
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code, 'reason', b.reason) AS e, x.sample_number AS n
      FROM admin.sample x JOIN unnest(bad_terms, bad_reasons) AS b(term, reason) ON b.term = lower(btrim(x.patient_term))
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND NOT (x.id = ANY(t_samples))
    UNION ALL
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code,
                              'reason', 'The PatientTerm looks like a medical record number: correct it on the sample (it keeps its previous tube)'),
           x.sample_number
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND x.visit_id IS NOT NULL AND admin.refuses_patient_code(x.patient_term)) r;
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
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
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

-- ---------------------------------------------------------------- 2. risk 12: correcting a stored clinical value

-- A cell's text as clinical-sheet.ts's clean(): every run of spaces one space, trimmed; NULL when empty.
CREATE OR REPLACE FUNCTION admin.clinical_clean(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT nullif(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), '') $$;

-- The value of one field as the workbook parser reads it (jsonb null: cleared), or a 22023 error in words.
CREATE OR REPLACE FUNCTION admin.clinical_value(p_field text, p_value text) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v text := admin.clinical_clean(p_value); l text := lower(admin.clinical_clean(p_value)); n numeric; m int;
BEGIN
  IF p_field IN ('disease_category', 'diagnosis', 'care_level') THEN
    IF v IS NULL THEN RETURN 'null'; END IF;
    IF p_field = 'care_level' AND v IN ('0', '1', '2') THEN
      RETURN to_jsonb(CASE v WHEN '0' THEN 'Not admitted' WHEN '1' THEN 'Floor' ELSE 'Above floor' END);
    END IF;
    m := CASE p_field WHEN 'care_level' THEN 80 ELSE 120 END;
    IF admin.looks_like_date(v) THEN RAISE EXCEPTION 'This value looks like a date: dates are never stored' USING ERRCODE = '22023'; END IF;
    IF char_length(v) > m THEN RAISE EXCEPTION 'This value is longer than % characters', m USING ERRCODE = '22023'; END IF;
    RETURN to_jsonb(v);
  ELSIF p_field = 'age' THEN
    IF v IS NULL THEN RETURN 'null'; END IF;
    IF v ~ '^(>\s*89|90\s*\+|≥\s*90)$' THEN RETURN '90'; END IF;
    IF v !~ '^\d{1,3}(\.\d+)?$' THEN RAISE EXCEPTION 'The age must be a number of years' USING ERRCODE = '22023'; END IF;
    n := v::numeric;
    IF n >= 130 THEN RAISE EXCEPTION 'The age must be a number of years' USING ERRCODE = '22023'; END IF;
    RETURN to_jsonb(least(floor(n), 90)::int);
  ELSIF p_field = 'sex' THEN
    IF l IS NULL OR l IN ('unknown', 'u', 'not recorded', 'na', 'n/a') THEN RETURN 'null'; END IF;
    IF l IN ('f', 'female', 'woman') THEN RETURN '"female"'; END IF;
    IF l IN ('m', 'male', 'man') THEN RETURN '"male"'; END IF;
    IF l IN ('other', 'o', 'x', 'intersex') THEN RETURN '"other"'; END IF;
    RAISE EXCEPTION 'The sex must be female, male or other' USING ERRCODE = '22023';
  ELSIF p_field IN ('hospitalized', 'died_in_hospital') THEN
    IF l IS NULL OR l IN ('unknown', 'na', 'n/a') THEN RETURN 'null'; END IF;
    IF l IN ('yes', 'y', 'true', '1') THEN RETURN 'true'; END IF;
    IF l IN ('no', 'n', 'false', '0') THEN RETURN 'false'; END IF;
    RAISE EXCEPTION 'The answer must be yes or no' USING ERRCODE = '22023';
  ELSIF p_field = 'days_to_discharge' THEN
    v := btrim(regexp_replace(coalesce(v, ''), '^(day|d)\s*', '', 'i'));
    IF v = '' THEN RETURN 'null'; END IF;
    IF v ~ '^-?\d{1,6}$' THEN
      m := v::int;
      IF m BETWEEN 0 AND 3650 THEN RETURN to_jsonb(m); END IF;
    END IF;
    RAISE EXCEPTION 'The days to discharge must be a whole number from 0 to 3650' USING ERRCODE = '22023';
  END IF;
  RAISE EXCEPTION 'Only a clinical field can be corrected here' USING ERRCODE = '22023';
END $$;

-- Lab Owner or Admin. Returns {patient_id, field, old, new, status}.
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
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), p.client_id, 'clinical_correction', p.id, 'UPDATE',
          jsonb_build_object('field', p_field, 'value', v_old), jsonb_build_object('field', p_field, 'value', v_new, 'reason', v_reason));
  RETURN jsonb_build_object('patient_id', p.id, 'field', p_field, 'old', v_old, 'new', v_new, 'status', v_status);
END $$;

REVOKE EXECUTE ON FUNCTION admin.clinical_clean(text), admin.clinical_value(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) TO authenticated;

-- ---------------------------------------------------------------- 3. risk 14: the last good read

-- The client's last good read, now (internal: the definer functions below).
CREATE OR REPLACE FUNCTION admin.stamp_clinical_read(p_client_id uuid) RETURNS void
  LANGUAGE sql SET search_path = pg_catalog, admin AS $$
  INSERT INTO admin.client_clinical_sync AS x (client_id, checked_at) VALUES (p_client_id, now())
  ON CONFLICT (client_id) DO UPDATE SET checked_at = now() WHERE x.client_id = EXCLUDED.client_id $$;

-- A read of the workbook (the browser's session works): ends a refused session; true when the hash is not the last
-- applied one. 0047's body without its checked_at stamp: the read is good only once it was applied or needed nothing.
CREATE OR REPLACE FUNCTION admin.note_clinical_sync(p_client_id uuid, p_sha256 text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  INSERT INTO admin.client_clinical_sync AS x (client_id) VALUES (c.id)
  ON CONFLICT (client_id) DO UPDATE SET refused_since = NULL WHERE x.client_id = EXCLUDED.client_id AND x.refused_since IS NOT NULL;
  RETURN admin.last_clinical_sha(c.id) IS DISTINCT FROM p_sha256;
END $$;

-- Risk 23: whether the last read of the workbook stopped at the reader's row limit (the app reads 5000 rows of a sheet):
-- the page's status line says so until a read that was not cut.
ALTER TABLE admin.client_clinical_sync ADD COLUMN IF NOT EXISTS rows_truncated boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION admin.note_clinical_sync_rows(p_client_id uuid, p_truncated boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  IF p_truncated IS NULL THEN RAISE EXCEPTION 'Say whether the read stopped at the row limit' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  INSERT INTO admin.client_clinical_sync AS x (client_id, rows_truncated) VALUES (c.id, p_truncated)
  ON CONFLICT (client_id) DO UPDATE SET rows_truncated = p_truncated WHERE x.client_id = EXCLUDED.client_id;
END $$;

-- A good read that needed no apply (the same workbook, nothing to fill): stamps the last good read.
CREATE OR REPLACE FUNCTION admin.note_clinical_sync_ok(p_client_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client;
BEGIN
  c := admin.sync_client(p_client_id);
  PERFORM admin.stamp_clinical_read(c.id);
END $$;

-- 0053's body, plus: every answer it gives stamps the last good read (an error stamps nothing: one transaction).
CREATE OR REPLACE FUNCTION admin.sync_clinical_workbook(p_client_id uuid, p_rows jsonb, p_sha256 text, p_force boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; result jsonb; open_ids uuid[]; completed jsonb; same boolean;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  same := admin.last_clinical_sha(c.id) IS NOT DISTINCT FROM p_sha256;
  IF same AND NOT coalesce(p_force, false) THEN
    PERFORM admin.stamp_clinical_read(c.id);
    RETURN jsonb_build_object('unchanged', true);
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO open_ids FROM admin.patient WHERE client_id = c.id AND status <> 'complete' AND archived_at IS NULL;
  result := admin.apply_clinical_rows(c.id, p_rows);
  SELECT coalesce(jsonb_agg(code ORDER BY code), '[]') INTO completed FROM admin.patient WHERE id = ANY (open_ids) AND status = 'complete';
  -- The same workbook applied again that filled nothing: as if it had not been asked.
  IF same AND (result ->> 'patients_updated')::int = 0 AND (result ->> 'visits_dated')::int = 0 AND (result ->> 'times_set')::int = 0
     AND jsonb_array_length(completed) = 0 THEN
    PERFORM admin.stamp_clinical_read(c.id);
    RETURN jsonb_build_object('unchanged', true);
  END IF;
  INSERT INTO admin.clinical_workbook AS w (client_id, sha256, applied_at, applied_by) VALUES (c.id, p_sha256, now(), NULL)
  ON CONFLICT (client_id, sha256) WHERE study_id IS NULL DO UPDATE SET applied_at = now(), applied_by = NULL;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (NULL, c.id, 'workbook_sync', c.id, 'INSERT', NULL, jsonb_build_object('by', 'workbook-sync', 'sha256', p_sha256) || result);
  PERFORM admin.stamp_clinical_read(c.id); -- now(): the same instant as applied_at, so the page says "changes applied"
  RETURN jsonb_build_object('unchanged', false, 'completed', completed) || result;
END $$;

REVOKE EXECUTE ON FUNCTION admin.stamp_clinical_read(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION admin.note_clinical_sync(uuid, text), admin.note_clinical_sync_ok(uuid), admin.note_clinical_sync_rows(uuid, boolean),
  admin.sync_clinical_workbook(uuid, jsonb, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.note_clinical_sync(uuid, text), admin.note_clinical_sync_ok(uuid), admin.note_clinical_sync_rows(uuid, boolean),
  admin.sync_clinical_workbook(uuid, jsonb, text, boolean) TO service_role;

-- ---------------------------------------------------------------- 4. risk 34: the decline email's kind

ALTER TABLE admin.notification_log DROP CONSTRAINT IF EXISTS notification_log_kind_check;
ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested', 'invitation', 'activation',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed', 'access_declined'));
ALTER TABLE admin.notification_log DROP CONSTRAINT IF EXISTS notification_log_user_check;
ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_user_check
  CHECK ((user_id IS NULL) = (kind IN ('invitation', 'access_declined')));

-- ---------------------------------------------------------------- 5. F10: the invited person's name

DROP FUNCTION IF EXISTS admin.accept_invitation(text, uuid);
CREATE OR REPLACE FUNCTION admin.accept_invitation(p_token text, p_user_id uuid, p_name text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE i admin.invitation; v_name text := admin.clinical_clean(p_name);
BEGIN
  IF p_name IS NOT NULL AND (v_name IS NULL OR char_length(v_name) > 120) THEN
    RAISE EXCEPTION 'Write your name (120 characters at most)' USING ERRCODE = '22023';
  END IF;
  PERFORM admin.join_invitation(p_token, p_user_id);
  IF v_name IS NULL THEN RETURN; END IF;
  SELECT * INTO i FROM admin.invitation WHERE token_sha256 = admin.token_digest(p_token);
  IF i.lab_role IS NOT NULL THEN
    UPDATE admin.lab_staff SET display_name = v_name WHERE user_id = p_user_id;
  ELSE
    UPDATE admin.client_member SET display_name = v_name WHERE client_id = i.client_id AND user_id = p_user_id;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.accept_invitation(text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.accept_invitation(text, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- BEGIN;
--   DROP INDEX IF EXISTS admin.patient_client_code_key;
--   -- resolve_person: 0061's body; assign_order_visits: 0068's body; sync_clinical_workbook: 0053's body;
--   -- note_clinical_sync: 0047's body (CREATE OR REPLACE each; grants as there).
--   DROP FUNCTION IF EXISTS admin.correct_patient_clinical(uuid, text, text, text), admin.clinical_value(text, text),
--     admin.note_clinical_sync_ok(uuid), admin.note_clinical_sync_rows(uuid, boolean), admin.stamp_clinical_read(uuid), admin.patient_code_key(text);
--   ALTER TABLE admin.client_clinical_sync DROP COLUMN rows_truncated;
--   -- clinical_clean is used by accept_invitation: drop it after accept_invitation is restored.
--   ALTER TABLE admin.notification_log DROP CONSTRAINT notification_log_user_check;  -- only once no access_declined row
--   ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_user_check CHECK ((user_id IS NULL) = (kind = 'invitation'));
--   ALTER TABLE admin.notification_log DROP CONSTRAINT notification_log_kind_check;  -- 0045's list
--   ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_kind_check
--     CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested', 'invitation', 'activation',
--                     'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed'));
--   DROP FUNCTION admin.accept_invitation(text, uuid, text);
--   CREATE FUNCTION admin.accept_invitation(p_token text, p_user_id uuid) RETURNS void
--     LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $f$ BEGIN PERFORM admin.join_invitation(p_token, p_user_id); END $f$;
--   REVOKE EXECUTE ON FUNCTION admin.accept_invitation(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION admin.accept_invitation(text, uuid) TO service_role;
--   DROP FUNCTION admin.clinical_clean(text);
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
