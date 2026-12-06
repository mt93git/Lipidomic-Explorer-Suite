-- Publication checks before a client release (2026-12-05; deferred items of docs/admin/nexo-client-enable-checklist.md:
-- Review 5, Review 7, Review 9 and Quick check 5). 0001-0058 are never edited; functions they created are replaced here
-- (CREATE OR REPLACE, same signatures and grants), except admin.record_checked_workbook, which takes one more argument
-- (its seven-argument form is dropped so no caller skips the recheck; the Admin server, its only caller, changes with
-- it). Replay-safe: applied twice it changes nothing (IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS, guarded
-- constraint). Nothing lab staff do today changes: intake, shipments, the clinical sync, the Atlas bridge, building,
-- signing and releasing pseudonymised versions, publishing studies and order files not tied to a dataset version.
--
-- 1. Review 5: a dataset version built before 0058 (admin.dataset_privacy false or no row) is never signed or released:
--    admin.sign_dataset and both forms of admin.release_dataset refuse it before anything changes, telling staff to
--    build a new version (the release notification is sent by the app only after release_dataset returns). Review 1
--    follow-up: nor a version whose files the Admin server attested before the current identifier check
--    (admin.checked_workbook.identifier_scan, new here: null for every attestation recorded before 0059; 1 for 0059's
--    scan of every client-readable cell for the client's patient codes and patient terms, frontends/admin
--    src/lib/identifier-check.ts, set by admin.record_checked_workbook below).
-- 2. Review 7: one person, one pseudonym. admin.assign_client_pseudonyms keeps its signature; a patient may now be given
--    more than once: its first entry carries its code's person key (as in 0058), every further entry the person key of
--    one of its samples' own patient terms (the sample has a visit of that patient). Such a term already numbered for the
--    client gives a new patient its number; a term numbered apart from the patient's own number, or held by another
--    patient, refuses the whole call (nothing is numbered or linked) with the lab's message. Inside one call, a sample's
--    own term numbered nowhere yet is recorded against its patient's number before any term-only entry is numbered, so
--    a visit-linked sample and an unlinked sample written as the same term share one number; a term on samples of two
--    patients, or one the patient's number cannot take (it already carries another key) while the call also numbers it
--    on its own, refuses the whole call. A caller giving each patient once gets exactly 0058's answer.
-- 3. Quick check 5: admin.record_checked_workbook (the server's attestation, service role only) takes the pseudonyms the
--    workbook uses and refuses, at that moment, any that one of the client's patient codes or patient terms spells
--    (admin.pseudonym_number_in), with the lab's message (frontends/admin src/lib/pseudonym.ts collisionProblem). It
--    records the current identifier scan (1) with the attestation.
-- 4. Review 9a: a client member reads admin.signature rows only of its client's released, superseded or withdrawn
--    versions built with pseudonyms (the client branch of 0058's dataset_read); nobody with the API role reads the free-
--    text columns note and archived_reason (the retraction reason; column privilege); lab staff read both through
--    admin.signature_notes.
-- 5. Review 9b: a lab file attached to a dataset version (admin.deliverable.dataset_id) reaches the client only once a lab
--    writer confirmed "I checked this file carries no patient codes or patient names/terms used by the client"
--    (confirmed_by / confirmed_at, set once by admin.confirm_deliverable).
--    A deliverable linked to no version keeps 0021's rule exactly.

-- ---------------------------------------------------------------- 1. no signing or release of a version without pseudonyms

-- Review 1 follow-up: the identifier scan the Admin server ran before it attested a workbook. Null: an attestation
-- recorded before 0059 (0058 checked the FullName and pseudonym collisions only); 1: 0059's scan of every
-- client-readable cell (frontends/admin src/lib/identifier-check.ts). Set once, with the row (checked_workbook is frozen).
ALTER TABLE admin.checked_workbook ADD COLUMN IF NOT EXISTS identifier_scan smallint CHECK (identifier_scan >= 1);

-- The refusal both functions raise (a version stored before 0058, or with no privacy row; or, Review 1 follow-up, whose
-- files were attested before the current identifier check: no attestation of this order, version and workbook digest
-- with identifier_scan).
CREATE OR REPLACE FUNCTION admin.refuse_unpseudonymised(d admin.dataset) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NOT admin.is_pseudonymised_version(d.id) THEN
    RAISE EXCEPTION 'dataset v% was built before client pseudonyms: its workbook carries patient terms and the client would see nothing. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.identifier_scan IS NOT NULL) THEN
    RAISE EXCEPTION 'dataset v% was checked before the current identifier check (every client-readable cell for the client''s patient codes and patient terms). Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_unpseudonymised(admin.dataset) FROM PUBLIC, anon, authenticated, service_role;

-- 0006's function, plus the refusal above before the signature is written.
CREATE OR REPLACE FUNCTION admin.sign_dataset(p_dataset_id uuid, p_role text, p_note text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  d admin.dataset;
  sid uuid;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM admin.dataset WHERE id = p_dataset_id AND archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dataset % not found or archived', p_dataset_id USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status <> 'built' THEN
    RAISE EXCEPTION 'dataset % is %; it can no longer be signed', d.id, d.status USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF d.analysis_sha256 IS NULL OR d.analysis_size_bytes IS NULL OR d.companion_sha256 IS NULL OR d.companion_size_bytes IS NULL THEN
    RAISE EXCEPTION 'dataset % cannot be signed yet: record the analysis and companion files (sha256 and size) first', d.id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM admin.refuse_unpseudonymised(d); -- 0059
  IF EXISTS (SELECT 1 FROM admin.signature WHERE dataset_id = d.id AND user_id = auth.uid() AND archived_at IS NULL) THEN
    RAISE EXCEPTION 'you have already signed dataset %; a second signature must come from someone else', d.id
      USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO admin.signature (client_id, dataset_id, user_id, role, note)
  VALUES (d.client_id, d.id, auth.uid(), p_role, p_note)
  RETURNING id INTO sid;
  RETURN sid;
END $$;

-- 0030's function (the one the app calls), plus the refusal before anything changes.
CREATE OR REPLACE FUNCTION admin.release_dataset(p_dataset_id uuid, p_companion_path text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  d admin.dataset;
  needed int := admin.required_signatures();
  have int;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM admin.dataset WHERE id = p_dataset_id AND archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dataset % not found or archived', p_dataset_id USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status <> 'built' THEN
    RAISE EXCEPTION 'dataset % is already %', d.id, d.status USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF d.analysis_sha256 IS NULL THEN
    RAISE EXCEPTION 'dataset % has no recorded analysis file', d.id USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM admin.refuse_unpseudonymised(d); -- 0059

  -- Only distinct people who are eligible under the current policy count.
  SELECT count(DISTINCT user_id) INTO have FROM admin.signature
   WHERE dataset_id = d.id AND archived_at IS NULL AND admin.is_release_signer(user_id);
  IF have < needed THEN
    RAISE EXCEPTION 'release of dataset % needs % signatures by different eligible people (has %)', d.id, needed, have
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM 1 FROM admin."order" WHERE id = d.order_id FOR UPDATE;
  UPDATE admin.dataset SET status = 'released', companion_path = p_companion_path WHERE id = d.id;
  PERFORM admin.advance_stage(d.order_id, 'released');
END $$;

-- 0006's six-argument form (no longer called by the app, still executable): the same refusal, so no path releases such
-- a version. Otherwise unchanged.
CREATE OR REPLACE FUNCTION admin.release_dataset(p_dataset_id uuid, p_analysis_object_path text, p_analysis_sha256 text,
                                                 p_analysis_size_bytes bigint, p_analysis_name text, p_companion_path text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  d admin.dataset;
  o admin."order";
  needed int := admin.required_signatures();
  have int;
  pid uuid;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO d FROM admin.dataset WHERE id = p_dataset_id AND archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dataset % not found or archived', p_dataset_id USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status <> 'built' THEN
    RAISE EXCEPTION 'dataset % is already %', d.id, d.status USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM admin.refuse_unpseudonymised(d); -- 0059

  SELECT count(DISTINCT user_id) INTO have FROM admin.signature
   WHERE dataset_id = d.id AND archived_at IS NULL AND admin.is_release_signer(user_id);
  IF have < needed THEN
    RAISE EXCEPTION 'release of dataset % needs % signatures by different eligible people (has %)', d.id, needed, have
      USING ERRCODE = 'check_violation';
  END IF;

  IF d.analysis_sha256 IS NULL OR p_analysis_sha256 IS DISTINCT FROM d.analysis_sha256
     OR p_analysis_size_bytes IS DISTINCT FROM d.analysis_size_bytes THEN
    RAISE EXCEPTION 'this is not the analysis file recorded and signed for dataset % (got sha256 %, % bytes; recorded %, % bytes)',
      d.id, p_analysis_sha256, p_analysis_size_bytes, d.analysis_sha256, d.analysis_size_bytes
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_analysis_object_path IS NULL OR p_analysis_object_path !~ '^[0-9a-f-]{36}/[0-9a-f]{64}$'
     OR split_part(p_analysis_object_path, '/', 2) IS DISTINCT FROM p_analysis_sha256 THEN
    RAISE EXCEPTION 'analysis object_path must be <project_id>/<sha256> of the analysis file (got %)', p_analysis_object_path
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  pid := split_part(p_analysis_object_path, '/', 1)::uuid;
  SELECT * INTO o FROM admin."order" WHERE id = d.order_id FOR UPDATE;

  INSERT INTO public.pilot_projects (id, name) VALUES (pid, o.code || coalesce(' ' || nullif(btrim(o.title), ''), ''));
  INSERT INTO public.pilot_members (project_id, user_id, role)
  SELECT DISTINCT ON (user_id) pid, user_id, role FROM (
    SELECT user_id, 'owner' AS role, 0 AS rank FROM admin.signature
     WHERE dataset_id = d.id AND archived_at IS NULL AND admin.is_release_signer(user_id)
    UNION ALL
    SELECT m.user_id, 'viewer', 1 FROM admin.client_member m JOIN admin.client c ON c.id = m.client_id
     WHERE m.client_id = d.client_id AND m.archived_at IS NULL AND c.archived_at IS NULL) people
  ORDER BY user_id, rank;
  INSERT INTO public.pilot_files (project_id, object_path, original_name, sha256, size_bytes, created_by)
  VALUES (pid, p_analysis_object_path, p_analysis_name, p_analysis_sha256, p_analysis_size_bytes, auth.uid());

  UPDATE admin.dataset SET status = 'released', project_id = pid, companion_path = p_companion_path WHERE id = d.id;
  PERFORM admin.advance_stage(o.id, 'released');
  RETURN pid;
END $$;

-- ---------------------------------------------------------------- 2. assign_client_pseudonyms with the samples' own terms

-- 0058's function. p_patient_ids may name a patient more than once: its first entry's key is its code's person key (null:
-- none), each later entry's key the person key of one of its samples' own patient terms. A key a patient's row takes is,
-- in this order: its code's key when free and also numbered on its own in this call (p_term_keys), else a free term of
-- its samples that this call also numbers on its own, else its code's key when free, else a free term of its samples.
-- Everything else as in 0058.
CREATE OR REPLACE FUNCTION admin.assign_client_pseudonyms(p_client_id uuid, p_patient_ids uuid[], p_patient_keys text[], p_term_keys text[])
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; v_patients uuid[]; v_terms text[]; v_bad int; v_next int; v_taken int[]; r record; s text;
        v_row admin.client_pseudonym; v_term admin.client_pseudonym; v_link admin.client_pseudonym; v_has boolean; v_free text; v_code text;
        v_needed text; v_pkey_free boolean; v_key text; v_claim_terms text[] := '{}'; v_claim_patients uuid[] := '{}'; v_claim_codes text[] := '{}';
        i int; v_other int; v_pseudonym text;
BEGIN
  PERFORM admin.require_lab_writer('assign client pseudonyms');
  IF p_patient_ids IS NULL OR array_position(p_patient_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'patient ids must be a list without empty values' USING ERRCODE = '22023';
  END IF;
  IF p_patient_keys IS NULL OR cardinality(p_patient_keys) <> cardinality(p_patient_ids) OR EXISTS (SELECT 1 FROM unnest(p_patient_keys) AS t(k)
      WHERE t.k IS NOT NULL AND (t.k <> btrim(t.k) OR t.k = '' OR length(t.k) > 200)) THEN
    RAISE EXCEPTION 'patient keys must be one key per patient (null for none), trimmed, non-empty, at most 200 characters' USING ERRCODE = '22023';
  END IF;
  IF p_term_keys IS NULL OR EXISTS (SELECT 1 FROM unnest(p_term_keys) AS t(k)
      WHERE t.k IS NULL OR t.k <> btrim(t.k) OR t.k = '' OR length(t.k) > 200) THEN
    RAISE EXCEPTION 'term keys must be a list of trimmed, non-empty texts of at most 200 characters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM admin.client cl WHERE cl.id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found';
  END IF;
  IF c.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'client % is archived: it takes no new pseudonym', c.id USING ERRCODE = '55000';
  END IF;
  v_patients := ARRAY(SELECT DISTINCT u FROM unnest(p_patient_ids) AS u);
  SELECT count(*) INTO v_bad FROM unnest(v_patients) AS w(id)
   WHERE NOT EXISTS (SELECT 1 FROM admin.patient p WHERE p.id = w.id AND p.client_id = c.id);
  IF v_bad > 0 THEN
    RAISE EXCEPTION '% of the patient ids is not a patient of this client', v_bad USING ERRCODE = '22023';
  END IF;
  v_terms := ARRAY(SELECT t.k FROM unnest(p_term_keys) WITH ORDINALITY AS t(k, n) GROUP BY t.k ORDER BY min(t.n));

  SELECT coalesce(max(cp.number), 0) INTO v_next FROM admin.client_pseudonym cp WHERE cp.client_id = c.id;
  v_taken := ARRAY(
    SELECT DISTINCT q.n FROM (SELECT admin.pseudonym_number_in(p.code) AS n FROM admin.patient p WHERE p.client_id = c.id
                              UNION ALL
                              SELECT admin.pseudonym_number_in(sm.patient_term) FROM admin.sample sm WHERE sm.client_id = c.id AND sm.patient_term IS NOT NULL) AS q
     WHERE q.n IS NOT NULL);

  -- Patients first, in registration order: the key of its first entry (its code's), and the keys of its later entries
  -- (its samples' own terms; not its code's key again).
  FOR r IN
    SELECT p.id AS pid, p.code,
           (SELECT k.key FROM unnest(p_patient_ids, p_patient_keys) WITH ORDINALITY AS k(id, key, n) WHERE k.id = p.id ORDER BY k.n LIMIT 1) AS pkey,
           ARRAY(SELECT k.key FROM unnest(p_patient_ids, p_patient_keys) WITH ORDINALITY AS k(id, key, n)
                  WHERE k.id = p.id AND k.key IS NOT NULL
                    AND k.n > (SELECT min(f.n) FROM unnest(p_patient_ids) WITH ORDINALITY AS f(id, n) WHERE f.id = p.id)
                  GROUP BY k.key ORDER BY min(k.n)) AS skeys
      FROM admin.patient p WHERE p.id = ANY (v_patients) ORDER BY p.created_at, p.id
  LOOP
    SELECT * INTO v_row FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.patient_id = r.pid;
    v_has := FOUND;
    v_link := NULL;
    v_free := NULL;
    v_needed := NULL;
    -- 0059: what the samples' own terms already carry. One person never gets a second number.
    FOREACH s IN ARRAY r.skeys LOOP
      CONTINUE WHEN s IS NOT DISTINCT FROM r.pkey;
      SELECT * INTO v_term FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = s;
      IF NOT FOUND THEN
        -- Numbered nowhere yet: this patient's (checked after the loop, before any term-only entry is numbered).
        v_free := coalesce(v_free, s);
        IF v_needed IS NULL AND s = ANY (v_terms) THEN v_needed := s; END IF;
        v_claim_terms := v_claim_terms || s; v_claim_patients := v_claim_patients || r.pid; v_claim_codes := v_claim_codes || r.code;
        CONTINUE;
      END IF;
      IF v_has AND v_term.id = v_row.id THEN CONTINUE; END IF;
      IF v_term.patient_id IS NOT NULL AND v_term.patient_id IS DISTINCT FROM r.pid THEN
        SELECT p.code INTO v_code FROM admin.patient p WHERE p.id = v_term.patient_id;
        RAISE EXCEPTION 'one person would carry two pseudonyms: a sample of patient % is written by the client as the term %, which is already %, the pseudonym of another person (patient %). Nothing was built: check that sample''s visit (Patients) or its PatientTerm (the order''s sample registry), then build again',
          r.code, s, v_term.pseudonym, v_code USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
      IF v_has OR (v_link.id IS NOT NULL AND v_link.id <> v_term.id) THEN
        RAISE EXCEPTION 'one person would carry two pseudonyms: patient % is %, and the client''s own term % of one of its samples is already %. Nothing was built: check that sample''s visit (Patients) or its PatientTerm (the order''s sample registry); if both are right, ask the project owner which pseudonym this person keeps',
          r.code, coalesce(v_row.pseudonym, v_link.pseudonym), s, v_term.pseudonym USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
      v_link := v_term;
    END LOOP;

    -- The key this patient's row takes (see above); null: none.
    v_pkey_free := r.pkey IS NOT NULL AND NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = r.pkey);
    v_key := CASE WHEN v_pkey_free AND r.pkey = ANY (v_terms) THEN r.pkey WHEN v_needed IS NOT NULL THEN v_needed
                  WHEN v_pkey_free THEN r.pkey ELSE v_free END;
    IF v_has THEN
      -- A patient numbered before its key was known takes the key, unless another person holds it.
      IF v_row.term_key IS NULL AND v_key IS NOT NULL THEN
        UPDATE admin.client_pseudonym SET term_key = v_key WHERE id = v_row.id;
      END IF;
      CONTINUE;
    END IF;
    IF r.pkey IS NOT NULL THEN
      SELECT * INTO v_term FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = r.pkey;
      IF FOUND AND v_term.patient_id IS NULL THEN
        IF v_link.id IS NOT NULL AND v_link.id <> v_term.id THEN
          RAISE EXCEPTION 'one person would carry two pseudonyms: the code of patient % is already % and the client''s own term % of one of its samples is already %. Nothing was built: check that sample''s visit (Patients) or its PatientTerm (the order''s sample registry); if both are right, ask the project owner which pseudonym this person keeps',
            r.code, v_term.pseudonym, (SELECT cp.term_key FROM admin.client_pseudonym cp WHERE cp.id = v_link.id), v_link.pseudonym
            USING ERRCODE = 'object_not_in_prerequisite_state';
        END IF;
        v_link := v_term;
      END IF;
    END IF;
    IF v_link.id IS NOT NULL THEN
      -- The same person, named by the client's term first: the patient takes that pseudonym.
      UPDATE admin.client_pseudonym SET patient_id = r.pid WHERE id = v_link.id;
      CONTINUE;
    END IF;
    v_next := v_next + 1;
    WHILE v_next = ANY (v_taken) LOOP v_next := v_next + 1; END LOOP;
    -- The key above goes with the patient (a code's key another patient already holds, a duplicate code, never: never
    -- guessed between).
    INSERT INTO admin.client_pseudonym (client_id, patient_id, term_key, number, created_by)
    VALUES (c.id, r.pid, v_key, v_next, auth.uid());
  END LOOP;
  -- 0059 (Review 7 follow-up), before any term-only entry is numbered: each sample term that was numbered nowhere is one
  -- patient's only, and one this call also numbers on its own went with that patient's number.
  FOR i IN 1 .. coalesce(cardinality(v_claim_terms), 0) LOOP
    v_other := (SELECT min(k.n) FROM unnest(v_claim_terms, v_claim_patients) WITH ORDINALITY AS k(t, p, n)
                 WHERE k.t = v_claim_terms[i] AND k.p <> v_claim_patients[i]);
    IF v_other IS NOT NULL THEN
      RAISE EXCEPTION 'one person would carry two pseudonyms: the client''s own term % is written on samples of two people (patients % and %). Nothing was built: check those samples'' visits (Patients) or their PatientTerm (the order''s sample registry), then build again',
        v_claim_terms[i], v_claim_codes[i], v_claim_codes[v_other] USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF v_claim_terms[i] = ANY (v_terms)
       AND NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = v_claim_terms[i]) THEN
      SELECT cp.pseudonym INTO v_pseudonym FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.patient_id = v_claim_patients[i];
      RAISE EXCEPTION 'one person would carry two pseudonyms: patient % is %, and the client''s own term % of one of its samples is also on a sample linked to no visit, which would be numbered apart (% already carries another key). Nothing was built: link that sample to its visit (Patients) or correct its PatientTerm (the order''s sample registry), then build again',
        v_claim_codes[i], v_pseudonym, v_claim_terms[i], v_pseudonym USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END LOOP;
  FOR r IN SELECT t.k FROM unnest(v_terms) WITH ORDINALITY AS t(k, n)
            WHERE NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = t.k) ORDER BY t.n
  LOOP
    v_next := v_next + 1;
    WHILE v_next = ANY (v_taken) LOOP v_next := v_next + 1; END LOOP;
    INSERT INTO admin.client_pseudonym (client_id, term_key, number, created_by) VALUES (c.id, r.k, v_next, auth.uid());
  END LOOP;
  RETURN coalesce((
    SELECT jsonb_object_agg(e.person, e.pseudonym) FROM (
      SELECT 'patient:' || cp.patient_id::text AS person, cp.pseudonym FROM admin.client_pseudonym cp
       WHERE cp.client_id = c.id AND cp.patient_id = ANY (v_patients)
      UNION ALL
      SELECT 'term:' || cp.term_key, cp.pseudonym FROM admin.client_pseudonym cp
       WHERE cp.client_id = c.id AND cp.term_key = ANY (v_terms)) AS e), '{}'::jsonb);
END $$;

-- ---------------------------------------------------------------- 3. the attestation rechecks the pseudonyms

-- The seven-argument form (0058) did not recheck: dropped, so no caller skips it.
DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text);
-- 0058's function, plus p_pseudonyms (every pseudonym the workbook carries; an empty list for none): refused when one of
-- the client's patient codes or patient terms, as they are now, spells one of them; and the current identifier scan.
CREATE OR REPLACE FUNCTION admin.record_checked_workbook(p_user uuid, p_order_id uuid, p_study_id uuid, p_version int,
                                                        p_sha256 text, p_analysis_sha256 text, p_companion_sha256 text,
                                                        p_pseudonyms text[]) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_client uuid; v_id uuid; v_hits int; v_names text; v_texts text;
BEGIN
  IF coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a checked workbook is recorded for a lab writer only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF num_nonnulls(p_order_id, p_study_id) <> 1 THEN
    RAISE EXCEPTION 'a checked workbook belongs to exactly one order or one study' USING ERRCODE = '22023';
  END IF;
  IF p_pseudonyms IS NULL OR array_position(p_pseudonyms, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'the pseudonyms the workbook carries are required (an empty list when it names nobody)' USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT o.client_id INTO v_client FROM admin."order" o WHERE o.id = p_order_id AND o.archived_at IS NULL;
  ELSE
    SELECT s.client_id INTO v_client FROM admin.study s WHERE s.id = p_study_id AND s.archived_at IS NULL;
  END IF;
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'order or study not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  -- Which of the pseudonyms a code or term of the client spells now, with those texts (lib/pseudonym.ts
  -- pseudonymCollisions and collisionProblem: the first five named, then "n more").
  WITH used AS (
    SELECT u.p AS pseudonym, admin.pseudonym_number_in(u.p) AS n FROM (SELECT DISTINCT x AS p FROM unnest(p_pseudonyms) AS x) u
  ), spelled AS (
    SELECT admin.pseudonym_number_in(p.code) AS n, p.code AS text, 0 AS src FROM admin.patient p WHERE p.client_id = v_client
    UNION
    SELECT admin.pseudonym_number_in(sm.patient_term), sm.patient_term, 1 FROM admin.sample sm WHERE sm.client_id = v_client AND sm.patient_term IS NOT NULL
  ), hits AS (
    SELECT u.pseudonym, u.n, row_number() OVER (ORDER BY u.n, u.pseudonym) AS rank,
           ARRAY(SELECT DISTINCT sp.text FROM spelled sp WHERE sp.n = u.n ORDER BY sp.text) AS texts
      FROM used u WHERE u.n IS NOT NULL AND EXISTS (SELECT 1 FROM spelled sp WHERE sp.n = u.n)
  ), listed AS (
    SELECT h.pseudonym AS item, h.rank FROM hits h WHERE h.rank <= 5
    UNION ALL
    SELECT (count(*) - 5)::text || ' more', 6 FROM hits HAVING count(*) > 5
  )
  SELECT (SELECT count(*) FROM hits),
         (SELECT CASE WHEN count(*) <= 1 THEN string_agg(item, '')
                      ELSE array_to_string((array_agg(item ORDER BY rank))[1:count(*) - 1], ', ') || ' and ' || (array_agg(item ORDER BY rank))[count(*)] END
            FROM listed),
         (SELECT array_to_string((ARRAY(SELECT t FROM hits h, unnest(h.texts) WITH ORDINALITY AS x(t, o) WHERE h.rank <= 5 ORDER BY h.rank, x.o))[1:5], ', '))
    INTO v_hits, v_names, v_texts;
  IF v_hits > 0 THEN
    RAISE EXCEPTION '% % how this client also writes a patient code or patient term of its own (%): the client could take one person for another. Change that code or term in Admin (Patients or the order''s sample registry) and build again.',
      v_names, CASE WHEN v_hits = 1 THEN 'is' ELSE 'are' END, v_texts USING ERRCODE = 'PX409';
  END IF;
  -- identifier_scan 1: the Admin server, the only caller, ran 0059's identifier scan before it calls this.
  INSERT INTO admin.checked_workbook (client_id, order_id, study_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan)
  VALUES (v_client, p_order_id, p_study_id, p_version, p_sha256, p_analysis_sha256, p_companion_sha256, p_user, 1)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[]) TO service_role;

-- ---------------------------------------------------------------- 4. signatures: the dataset's client rule, notes staff-only

-- 0004's signature_read: lab staff as before; a client member only for a version of its client it may read (0058's
-- dataset_read client branch: released, superseded or withdrawn, and built with pseudonyms).
DROP POLICY IF EXISTS signature_read ON admin.signature;
CREATE POLICY signature_read ON admin.signature FOR SELECT TO authenticated
  USING (admin.is_lab_staff(auth.uid())
         OR (admin.is_client_member(auth.uid(), client_id)
             AND EXISTS (SELECT 1 FROM admin.dataset d
                          WHERE d.id = signature.dataset_id AND d.status IN ('released', 'superseded', 'withdrawn')
                            AND admin.is_pseudonymised_version(d.id))));
