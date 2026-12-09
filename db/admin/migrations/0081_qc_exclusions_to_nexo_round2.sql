-- W4c fixes, round 2 (campaign "sample sync risks", round-2 review of 0079/0080 and their apps, ASTR1-19). 0001-0080 are
-- never edited; every function below is recreated from its latest body (named per function) with SECURITY DEFINER, a
-- pinned search_path and its grants. Replay-safe (IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS before CREATE,
-- constraints added in DO blocks). No UPDATE and no DELETE. Roles, memberships and the session user are not touched.
--
-- Production holds no order, dataset or QC exclusion today (checked read-only on 2026-12-09); only staging holds test
-- data. So a version built before this round is never inferred or rescued: it cannot be signed, released, downloaded
-- by the client or opened in Nexo by the client until it is built again, with a message naming why.
--
-- * The catalogue is the versioned contract packages/admin-ingest/qc-public-reasons.v1.json (ASTR14): its codes are
--   admin.is_qc_public_reason's (0080, unchanged), tested against the file in db/admin/test.
-- * ASTR4. An order's attestation (checked_workbook, service role only) lists exactly what its workbook carries: the
--   samples it holds (qc_samples, sample ids) and the QC decisions written for them (qc_exclusions, catalogue codes),
--   with the catalogue contract it was written with (qc_contract = 1). record_checked_workbook refuses an order's
--   attestation without the three, an exclusion of a sample not in the workbook, or a sample that is not a live sample
--   of the order; a study's names the contract only. Under the order lock, build_dataset compares the attested exclusions
--   with the live exclusions of those same samples (PT409 otherwise) and refuses a sample archived meanwhile.
-- * ASTR2/ASTR13/ASTR18. admin.is_qc_reviewed_version(id): the version's attestation names the contract (and for an
--   order, its samples and decisions). Without it, or (for an order) without the results file's pairs (ASTR5), a version
--   is not signed or released (refuse_unpseudonymised, as sign_dataset and both release_dataset call it), its
--   files are not shown to or downloaded by the client (client_sees_deliverable: the deliverable row, its object and so
--   the download route), and the client neither lists nor opens it in Nexo (nexo_dataset_for_caller,
--   nexo_datasets_for_caller). 0080's inference from timestamps is gone. Lab staff keep reading every version.
-- * ASTR5. record_result_review refuses a review whose summary does not pair each injection with one live sample of
--   the order (samplePairs), and, for a planned batch, a pair that is not an injection of that sample in the batch
--   version chosen (a repeat from another batch or version). build_dataset refuses a results file accepted without the
--   pairs ("upload and accept it again").
-- * ASTR3. nexo_dataset_signers answers "Lab staff" for any display name holding "@" after NFKC normalisation.
-- * ASTR17. is_referenced_admin_file also protects the digests of an attestation of the last hour, so a build refused
--   with PT409 cannot remove a file another build has verified and attested; the app reads its files back again after
--   recording the attestation (frontends/admin data/release.ts).
-- * ASTR16. admin.exclusion stays lab-only (0080's exclusion_read): no rollback below, of this migration or of 0080,
--   gives the client's members back a read of the lab's notes.
--
-- Rollback (by hand). Keep exclusion_read as 0080 left it (lab staff only); do NOT recreate 0004's policy, whose rows
-- now carry the lab's notes (ASTR16). The same holds when 0080 itself is rolled back: skip its last two lines.
--   DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb, jsonb, int);
--   recreate record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb), build_dataset,
--     refuse_unpseudonymised and nexo_dataset_signers from 0080, record_result_review from 0074, is_referenced_admin_file
--     from 0073, client_sees_deliverable from 0062, nexo_dataset_for_caller and nexo_datasets_for_caller from 0058
--     (grants as there);
--   DROP FUNCTION IF EXISTS admin.is_qc_reviewed_version(uuid), admin.sample_pairs_problem(uuid, jsonb, uuid), admin.qc_samples_well_formed(jsonb);
--   ALTER TABLE admin.checked_workbook DROP CONSTRAINT IF EXISTS checked_workbook_qc_round2,
--     DROP COLUMN IF EXISTS qc_samples, DROP COLUMN IF EXISTS qc_contract;
--   NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- ASTR4: what the attestation lists

