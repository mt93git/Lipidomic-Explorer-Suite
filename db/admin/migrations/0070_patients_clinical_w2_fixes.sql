-- W2 fixes, round 1 (campaign "sample sync risks", 2026-12-08): the adversarial review of 0069. 0001-0069 are never edited.
--
-- 1. ASTR28: admin.patient_code_key read a study code as stored (Yale99 kept no hyphen, btrim kept tabs), while the
--    receiver writes letters, a hyphen and the number (admin.person_standard_code, 0061): a legacy Yale99 let Yale-099
--    in. The key is now the code as admin.person_text reads it (JavaScript whitespace, Unicode dashes); a study's code
--    (letters then a number, with an optional space, ".", "_" or "-" between) is "<letters>-<number>" in lower case
--    without the number's leading zeros (Yale99, Yale 099, YALE_99 and Yale-099 are "yale-99"). A code with the kind
--    prefix P, Patient, D or Donor, and anything else (P31D05, a number alone), keeps 0069's key: lower case, the
--    trailing number's leading zeros removed, the separator as stored (P31 "p31", P-031 "p-31"). Those kinds are one
--    person through admin.person_key (0061), which already refuses to create P-09 beside P-9, and 0061 keeps legacy
--    pairs such as P31 beside P-31 or Patient-31 beside P-31 live on purpose: they must not stop this deploy. The
--    unique index is rebuilt with the new key; the deploy stops, naming them, if any client has two live patients with
--    one key (count them first: see the query at the end).
-- 2. ASTR34: a zero-variant refusal never names a stored code that looks like a record number (0050 left such
--    historical rows unvalidated): admin.resolve_person then refuses with the same hint and no DETAIL, and
--    admin.assign_order_visits stores a generic reason.
-- 3. ASTR31: admin.clinical_correction_hold, one row per patient, field and value a correction replaced (a SHA-256 of
--    the value as admin.clinical_clean reads it, in lower case; never the value). admin.apply_clinical_rows (used by the
--    hourly sync and the manual import) reads a held value as an empty cell, so a cleared or changed value never comes
--    back from the same workbook or a later one with the same value; another value from the hospital is filled as
--    before. A correction that sets a value releases the hold on that value (released_at; rows are never deleted).
--    ASTR32: admin.correct_patient_clinical refuses a reason, and admin.clinical_value a text value, that looks like a
--    record number (admin.looks_like_mrn or admin.looks_like_record_number), without quoting it; an old value that looks
--    like one is written to the audit as "hidden: it looks like a record number".
--    ASTR36: admin.clinical_value reads days to discharge as the parser's readCount: an empty value clears, a prefix
--    (day, d) must be followed by the number ("day" or "D" alone is refused, no longer a clear).
-- 4. ASTR33: notification_log rows of kind access_declined carry no address (CHECK: no "@"): the app logs the request's
--    reference and "the requester of AR-nnnn", so the log keeps nothing the 90-day erase of access_request removes.
--    ASTR40: admin.decline_access_request returns {email, full_name, reference} of the request it locked and declined,
--    so the decline email never depends on a separate, paged read of every request.
-- 5. ASTR38: admin.accept_my_invitation(p_token, p_name DEFAULT NULL): an existing account gives its name as
--    admin.accept_invitation does (0069, F10), written only on the membership it has just accepted. The one-argument
--    call keeps working.
-- Running it twice is harmless.

-- ---------------------------------------------------------------- 1. ASTR28: the key as the receiver writes a code

DROP INDEX IF EXISTS admin.patient_client_code_key;

CREATE OR REPLACE FUNCTION admin.patient_code_key(p_code text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN r.m IS NOT NULL AND lower(r.m[1]) NOT IN ('p', 'patient', 'd', 'donor')
              THEN lower(r.m[1]) || '-' || coalesce(nullif(ltrim(r.m[2], '0'), ''), '0')
              ELSE regexp_replace(lower(t.clean), '(^|[^0-9])0+([0-9]+)$', '\1\2') END
    FROM (SELECT admin.person_text(p_code) AS clean) t
   CROSS JOIN LATERAL (SELECT regexp_match(t.clean COLLATE "C", '^([A-Za-z]+)[ ._-]*([0-9]+)$') AS m) r $$;

REVOKE EXECUTE ON FUNCTION admin.patient_code_key(text) FROM PUBLIC, anon, authenticated, service_role;

-- Existing pairs are never renamed or merged here: the lab decides. The deploy stops, naming them.
DO $$
DECLARE groups text;
BEGIN
  SELECT string_agg(format('client %s: %s', client_id, codes), '; ') INTO groups
    FROM (SELECT client_id, string_agg(code, ', ' ORDER BY code) AS codes
            FROM admin.patient WHERE archived_at IS NULL
           GROUP BY client_id, admin.patient_code_key(code) HAVING count(*) > 1) g;
  IF groups IS NOT NULL THEN
    RAISE EXCEPTION '0070: live patients whose codes differ only by separator, case or leading zeros: %. Archive or merge them first.', groups
      USING ERRCODE = '23505';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS patient_client_code_key ON admin.patient (client_id, admin.patient_code_key(code))
  WHERE archived_at IS NULL;

-- ---------------------------------------------------------------- 2. ASTR34: never name a record-number-like code

-- 0069's body, plus (ASTR34): a twin whose stored code looks like a record number (0050 left such historical rows
-- unvalidated) is refused with the same hint and a generic message, without DETAIL: the code is never repeated.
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
-- 0069's body, plus (ASTR34): a zero-variant refusal without a stored code to name (resolve_person gave no DETAIL) is
-- stored and reported with a generic reason.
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