-- Every column but the free-text note and the free-text retraction reason (UPDATE of archived_at / archived_reason,
-- 0006, is kept: a signer still retracts with a reason, and a client still sees that a signature was retracted).
REVOKE SELECT ON admin.signature FROM authenticated;
GRANT SELECT (id, created_at, archived_at, client_id, dataset_id, user_id, role, signed_at) ON admin.signature TO authenticated;

-- The notes and retraction reasons of these versions' signatures, for lab staff only (the release page). Signatures
-- with neither: no row. (Dropped first: an earlier draft of 0059 returned the note only.)
DROP FUNCTION IF EXISTS admin.signature_notes(uuid[]);
CREATE FUNCTION admin.signature_notes(p_dataset_ids uuid[]) RETURNS TABLE (id uuid, note text, archived_reason text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'signature notes are read by lab staff only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT s.id, s.note, s.archived_reason FROM admin.signature s
                WHERE s.dataset_id = ANY (p_dataset_ids) AND (s.note IS NOT NULL OR s.archived_reason IS NOT NULL) ORDER BY s.id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.signature_notes(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.signature_notes(uuid[]) TO authenticated;

-- ---------------------------------------------------------------- 5. a lab file on a dataset version needs its own check

ALTER TABLE admin.deliverable ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES auth.users;
ALTER TABLE admin.deliverable ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
COMMENT ON COLUMN admin.deliverable.confirmed_at IS 'When a lab writer stated, for a file attached to a dataset version: "I checked this file carries no patient codes or patient names/terms used by the client" (0059, admin.confirm_deliverable).';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deliverable_confirmed_pair' AND conrelid = 'admin.deliverable'::regclass) THEN
    ALTER TABLE admin.deliverable ADD CONSTRAINT deliverable_confirmed_pair CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL));
  END IF;