-- A well formed list of samples: an array of distinct sample ids (uuid strings).
CREATE OR REPLACE FUNCTION admin.qc_samples_well_formed(p_list jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN jsonb_typeof(p_list) IS DISTINCT FROM 'array' THEN false ELSE
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_list) x
                 WHERE jsonb_typeof(x) <> 'string'
                    OR (x #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    AND (SELECT count(DISTINCT x #>> '{}') FROM jsonb_array_elements(p_list) x) = jsonb_array_length(p_list) END $$;
REVOKE EXECUTE ON FUNCTION admin.qc_samples_well_formed(jsonb) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE admin.checked_workbook ADD COLUMN IF NOT EXISTS qc_samples jsonb;
ALTER TABLE admin.checked_workbook ADD COLUMN IF NOT EXISTS qc_contract int;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'admin.checked_workbook'::regclass AND conname = 'checked_workbook_qc_round2') THEN
    ALTER TABLE admin.checked_workbook ADD CONSTRAINT checked_workbook_qc_round2
      CHECK ((qc_contract IS NULL OR qc_contract = 1)
             AND (qc_samples IS NULL OR (order_id IS NOT NULL AND admin.qc_samples_well_formed(qc_samples)))
             AND (qc_contract IS NULL OR order_id IS NULL OR (qc_samples IS NOT NULL AND qc_exclusions IS NOT NULL)));
  END IF;
END $do$;

-- ---------------------------------------------------------------- ASTR5: each injection's sample

