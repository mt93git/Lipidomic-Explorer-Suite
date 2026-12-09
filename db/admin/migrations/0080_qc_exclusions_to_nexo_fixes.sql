-- W4c fixes, round 1 (campaign "sample sync risks", review of 0079 and its app, findings ASTR1-4; ASTR5-13 are in the
-- apps and the tests). 0001-0079 are never edited; every function below is recreated from its latest body (named per
-- function) with SECURITY DEFINER, a pinned search_path and its grants. Replay-safe (IF NOT EXISTS, CREATE OR REPLACE,
-- DROP ... IF EXISTS before CREATE, constraints added in DO blocks). No UPDATE and no DELETE.
--
-- * ASTR1. What the client sees of a QC exclusion is a reason from a closed catalogue, never the lab's words:
--   admin.exclusion.public_reason, one of failed_qc ("Failed quality control"), injection_failed ("Injection failed"),
--   haemolysed ("Haemolysed sample"), insufficient_material ("Insufficient material") or other ("Other"); the labels
--   are written by the Admin server (frontends/admin src/lib/qc-exclusion-reason.ts) and read by Nexo's API
--   (frontends/nexo-api/datasets.R), the codes live here. The free text (exclusion.reason, now the lab's note) stays in
--   the Admin: add_exclusion(p_sample_id, p_reason, p_public_reason) takes both, and since this migration only lab staff
--   read admin.exclusion (it was readable by the client's members since 0004). An exclusion recorded without a catalogue
--   reason (every one before this migration, and the two-argument add_exclusion, kept for older callers) publishes
--   "Other". Production has no exclusion today: nothing is converted.
-- * ASTR4. The Admin server's attestation of an order's workbook (checked_workbook, service role only) records the
--   order's live exclusions it wrote, qc_exclusions = [{sample_id, reason}] with catalogue codes (null in an attestation
--   of a study, or of an order recorded before this migration: none). Under the order lock, build_dataset compares that
--   list with the order's live exclusions and refuses with PT409 (the app builds again, reading them again) when an
--   exclusion was recorded, withdrawn or changed meanwhile. An attestation without the list counts as "none".
-- * ASTR2. sign_dataset and release_dataset (through refuse_unpseudonymised) refuse a version whose attestation lists a
--   reason outside the catalogue, and a version attested without the list while exclusions of its order were in force
--   when it was built (built before this migration: its workbook may carry the lab's words, or none): build it again.
--   The reasons then come only from the catalogue, so a code registered after the build cannot appear in them.
-- * ASTR3. nexo_dataset_signers answers "Lab staff" for a display name that looks like an email address
--   (admin.looks_like_email_address, 0076), as for a blank one.
--
-- Rollback (by hand):
--   DROP FUNCTION IF EXISTS admin.add_exclusion(uuid, text, text);
--   DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb);
--   recreate record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid) and build_dataset from 0073,
--     refuse_unpseudonymised from 0074 and nexo_dataset_signers from 0079 (grants as there);
--   ALTER TABLE admin.checked_workbook DROP CONSTRAINT IF EXISTS checked_workbook_qc_exclusions, DROP COLUMN IF EXISTS qc_exclusions;
--   ALTER TABLE admin.exclusion DROP CONSTRAINT IF EXISTS exclusion_public_reason, DROP COLUMN IF EXISTS public_reason;
--   DROP FUNCTION IF EXISTS admin.qc_exclusions_well_formed(jsonb), admin.qc_exclusions_canonical(jsonb), admin.is_qc_public_reason(text);
--   DROP POLICY IF EXISTS exclusion_read ON admin.exclusion;
--   CREATE POLICY exclusion_read ON admin.exclusion FOR SELECT TO authenticated USING (admin.can_read_client(client_id));
--   NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- ASTR1: the catalogue

CREATE OR REPLACE FUNCTION admin.is_qc_public_reason(p_reason text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(p_reason IN ('failed_qc', 'injection_failed', 'haemolysed', 'insufficient_material', 'other'), false) $$;
REVOKE EXECUTE ON FUNCTION admin.is_qc_public_reason(text) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE admin.exclusion ADD COLUMN IF NOT EXISTS public_reason text;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'admin.exclusion'::regclass AND conname = 'exclusion_public_reason') THEN
    ALTER TABLE admin.exclusion ADD CONSTRAINT exclusion_public_reason CHECK (public_reason IS NULL OR admin.is_qc_public_reason(public_reason));
  END IF;