END $$;

-- 0021's guard, plus: the confirmation may be set once and never changes after.
CREATE OR REPLACE FUNCTION admin.guard_deliverable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'deliverable % is retired; it does not change any more', OLD.id USING ERRCODE = 'PT409';
  END IF;
  IF NOT admin.only_changed(to_jsonb(OLD), to_jsonb(NEW), ARRAY['visible_to_client', 'archived_at', 'archived_reason', 'confirmed_by', 'confirmed_at']) THEN
    RAISE EXCEPTION 'a deliverable''s file, order and title never change; retire it and add the right one' USING ERRCODE = '55000';
  END IF;
  IF OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by) THEN
    RAISE EXCEPTION 'a deliverable''s confirmation never changes once it is confirmed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;

-- A lab writer states that a file attached to a dataset version carries no patient codes or patient names/terms used by
-- the client (the client's patient codes and its own patient terms, as the workbook check reads them). Once; again
-- changes nothing.
CREATE OR REPLACE FUNCTION admin.confirm_deliverable(p_deliverable_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE d admin.deliverable;
BEGIN
  PERFORM admin.require_lab_writer('confirm a file carries no patient codes or patient terms of the client');
  d := admin.lock_live_deliverable(p_deliverable_id);
  IF d.dataset_id IS NULL THEN
    RAISE EXCEPTION 'only a file attached to a dataset version needs this check; an order file is shown as it is' USING ERRCODE = '22023';
  END IF;
  IF d.confirmed_at IS NOT NULL THEN RETURN; END IF;
  UPDATE admin.deliverable SET confirmed_by = auth.uid(), confirmed_at = now() WHERE id = d.id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.confirm_deliverable(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.confirm_deliverable(uuid) TO authenticated;

-- 0058's client side of the deliverable read rule, plus: a file linked to a version also needs its confirmation. It
-- decides the row (deliverable_read), its object in admin-files and so the download route. Same signature: the policies
-- and grants that use it are kept. A deliverable linked to no version: 0021's rule exactly.
CREATE OR REPLACE FUNCTION admin.client_sees_deliverable(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL AND admin.is_client_member(auth.uid(), d.client_id)
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL OR (admin.is_pseudonymised_version(d.dataset_id) AND d.confirmed_at IS NOT NULL)) $$;

NOTIFY pgrst, 'reload schema';