-- What is wrong with a review's pairs (null: nothing): an array of {sampleName, sampleCode}, one per injection name and
-- one per sample, each a live sample of the order; with p_version (a planned batch's version), each pair an injection of
-- that version of exactly that sample.
CREATE OR REPLACE FUNCTION admin.sample_pairs_problem(p_order uuid, p_pairs jsonb, p_version uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE bad text;
BEGIN
  IF jsonb_typeof(p_pairs) IS DISTINCT FROM 'array' THEN
    RETURN 'the review must record which sample each injection of the file is (samplePairs); upload the file again';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_pairs) x
              WHERE jsonb_typeof(x) <> 'object' OR jsonb_typeof(x -> 'sampleName') IS DISTINCT FROM 'string'
                 OR jsonb_typeof(x -> 'sampleCode') IS DISTINCT FROM 'string')
     OR (SELECT count(DISTINCT x ->> 'sampleName') FROM jsonb_array_elements(p_pairs) x) <> jsonb_array_length(p_pairs)
     OR (SELECT count(DISTINCT x ->> 'sampleCode') FROM jsonb_array_elements(p_pairs) x) <> jsonb_array_length(p_pairs) THEN
    RETURN 'the review''s sample pairs must name each injection and each sample once; upload the file again';
  END IF;
  SELECT string_agg(x ->> 'sampleName', ', ' ORDER BY x ->> 'sampleName') INTO bad
    FROM jsonb_array_elements(p_pairs) x
   WHERE NOT EXISTS (SELECT 1 FROM admin.sample s WHERE s.order_id = p_order AND s.sample_code = x ->> 'sampleCode' AND s.archived_at IS NULL);
  IF bad IS NOT NULL THEN
    RETURN format('the injections %s are not paired with a live sample of this order; upload the file again', bad);
  END IF;
  IF p_version IS NOT NULL THEN
    SELECT string_agg(x ->> 'sampleName', ', ' ORDER BY x ->> 'sampleName') INTO bad
      FROM jsonb_array_elements(p_pairs) x
     WHERE NOT EXISTS (SELECT 1 FROM admin.injection i
                         JOIN admin.aliquot a ON a.id = i.aliquot_id
                         JOIN admin.sample s ON s.id = a.sample_id
                        WHERE i.batch_version_id = p_version AND i.sample_name = x ->> 'sampleName' AND i.sample_type = 'Unknown'
                          AND i.archived_at IS NULL AND i.requeued_at IS NULL
                          AND s.order_id = p_order AND s.sample_code = x ->> 'sampleCode' AND s.archived_at IS NULL);
    IF bad IS NOT NULL THEN
      RETURN format('the injections %s are not this order''s injections of those samples in the batch chosen (a repeat from another batch or version?); choose the batch this file came from', bad);
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION admin.sample_pairs_problem(uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 0074's record_result_review, plus the pairs' check above, under the same locks.
CREATE OR REPLACE FUNCTION admin.record_result_review(p_user uuid, p_order_id uuid, p_batch_id uuid, p_storage_path text, p_sha256 text,
                                                      p_file_name text, p_sciex_os_version text, p_processing_method text,
                                                      p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  batches uuid[];
  b admin.batch;
  vid uuid;
  problem text;
  rid uuid;
BEGIN
  IF p_user IS NULL OR coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'only lab staff (owner, admin, operator) may review results files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One upload per person at a time (two tabs, two orders): the earlier pending review is discarded under this lock.
  PERFORM pg_advisory_xact_lock(hashtext('admin.result_review'), hashtext(p_user::text));
  IF p_batch_id IS NOT NULL THEN
    SELECT * INTO b FROM admin.batch WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR b.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'batch % was not found or is archived; choose the batch this file came from again', p_batch_id
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  o := admin.lock_order(p_order_id);
  IF o.stage NOT IN ('registered', 'acquired', 'processed') THEN
    RAISE EXCEPTION 'order % is at %; choose a registered, acquired or processed order', o.code, replace(o.stage, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'the digest must be the lowercase hex SHA-256 of the file' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_storage_path IS NULL
     OR p_storage_path !~ ('^' || o.client_id::text || '/' || o.code || '/[0-9a-f-]{36}/[0-9a-f-]{36}-' || p_sha256 || '\.txt$') THEN
    RAISE EXCEPTION 'the file must be stored under its order at a reserved path (%/%/<id>/<id>-<sha256>.txt)', o.client_id, o.code
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM admin.result_review WHERE storage_path = p_storage_path)
     OR EXISTS (SELECT 1 FROM admin.result_file WHERE storage_path = p_storage_path) THEN
    RAISE EXCEPTION 'the path % is already used; upload the file again', p_storage_path USING ERRCODE = 'unique_violation';
  END IF;
  problem := admin.review_object_problem(p_storage_path, p_user);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF jsonb_typeof(p_summary) IS DISTINCT FROM 'object' OR jsonb_typeof(p_summary -> 'checks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the summary must be a JSON object with its checks' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  batches := admin.order_result_batches(o.id);
  IF p_batch_id IS NULL THEN
    IF cardinality(batches) > 0 THEN
      RAISE EXCEPTION 'order % is in batch %; choose the batch this file came from', o.code,
        (SELECT string_agg(name, ', ' ORDER BY name) FROM admin.batch WHERE id = ANY (batches))
        USING ERRCODE = 'cardinality_violation';
    END IF;
  ELSE
    IF NOT (p_batch_id = ANY (batches)) THEN
      RAISE EXCEPTION 'order % is not in batch % any more; choose the batch this file came from again', o.code, b.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF b.status NOT IN ('acquired', 'processed') THEN
      RAISE EXCEPTION 'batch % is %; mark it acquired before ingesting its results', b.name, replace(b.status, '_', ' ')
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF NOT b.imported THEN
      SELECT id INTO vid FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
      IF vid IS NULL OR NOT admin.order_in_version(o.id, vid) THEN
        RAISE EXCEPTION 'order % has no sample in the latest version of batch %; choose the batch this file came from', o.code, b.name
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    END IF;
  END IF;
  -- 0081 (round-2 review ASTR5): the pairs the server fixed (summary samplePairs, one per injection and per sample) name
  -- live samples of this order; with a planned batch, each pair is an injection of the batch version chosen, of that
  -- very sample (a repeat from another batch, or another version, is not this batch's injection of the order).
  problem := admin.sample_pairs_problem(o.id, p_summary -> 'samplePairs', CASE WHEN p_batch_id IS NOT NULL AND NOT b.imported THEN vid END);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE admin.result_review SET status = 'discarded', decided_at = now()
   WHERE created_by = p_user AND status = 'pending';
  INSERT INTO admin.result_review (created_by, order_id, storage_path, sha256, file_name, sciex_os_version, processing_method, summary,
                                   batch_id, batch_version_id, imported)
  VALUES (p_user, o.id, p_storage_path, p_sha256, nullif(btrim(p_file_name), ''), nullif(btrim(p_sciex_os_version), ''),
          nullif(btrim(p_processing_method), ''), p_summary, p_batch_id, vid, p_batch_id IS NULL)
  RETURNING id INTO rid;
  RETURN rid;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_result_review(uuid, uuid, uuid, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_result_review(uuid, uuid, uuid, text, text, text, text, text, jsonb) TO service_role;

-- ---------------------------------------------------------------- ASTR2/ASTR13/ASTR18: a version reviewed with the catalogue

-- Whether an order dataset or study dataset version was attested with the catalogue contract (an order's: with its
-- samples and decisions). No row: no. (Signing and releasing also require the results file's pairs, ASTR5.)
CREATE OR REPLACE FUNCTION admin.is_qc_reviewed_version(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.dataset d
                  WHERE d.id = p_id
                    AND EXISTS (SELECT 1 FROM admin.checked_workbook w
                                 WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.qc_contract = 1
                                   AND w.qc_samples IS NOT NULL AND w.qc_exclusions IS NOT NULL))
      OR EXISTS (SELECT 1 FROM admin.study_dataset sd
                  WHERE sd.id = p_id
                    AND EXISTS (SELECT 1 FROM admin.checked_workbook w
                                 WHERE w.study_id = sd.study_id AND w.version = sd.version AND w.sha256 = sd.sha256
                                   AND w.qc_contract = 1)) $$;
REVOKE EXECUTE ON FUNCTION admin.is_qc_reviewed_version(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 0080's record_checked_workbook, plus p_qc_samples and p_qc_contract (ASTR4): an order's attestation lists the samples
-- its workbook holds and the decisions written for them; every attestation names the catalogue contract (1). An older
-- caller (nine or ten arguments) is refused: its workbook was written before the contract.
DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb);
CREATE OR REPLACE FUNCTION admin.record_checked_workbook(p_user uuid, p_order_id uuid, p_study_id uuid, p_version int,
                                                        p_sha256 text, p_analysis_sha256 text, p_companion_sha256 text,
                                                        p_pseudonyms text[], p_result_file_id uuid DEFAULT NULL,
                                                        p_qc_exclusions jsonb DEFAULT NULL,
                                                        p_qc_samples jsonb DEFAULT NULL, p_qc_contract int DEFAULT NULL) RETURNS uuid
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
  -- 0081 (ASTR4): the catalogue contract the workbook was written with; an order's attestation lists its samples and
  -- the decisions written for them (each a sample of the list). Checked last: the older checks answer first.
  IF p_qc_contract IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'this workbook was not written with the QC reasons catalogue (contract 1); build it again from the current Admin'
      USING ERRCODE = '22023';
  END IF;
  IF p_study_id IS NOT NULL AND p_qc_samples IS NOT NULL THEN
    RAISE EXCEPTION 'a study''s checked workbook lists no order samples' USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL AND (p_qc_exclusions IS NULL OR p_qc_samples IS NULL OR NOT admin.qc_samples_well_formed(p_qc_samples)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_qc_exclusions) x WHERE NOT p_qc_samples @> jsonb_build_array(x ->> 'sample_id'))) THEN
    RAISE EXCEPTION 'an order''s checked workbook lists the samples it holds and the QC decisions written for them (each a sample of the workbook); build it again from the current Admin'
      USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_qc_samples) x
                                         WHERE NOT EXISTS (SELECT 1 FROM admin.sample s WHERE s.id = x::uuid AND s.order_id = p_order_id AND s.archived_at IS NULL)) THEN
    RAISE EXCEPTION 'a sample of this workbook is not a live sample of the order any more; build it again' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.checked_workbook (client_id, order_id, study_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id, qc_exclusions, qc_samples, qc_contract)
  VALUES (v_client, p_order_id, p_study_id, p_version, p_sha256, p_analysis_sha256, p_companion_sha256, p_user, 1, p_result_file_id, p_qc_exclusions, p_qc_samples, p_qc_contract)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb, jsonb, int) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid, jsonb, jsonb, int) TO service_role;