-- ---------------------------------------------------------------- 3. ASTR31, ASTR32, ASTR36: correcting clinical data

-- The values a correction replaced, per patient and field (a digest, never the value); held while released_at is NULL.
-- Internal: no API access. Never deleted (a later correction to that value releases it); not audited itself: each
-- hold comes with its correction's audit_event row.
CREATE TABLE IF NOT EXISTS admin.clinical_correction_hold (
  patient_id   uuid NOT NULL REFERENCES admin.patient,
  field        text NOT NULL CHECK (field IN ('disease_category', 'diagnosis', 'age', 'sex', 'hospitalized', 'care_level', 'died_in_hospital', 'days_to_discharge')),
  value_sha256 text NOT NULL CHECK (value_sha256 ~ '^[0-9a-f]{64}$'),
  held_at      timestamptz NOT NULL DEFAULT now(),
  held_by      uuid REFERENCES auth.users,
  released_at  timestamptz,
  released_by  uuid REFERENCES auth.users,
  PRIMARY KEY (patient_id, field, value_sha256)
);
ALTER TABLE admin.clinical_correction_hold ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.clinical_correction_hold FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS refuse_delete ON admin.clinical_correction_hold;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.clinical_correction_hold FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.clinical_correction_hold;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.clinical_correction_hold FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