END $do$;

-- The lab's note stays with the lab: only lab staff read exclusions (0004 let the client's members read them).
DROP POLICY IF EXISTS exclusion_read ON admin.exclusion;
CREATE POLICY exclusion_read ON admin.exclusion FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));

-- 0027's add_exclusion, plus the catalogue reason the client sees (required). p_reason is the lab's note.
CREATE OR REPLACE FUNCTION admin.add_exclusion(p_sample_id uuid, p_reason text, p_public_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  s admin.sample;
  o admin."order";
  eid uuid;
BEGIN
  PERFORM admin.require_lab_writer('exclude samples');
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'give the reason for excluding this sample' USING ERRCODE = 'not_null_violation';
  END IF;
  IF NOT admin.is_qc_public_reason(p_public_reason) THEN
    RAISE EXCEPTION 'choose the reason the client sees from the list' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO s FROM admin.sample WHERE id = p_sample_id AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sample % not found or archived', p_sample_id USING ERRCODE = 'no_data_found';
  END IF;
  o := admin.lock_order_for_exclusions(s.order_id);
  IF EXISTS (SELECT 1 FROM admin.exclusion WHERE sample_id = s.id AND archived_at IS NULL) THEN
    RAISE EXCEPTION '% is already excluded; withdraw that exclusion first', s.sample_code USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO admin.exclusion (client_id, sample_id, reason, decided_by, public_reason)
  VALUES (s.client_id, s.id, btrim(p_reason), auth.uid(), p_public_reason)
  RETURNING id INTO eid;
  RETURN eid;
END $$;
REVOKE EXECUTE ON FUNCTION admin.add_exclusion(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.add_exclusion(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------- ASTR4: the attested exclusions

-- A well formed list: an array of {sample_id: a uuid, reason: a catalogue code}, one entry per sample.
CREATE OR REPLACE FUNCTION admin.qc_exclusions_well_formed(p_list jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin AS $$
  SELECT CASE WHEN jsonb_typeof(p_list) IS DISTINCT FROM 'array' THEN false ELSE
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_list) x
                 WHERE CASE WHEN jsonb_typeof(x) <> 'object' THEN true
                            ELSE (SELECT count(*) FROM jsonb_object_keys(x)) <> 2
                              OR jsonb_typeof(x -> 'sample_id') IS DISTINCT FROM 'string'
                              OR (x ->> 'sample_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                              OR jsonb_typeof(x -> 'reason') IS DISTINCT FROM 'string'
                              OR NOT admin.is_qc_public_reason(x ->> 'reason') END)
    AND (SELECT count(DISTINCT x ->> 'sample_id') FROM jsonb_array_elements(p_list) x) = jsonb_array_length(p_list) END $$;
REVOKE EXECUTE ON FUNCTION admin.qc_exclusions_well_formed(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- One spelling of a list (null: none), to compare an attestation with the live exclusions.
CREATE OR REPLACE FUNCTION admin.qc_exclusions_canonical(p_list jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('sample_id', x ->> 'sample_id', 'reason', x ->> 'reason') ORDER BY x ->> 'sample_id')
                     FROM jsonb_array_elements(coalesce(p_list, '[]'::jsonb)) x), '[]'::jsonb) $$;
REVOKE EXECUTE ON FUNCTION admin.qc_exclusions_canonical(jsonb) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE admin.checked_workbook ADD COLUMN IF NOT EXISTS qc_exclusions jsonb;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'admin.checked_workbook'::regclass AND conname = 'checked_workbook_qc_exclusions') THEN
    ALTER TABLE admin.checked_workbook ADD CONSTRAINT checked_workbook_qc_exclusions
      CHECK (qc_exclusions IS NULL OR (order_id IS NOT NULL AND admin.qc_exclusions_well_formed(qc_exclusions)));
  END IF;
END $do$;

-- 0073's record_checked_workbook, plus p_qc_exclusions: an order's attestation lists the order's live exclusions the
-- workbook was written with (catalogue codes); a study's lists none.
DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid);
CREATE OR REPLACE FUNCTION admin.record_checked_workbook(p_user uuid, p_order_id uuid, p_study_id uuid, p_version int,
                                                        p_sha256 text, p_analysis_sha256 text, p_companion_sha256 text,
                                                        p_pseudonyms text[], p_result_file_id uuid DEFAULT NULL,
                                                        p_qc_exclusions jsonb DEFAULT NULL) RETURNS uuid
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
  IF p_qc_exclusions IS NOT NULL AND (p_study_id IS NOT NULL OR NOT admin.qc_exclusions_well_formed(p_qc_exclusions)) THEN
    RAISE EXCEPTION 'an order''s QC exclusions are a list of {sample_id, reason} with a reason from the catalogue, one per sample; a study''s are not listed'
      USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT o.client_id INTO v_client FROM admin."order" o WHERE o.id = p_order_id AND o.archived_at IS NULL;
  ELSE
    SELECT s.client_id INTO v_client FROM admin.study s WHERE s.id = p_study_id AND s.archived_at IS NULL;
  END IF;
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'order or study not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_order_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.id = p_result_file_id AND f.order_id = p_order_id
                                                                            AND f.status = 'accepted' AND f.archived_at IS NULL) THEN
    RAISE EXCEPTION 'an order''s checked workbook names the live accepted results file it was built from; build it again' USING ERRCODE = '22023';
  END IF;
  IF p_study_id IS NOT NULL AND p_result_file_id IS NOT NULL THEN
    RAISE EXCEPTION 'a study''s checked workbook names no results file' USING ERRCODE = '22023';
  END IF;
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
  INSERT INTO admin.checked_workbook (client_id, order_id, study_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions)
  VALUES (v_client, p_order_id, p_study_id, p_version, p_sha256, p_analysis_sha256, p_companion_sha256, p_user, 1, p_result_file_id, p_qc_exclusions)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb) TO service_role;