-- 0080's build_dataset, with its QC comparison now over the attested samples (ASTR4) and the pairs' check (ASTR5).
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
  cw_samples jsonb;
  cw_qc jsonb;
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
  -- 0081 (ASTR5): a results file accepted before each injection was paired with its sample at review is not built.
  IF jsonb_typeof(f.summary -> 'samplePairs') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'results file % was accepted before each injection was paired with its sample at review; upload and accept it again, then build', f.id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- 0081 (ASTR4): the samples the files hold are still the order's live samples, and the decisions written for them are
  -- the live ones of those same samples now, under the order lock (PT409: built again with them read again).
  SELECT w.qc_samples, w.qc_exclusions INTO cw_samples, cw_qc FROM admin.checked_workbook w
   WHERE w.order_id = o.id AND w.version = p_expected_version AND w.sha256 = p_sha256
     AND w.analysis_sha256 = p_analysis_sha256 AND w.companion_sha256 = p_companion_sha256
     AND w.checked_for = auth.uid() AND w.result_file_id = f.id AND w.qc_contract = 1
   ORDER BY w.created_at DESC LIMIT 1;
  IF cw_samples IS NULL OR cw_qc IS NULL THEN
    RAISE EXCEPTION 'these files were not checked with the QC reasons catalogue; build the dataset again from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(cw_samples) x
              WHERE NOT EXISTS (SELECT 1 FROM admin.sample s WHERE s.id = x::uuid AND s.order_id = o.id AND s.archived_at IS NULL)) THEN
    RAISE EXCEPTION 'a sample of these files was archived while they were built; build them again'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('sample_id', e.sample_id::text, 'reason', coalesce(e.public_reason, 'other')) ORDER BY e.sample_id::text), '[]'::jsonb)
    INTO live_qc
    FROM admin.exclusion e
   WHERE e.archived_at IS NULL AND cw_samples @> jsonb_build_array(e.sample_id::text);
  IF admin.qc_exclusions_canonical(cw_qc) IS DISTINCT FROM live_qc THEN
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