-- A field's value (jsonb, as admin.clinical_value returns it) as the hold keeps it; NULL for an empty value.
CREATE OR REPLACE FUNCTION admin.clinical_hold_digest(p_value jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT encode(sha256(convert_to(lower(v), 'UTF8')), 'hex')
    FROM (SELECT admin.clinical_clean(p_value #>> '{}') AS v) x WHERE x.v IS NOT NULL $$;

-- Whether a correction replaced this value of this patient's field (an empty value never is).
CREATE OR REPLACE FUNCTION admin.clinical_held(p_patient uuid, p_field text, p_value jsonb) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT EXISTS (SELECT FROM admin.clinical_correction_hold h
                  WHERE h.patient_id = p_patient AND h.field = p_field AND h.value_sha256 = admin.clinical_hold_digest(p_value)
                    AND h.released_at IS NULL) $$;

-- A value as the audit may keep it: never one that looks like a record number.
CREATE OR REPLACE FUNCTION admin.clinical_audit_value(p_value jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'string'
                   AND (admin.looks_like_mrn(p_value #>> '{}') OR admin.looks_like_record_number(p_value #>> '{}'))
              THEN to_jsonb('hidden: it looks like a record number'::text) ELSE p_value END $$;

-- 0069's body, plus: a text value that looks like a record number is refused (ASTR32); days to discharge needs its
-- number after a prefix (ASTR36).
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
    IF admin.looks_like_mrn(v) OR admin.looks_like_record_number(v) THEN
      RAISE EXCEPTION 'This value looks like a medical record number: it is never stored' USING ERRCODE = '22023';
    END IF;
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
    -- readCount (clinical-sheet.ts): empty clears; the prefix is removed only from a value that has one, and the rest
    -- must be the number ("day" or "D" alone is not a clear).
    IF v IS NULL THEN RETURN 'null'; END IF;
    v := regexp_replace(v, '^(day|d)\s*', '', 'i');
    IF v ~ '^-?\d{1,6}$' THEN
      m := v::int;
      IF m BETWEEN 0 AND 3650 THEN RETURN to_jsonb(m); END IF;
    END IF;
    RAISE EXCEPTION 'The days to discharge must be a whole number from 0 to 3650' USING ERRCODE = '22023';
  END IF;
  RAISE EXCEPTION 'Only a clinical field can be corrected here' USING ERRCODE = '22023';
END $$;

-- 0069's body, plus: the reason is never record-number-like (ASTR32), nor the old value as audited; the value
-- replaced is held against later workbook fills and the value set is released (ASTR31).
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
  IF v_old <> 'null' THEN
    INSERT INTO admin.clinical_correction_hold AS h (patient_id, field, value_sha256, held_by)
    VALUES (p.id, p_field, admin.clinical_hold_digest(v_old), auth.uid())
    ON CONFLICT (patient_id, field, value_sha256) DO UPDATE
       SET held_at = now(), held_by = EXCLUDED.held_by, released_at = NULL, released_by = NULL
     WHERE h.patient_id = EXCLUDED.patient_id AND h.field = EXCLUDED.field AND h.value_sha256 = EXCLUDED.value_sha256;
  END IF;
  IF v_new <> 'null' THEN
    UPDATE admin.clinical_correction_hold SET released_at = now(), released_by = auth.uid()
     WHERE patient_id = p.id AND field = p_field AND value_sha256 = admin.clinical_hold_digest(v_new) AND released_at IS NULL;
  END IF;
  v_old := admin.clinical_audit_value(v_old);
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), p.client_id, 'clinical_correction', p.id, 'UPDATE',
          jsonb_build_object('field', p_field, 'value', v_old), jsonb_build_object('field', p_field, 'value', v_new, 'reason', v_reason));
  RETURN jsonb_build_object('patient_id', p.id, 'field', p_field, 'old', v_old, 'new', v_new, 'status', v_status);
END $$;

REVOKE EXECUTE ON FUNCTION admin.clinical_hold_digest(jsonb), admin.clinical_held(uuid, text, jsonb), admin.clinical_audit_value(jsonb),
  admin.clinical_value(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.correct_patient_clinical(uuid, text, text, text) TO authenticated;

-- 0062's body, plus (ASTR31): a held value is read as an empty cell.
CREATE OR REPLACE FUNCTION admin.apply_clinical_rows(p_client_id uuid, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit; patients uuid[];
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  patients := ARRAY(
    SELECT id FROM admin.patient
     WHERE client_id = p_client_id AND archived_at IS NULL
       AND lower(code) IN (SELECT lower(btrim(value ->> 'patient')) FROM jsonb_array_elements(p_rows))
     ORDER BY id FOR NO KEY UPDATE
  );
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO p FROM admin.patient
     WHERE id = ANY(patients) AND client_id = p_client_id
       AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL;
    IF NOT FOUND THEN n_unknown := n_unknown + 1; CONTINUE; END IF;

    v_disease := nullif(btrim(r ->> 'disease_category'), '');
    v_diagnosis := nullif(btrim(r ->> 'diagnosis'), '');
    v_age := CASE WHEN jsonb_typeof(r -> 'age') = 'number' THEN least((r ->> 'age')::numeric, 90)::int END;
    v_sex := CASE WHEN r ->> 'sex' IN ('female', 'male', 'other') THEN r ->> 'sex' END;
    v_hosp := CASE WHEN jsonb_typeof(r -> 'hospitalized') = 'boolean' THEN (r ->> 'hospitalized')::boolean END;
    v_care := nullif(btrim(r ->> 'care_level'), '');
    v_died := CASE WHEN jsonb_typeof(r -> 'died_in_hospital') = 'boolean' THEN (r ->> 'died_in_hospital')::boolean END;
    v_dtd := CASE WHEN jsonb_typeof(r -> 'days_to_discharge') = 'number' THEN (r ->> 'days_to_discharge')::int END;
    -- 0070 (ASTR31): a value a lab Owner or Admin corrected away (admin.clinical_correction_hold) is never filled
    -- again by a workbook, this one or a later one: read as if the cell were empty (no fill, no conflict).
    IF admin.clinical_held(p.id, 'disease_category', to_jsonb(v_disease)) THEN v_disease := NULL; END IF;
    IF admin.clinical_held(p.id, 'diagnosis', to_jsonb(v_diagnosis)) THEN v_diagnosis := NULL; END IF;
    IF admin.clinical_held(p.id, 'age', to_jsonb(v_age)) THEN v_age := NULL; END IF;
    IF admin.clinical_held(p.id, 'sex', to_jsonb(v_sex)) THEN v_sex := NULL; END IF;
    IF admin.clinical_held(p.id, 'hospitalized', to_jsonb(v_hosp)) THEN v_hosp := NULL; END IF;
    IF admin.clinical_held(p.id, 'care_level', to_jsonb(v_care)) THEN v_care := NULL; END IF;
    IF admin.clinical_held(p.id, 'died_in_hospital', to_jsonb(v_died)) THEN v_died := NULL; END IF;
    IF admin.clinical_held(p.id, 'days_to_discharge', to_jsonb(v_dtd)) THEN v_dtd := NULL; END IF;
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
    -- 0062: nunca la visita de un donante (no tiene curso clínico, su tubo no tiene día): sus filas se ignoran, como
    -- las descarta la app (clinical-import.ts).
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

-- ---------------------------------------------------------------- 4. ASTR33, ASTR40: the decline email

-- The decline email's log row names the request (reference) and an anonymous recipient, never an address.
ALTER TABLE admin.notification_log DROP CONSTRAINT IF EXISTS notification_log_declined_anonymous;
ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_declined_anonymous
  CHECK (kind <> 'access_declined' OR strpos(email, '@') = 0);

-- 0020's body, returning who to answer from the row it locked: {email, full_name, reference}.
DROP FUNCTION IF EXISTS admin.decline_access_request(uuid, text);
CREATE FUNCTION admin.decline_access_request(p_request_id uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  r admin.access_request;
  v_reason text := nullif(btrim(p_reason), '');
BEGIN
  PERFORM admin.require_access_manager();
  PERFORM admin.erase_expired_access_requests();
  IF v_reason IS NULL OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Declining a request needs a reason (500 characters at most); only the lab reads it' USING ERRCODE = '22023';
  END IF;
  r := admin.lock_pending_access_request(p_request_id);
  UPDATE admin.access_request SET status = 'declined', decided_at = now(), decided_by = auth.uid(), decline_reason = v_reason
   WHERE id = r.id;
  RETURN jsonb_build_object('email', r.email, 'full_name', r.full_name, 'reference', admin.access_request_reference(r.number));
END $$;

REVOKE EXECUTE ON FUNCTION admin.decline_access_request(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.decline_access_request(uuid, text) TO authenticated;

-- ---------------------------------------------------------------- 5. ASTR38: an existing account's name

-- 0015's body, plus p_name as admin.accept_invitation (0069) reads it, on the membership auth.uid() has just accepted.
DROP FUNCTION IF EXISTS admin.accept_my_invitation(text);
CREATE OR REPLACE FUNCTION admin.accept_my_invitation(p_token text, p_name text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE i admin.invitation; v_name text := admin.clinical_clean(p_name);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to accept this invitation' USING ERRCODE = '42501'; END IF;
  IF p_name IS NOT NULL AND (v_name IS NULL OR char_length(v_name) > 120) THEN
    RAISE EXCEPTION 'Write your name (120 characters at most)' USING ERRCODE = '22023';
  END IF;
  PERFORM admin.join_invitation(p_token, auth.uid());
  IF v_name IS NULL THEN RETURN; END IF;
  SELECT * INTO i FROM admin.invitation WHERE token_sha256 = admin.token_digest(p_token);
  IF i.lab_role IS NOT NULL THEN
    UPDATE admin.lab_staff SET display_name = v_name WHERE user_id = auth.uid();
  ELSE
    UPDATE admin.client_member SET display_name = v_name WHERE client_id = i.client_id AND user_id = auth.uid();
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.accept_my_invitation(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.accept_my_invitation(text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- before deploying (read only)
-- The live patients 1 would refuse (the deploy stops on them): run on staging and production first; expect no rows.
--   SELECT client_id, string_agg(code, ', ' ORDER BY code) FROM admin.patient WHERE archived_at IS NULL
--    GROUP BY client_id,
--             CASE WHEN admin.person_text(code) COLLATE "C" ~ '^[A-Za-z]+[ ._-]*[0-9]+$'
--                       AND lower((regexp_match(admin.person_text(code) COLLATE "C", '^([A-Za-z]+)'))[1]) NOT IN ('p', 'patient', 'd', 'donor')
--                  THEN lower((regexp_match(admin.person_text(code) COLLATE "C", '^([A-Za-z]+)[ ._-]*([0-9]+)$'))[1]) || '-'
--                       || coalesce(nullif(ltrim((regexp_match(admin.person_text(code) COLLATE "C", '^([A-Za-z]+)[ ._-]*([0-9]+)$'))[2], '0'), ''), '0')
--                  ELSE regexp_replace(lower(admin.person_text(code)), '(^|[^0-9])0+([0-9]+)$', '\1\2') END
--   HAVING count(*) > 1;

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- BEGIN;
--   DROP INDEX IF EXISTS admin.patient_client_code_key;
--   -- patient_code_key: 0069's body; then CREATE UNIQUE INDEX patient_client_code_key as in 0069.
--   -- resolve_person, assign_order_visits, clinical_value, correct_patient_clinical: 0069's bodies;
--   -- apply_clinical_rows: 0062's body (CREATE OR REPLACE each; grants as there).
--   DROP FUNCTION admin.clinical_held(uuid, text, jsonb), admin.clinical_hold_digest(jsonb), admin.clinical_audit_value(jsonb);
--   DROP TABLE admin.clinical_correction_hold;
--   ALTER TABLE admin.notification_log DROP CONSTRAINT notification_log_declined_anonymous;
--   DROP FUNCTION admin.decline_access_request(uuid, text);  -- then 0020's (RETURNS void) and its grant to authenticated
--   DROP FUNCTION admin.accept_my_invitation(text, text);    -- then 0015's one-argument body and its grant to authenticated
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