-- 0073's build_dataset, plus: under the order lock, the attested exclusions are the order's live ones (PT409 otherwise:
-- the files are built again with the exclusions read again). The exclusions are only compared, never changed.
CREATE OR REPLACE FUNCTION admin.build_dataset(p_order_id uuid, p_result_file_id uuid, p_expected_version int, p_storage_path text, p_sha256 text,
                                               p_analysis_sha256 text, p_analysis_size_bytes bigint,
                                               p_companion_sha256 text, p_companion_size_bytes bigint) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  f admin.result_file;
  prefix text;
  next_version int;
  did uuid;
  live_qc jsonb;
BEGIN
  PERFORM admin.require_lab_writer('build datasets');
  o := admin.lock_order(p_order_id);
  SELECT * INTO f FROM admin.result_file WHERE id = p_result_file_id AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'results file % not found or archived', p_result_file_id USING ERRCODE = 'no_data_found';
  END IF;
  IF f.order_id IS DISTINCT FROM o.id THEN
    RAISE EXCEPTION 'results file % was not accepted for order %', f.id, o.code USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF f.status <> 'accepted' THEN
    RAISE EXCEPTION 'results file % is %; only an accepted file is built into a dataset', f.id, f.status
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_expected_version IS NULL THEN
    RAISE EXCEPTION 'the expected version (the dataset_version written into the files) is required' USING ERRCODE = 'not_null_violation';
  END IF;
  IF p_sha256 IS NULL OR p_analysis_sha256 IS NULL OR p_analysis_size_bytes IS NULL
     OR p_companion_sha256 IS NULL OR p_companion_size_bytes IS NULL THEN
    RAISE EXCEPTION 'a built dataset records the combined workbook and both files it is split into (sha256 and size)'
      USING ERRCODE = 'not_null_violation';
  END IF;
  IF p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'p_sha256 must be the lowercase hex SHA-256 of the combined workbook (got %)', p_sha256 USING ERRCODE = 'invalid_parameter_value';
  END IF;
  prefix := o.client_id::text || '/' || o.code || '/datasets/' || p_sha256 || '/';
  IF p_storage_path IS DISTINCT FROM prefix || 'dataset-v1.xlsx' THEN
    RAISE EXCEPTION 'p_storage_path must be %dataset-v1.xlsx, the combined workbook under its own digest (got %)', prefix, p_storage_path
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.dataset WHERE order_id = o.id;
  IF p_expected_version <> next_version THEN
    RAISE EXCEPTION 'version % is next for order %, but these files were built for version %; build them again', next_version, o.code, p_expected_version
      USING ERRCODE = 'PT409';
  END IF;
  -- 0058: only files the Admin server built with pseudonyms and checked, for this person; 0073: from this results file.
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = o.id AND w.version = p_expected_version AND w.sha256 = p_sha256
                    AND w.analysis_sha256 = p_analysis_sha256 AND w.companion_sha256 = p_companion_sha256
                    AND w.checked_for = auth.uid() AND w.result_file_id = f.id) THEN
    RAISE EXCEPTION 'these files were not built and checked by the Admin server from this results file; build the dataset from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- 0080 (ASTR4): the QC decisions written into the files are the order's live ones now, under the order lock.
  SELECT coalesce(jsonb_agg(jsonb_build_object('sample_id', e.sample_id::text, 'reason', coalesce(e.public_reason, 'other')) ORDER BY e.sample_id::text), '[]'::jsonb)
    INTO live_qc
    FROM admin.exclusion e JOIN admin.sample s ON s.id = e.sample_id
   WHERE s.order_id = o.id AND s.archived_at IS NULL AND e.archived_at IS NULL;
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = o.id AND w.version = p_expected_version AND w.sha256 = p_sha256
                    AND w.analysis_sha256 = p_analysis_sha256 AND w.companion_sha256 = p_companion_sha256
                    AND w.checked_for = auth.uid() AND w.result_file_id = f.id
                    AND admin.qc_exclusions_canonical(w.qc_exclusions) = live_qc) THEN
    RAISE EXCEPTION 'the QC exclusions of % changed while these files were built; build them again', o.code
      USING ERRCODE = 'PT409';
  END IF;
  INSERT INTO admin.dataset (client_id, order_id, result_file_id, version, storage_path, sha256,
                             analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
  VALUES (o.client_id, o.id, f.id, next_version, p_storage_path, p_sha256,
          p_analysis_sha256, p_analysis_size_bytes, p_companion_sha256, p_companion_size_bytes)
  RETURNING id INTO did;
  INSERT INTO admin.dataset_privacy (client_id, dataset_id, pseudonymised) VALUES (o.client_id, did, true);
  PERFORM admin.advance_stage(o.id, 'excel_built');
  RETURN did;
END $$;

-- ---------------------------------------------------------------- ASTR2: signing and releasing

-- 0074's refuse_unpseudonymised (sign_dataset and both forms of release_dataset call it), plus the QC check above.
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
  IF d.result_file_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM admin.checked_workbook w
        WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.identifier_scan IS NOT NULL
          AND w.result_file_id = d.result_file_id) THEN
    RAISE EXCEPTION 'dataset v% was not checked by the Admin server as built from its own results file. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- 0080 (ASTR2): the QC reasons the workbook publishes are catalogue reasons the server attested at the build.
  IF EXISTS (SELECT 1 FROM admin.checked_workbook w
              WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.result_file_id = d.result_file_id
                AND w.qc_exclusions IS NOT NULL AND NOT admin.qc_exclusions_well_formed(w.qc_exclusions)) THEN
    RAISE EXCEPTION 'dataset v% publishes a QC exclusion reason that is not from the list. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.result_file_id = d.result_file_id
                    AND w.qc_exclusions IS NOT NULL)
     AND EXISTS (SELECT 1 FROM admin.exclusion e JOIN admin.sample s ON s.id = e.sample_id
                  WHERE s.order_id = d.order_id AND e.created_at <= d.created_at AND (e.archived_at IS NULL OR e.archived_at > d.created_at)) THEN
    RAISE EXCEPTION 'dataset v% was built with QC exclusions before their reasons came from the list: its workbook may carry the lab''s own words. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_unpseudonymised(admin.dataset) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR3: signers' names

-- 0079's nexo_dataset_signers, plus: a display name that looks like an email address reads "Lab staff".
CREATE OR REPLACE FUNCTION admin.nexo_dataset_signers(p_dataset_id uuid)
  RETURNS TABLE (display_name text, role text, signed_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT CASE WHEN admin.looks_like_email_address(ls.display_name) THEN 'Lab staff'
              ELSE coalesce(nullif(btrim(ls.display_name), ''), 'Lab staff') END, s.role, s.signed_at
    FROM admin.signature s
    LEFT JOIN admin.lab_staff ls ON ls.user_id = s.user_id
   WHERE s.dataset_id = p_dataset_id
     AND s.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM admin.nexo_dataset_for_caller(p_dataset_id))
   ORDER BY s.signed_at, s.id $$;
REVOKE EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