-- 0080's refuse_unpseudonymised (sign_dataset and both forms of release_dataset call it), with 0080's inference from
-- timestamps replaced by the checks below.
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
  -- 0081 (ASTR2, ASTR5, ASTR13): a version attested with the catalogue, its samples and its decisions, from a results file
  -- whose injections were paired at review. Nothing is inferred for an older version: it is built again.
  IF NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.id = d.result_file_id AND jsonb_typeof(f.summary -> 'samplePairs') = 'array') THEN
    RAISE EXCEPTION 'dataset v% was built from a results file accepted before each injection was paired with its sample at review: a FullName may have changed since. Accept the results file again, build a new version (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT admin.is_qc_reviewed_version(d.id) THEN
    RAISE EXCEPTION 'dataset v% was built before its QC decisions were written and attested with the closed list of reasons: its workbook may carry the lab''s own words, or none. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_unpseudonymised(admin.dataset) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR18: what the client reads

-- 0062's client side of the deliverable read rule, plus: a file of a version reviewed with the catalogue only. It decides
-- the row (deliverable_read), its object and so the download route. Same signature: policies and grants kept.
CREATE OR REPLACE FUNCTION admin.client_sees_deliverable(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL AND admin.is_client_member(auth.uid(), d.client_id)
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL
                    OR (admin.is_pseudonymised_version(d.dataset_id) AND d.confirmed_at IS NOT NULL
                        AND admin.is_qc_reviewed_version(d.dataset_id)
                        AND EXISTS (SELECT 1 FROM admin.dataset v
                                     WHERE v.id = d.dataset_id AND v.status = 'released' AND v.archived_at IS NULL))) $$;

-- 0058's two Nexo resolutions, plus in the client branch: a version reviewed with the catalogue only. Same signatures.
CREATE OR REPLACE FUNCTION admin.nexo_dataset_for_caller(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid,
                 caller uuid, caller_view text, members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.storage_path, d.sha256, d.client_id, who.uid, who.caller_view,
         c.nexo_access AND c.members_prepare
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
    JOIN admin.client c ON c.id = d.client_id
    CROSS JOIN LATERAL (
      SELECT auth.uid() AS uid,
             CASE WHEN admin.is_lab_staff(auth.uid()) THEN 'staff'
                  WHEN c.nexo_access AND admin.is_client_member(auth.uid(), d.client_id) THEN 'client' END AS caller_view
    ) who
   WHERE d.id = p_dataset_id
     AND d.status = 'released'
     AND d.archived_at IS NULL
     AND o.archived_at IS NULL
     AND who.uid IS NOT NULL
     AND who.caller_view IS NOT NULL
     AND (who.caller_view = 'staff' OR (admin.is_pseudonymised_version(d.id) AND admin.is_qc_reviewed_version(d.id)))
  UNION ALL
  SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256, sd.client_id, who.uid, who.caller_view,
         c.nexo_access AND c.members_prepare
    FROM admin.study_dataset sd
    JOIN admin.study s ON s.id = sd.study_id
    JOIN admin.client c ON c.id = sd.client_id
    CROSS JOIN LATERAL (
      SELECT auth.uid() AS uid,
             CASE WHEN admin.is_lab_staff(auth.uid()) THEN 'staff'
                  WHEN c.nexo_access AND admin.is_client_member(auth.uid(), sd.client_id) THEN 'client' END AS caller_view
    ) who
   WHERE sd.id = p_dataset_id
     AND admin.is_open_study_dataset(sd.id)
     AND s.archived_at IS NULL
     AND who.uid IS NOT NULL
     AND who.caller_view IS NOT NULL
     AND (who.caller_view = 'staff' OR (admin.is_pseudonymised_version(sd.id) AND admin.is_qc_reviewed_version(sd.id))) $$;

CREATE OR REPLACE FUNCTION admin.nexo_datasets_for_caller()
  RETURNS TABLE (dataset_id uuid, order_code text, version int, client_id uuid, client_name text, released_at timestamptz,
                 members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.client_id, c.name, d.released_at, c.nexo_access AND c.members_prepare
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
    JOIN admin.client c ON c.id = d.client_id
   WHERE d.status = 'released'
     AND d.archived_at IS NULL
     AND o.archived_at IS NULL
     AND auth.uid() IS NOT NULL
     AND (admin.is_lab_staff(auth.uid())
          OR (c.nexo_access AND admin.is_client_member(auth.uid(), d.client_id) AND admin.is_pseudonymised_version(d.id)
              AND admin.is_qc_reviewed_version(d.id)))
   ORDER BY o.code, d.version $$;

-- ---------------------------------------------------------------- ASTR3: signers' names

-- 0080's nexo_dataset_signers, plus: any display name holding "@" once normalised (NFKC) reads "Lab staff".
CREATE OR REPLACE FUNCTION admin.nexo_dataset_signers(p_dataset_id uuid)
  RETURNS TABLE (display_name text, role text, signed_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT CASE WHEN admin.looks_like_email_address(ls.display_name) OR strpos(normalize(coalesce(ls.display_name, ''), NFKC), '@') > 0 THEN 'Lab staff'
              ELSE coalesce(nullif(btrim(ls.display_name), ''), 'Lab staff') END, s.role, s.signed_at
    FROM admin.signature s
    LEFT JOIN admin.lab_staff ls ON ls.user_id = s.user_id
   WHERE s.dataset_id = p_dataset_id
     AND s.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM admin.nexo_dataset_for_caller(p_dataset_id))
   ORDER BY s.signed_at, s.id $$;
REVOKE EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) TO authenticated;

-- ---------------------------------------------------------------- ASTR17: a build's files while it records them

-- 0073's is_referenced_admin_file, plus: the digests of an attestation of the last hour. Same signature: the policies
-- that call it are kept.
CREATE OR REPLACE FUNCTION admin.is_referenced_admin_file(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT p_name IS NULL OR NOT admin.is_lab_writer() -- answers only lab writers; anyone else learns nothing
            OR EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = p_name)
            OR EXISTS (SELECT 1 FROM admin.result_review r WHERE r.storage_path = p_name AND r.status IN ('pending', 'accepted'))
            OR EXISTS (SELECT 1 FROM admin.deliverable d WHERE d.storage_path = p_name)
            OR EXISTS (SELECT 1 FROM admin.dataset d
                        WHERE d.storage_path = p_name OR d.companion_path = p_name
                           OR (split_part(p_name, '/', 3) = 'datasets'
                               AND split_part(p_name, '/', 4) IN (d.sha256, d.analysis_sha256, d.companion_sha256)))
            -- 0081 (ASTR17): a digest the Admin server attested in the last hour, whose build may still be recording it
            OR (split_part(p_name, '/', 3) = 'datasets'
                AND EXISTS (SELECT 1 FROM admin.checked_workbook w
                             WHERE w.order_id IS NOT NULL AND w.created_at > now() - interval '60 minutes'
                               AND split_part(p_name, '/', 4) IN (w.sha256, w.analysis_sha256, w.companion_sha256))) $$;

NOTIFY pgrst, 'reload schema';
