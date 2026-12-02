-- Study datasets (2026-11-30): one workbook per follow-up study that grows by versions and that Nexo opens like any
-- Admin dataset (docs/integration/admin-nexo-open.md, "Study datasets"). 0001-0047 are never edited; everything here is
-- additive, and order datasets behave exactly as before.
--
-- 1. admin.study_dataset: version N of a study's combined workbook. v1 = the released, current datasets of the study's
--    orders at that time; v(N+1) = the study's released, current order datasets again, which must keep every order of
--    vN (a version only adds orders; an order whose dataset was superseded comes in with its newer version). The row
--    lists the order datasets it combines (source_dataset_ids), the workbook's admin-files path and sha256, its sample
--    and lipid counts, who published it and when. No new signatures: every source is already a signed release.
--    status 'released' or 'withdrawn' (withdrawal also archives the row); nothing else of a row ever changes.
-- 2. admin.publish_study_dataset (lab writers: Owner, Admin, Operator) is the only way in; it checks the sources against
--    the database, the version (PT409 when another publish took it) and the path. admin.withdraw_study_dataset (an
--    eligible release signer, as withdraw_dataset) is the only way out.
-- 3. Nexo: admin.nexo_dataset and admin.nexo_dataset_for_caller also answer for a released, unwithdrawn study dataset
--    none of whose sources was withdrawn (order_code = the study code, e.g. STD001; version = its version), with the same
--    columns and grants; admin.is_nexo_object, which the nexo_reader storage policy (0009) evaluates, also lets that
--    dataset's storage_path be downloaded. An order dataset gets exactly the rows it got before.
-- 4. admin-files: lab writers may upload <client_id>/<STDnnn>/study-datasets/<sha256>/study-dataset-v<N>.xlsx of a live
--    study of that client, and remove such an object while no study dataset records it (a failed publish's upload,
--    as 0012 does for order datasets).
-- Reads: lab staff of the client (the panel is lab staff only). Audited (zz_audit); nothing is deleted.

-- ---------------------------------------------------------------- 1. table

CREATE TABLE admin.study_dataset (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  archived_at        timestamptz,
  archived_reason    text,
  client_id          uuid NOT NULL REFERENCES admin.client,
  study_id           uuid NOT NULL,
  version            int NOT NULL CHECK (version > 0),
  storage_path       text NOT NULL UNIQUE,
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  source_dataset_ids uuid[] NOT NULL CHECK (cardinality(source_dataset_ids) > 0 AND array_position(source_dataset_ids, NULL) IS NULL),
  sample_count       int CHECK (sample_count >= 0),
  lipid_count        int CHECK (lipid_count >= 0),
  status             text NOT NULL DEFAULT 'released' CHECK (status IN ('released', 'withdrawn')),
  released_at        timestamptz NOT NULL DEFAULT now(),
  released_by        uuid REFERENCES auth.users,
  UNIQUE (study_id, version),
  UNIQUE (id, client_id),
  FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL)),
  CHECK ((status = 'withdrawn') = (archived_at IS NOT NULL))
);
CREATE INDEX study_dataset_study ON admin.study_dataset (study_id);

-- A published version is frozen: only released → withdrawn (with archived_at and archived_reason) may happen.
CREATE FUNCTION admin.freeze_study_dataset() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF (NEW.id, NEW.created_at, NEW.client_id, NEW.study_id, NEW.version, NEW.storage_path, NEW.sha256, NEW.source_dataset_ids,
      NEW.sample_count, NEW.lipid_count, NEW.released_at, NEW.released_by)
     IS DISTINCT FROM
     (OLD.id, OLD.created_at, OLD.client_id, OLD.study_id, OLD.version, OLD.storage_path, OLD.sha256, OLD.source_dataset_ids,
      OLD.sample_count, OLD.lipid_count, OLD.released_at, OLD.released_by)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'released' AND NEW.status = 'withdrawn'))
     OR (OLD.status = 'withdrawn' AND (NEW.archived_at, NEW.archived_reason) IS DISTINCT FROM (OLD.archived_at, OLD.archived_reason)) THEN
    RAISE EXCEPTION 'a published study dataset version is frozen; publish a new version instead' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER frozen_version BEFORE UPDATE ON admin.study_dataset FOR EACH ROW EXECUTE FUNCTION admin.freeze_study_dataset();

CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.study_dataset FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.study_dataset FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.study_dataset FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.study_dataset ENABLE ROW LEVEL SECURITY;
CREATE POLICY study_dataset_read ON admin.study_dataset FOR SELECT TO authenticated
  USING (admin.is_lab_staff(auth.uid()) AND admin.can_read_client(client_id));
REVOKE ALL ON admin.study_dataset FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.study_dataset TO authenticated;

-- ---------------------------------------------------------------- 2. publish and withdraw

-- Where version N of a study's workbook lives in admin-files (the app builds the same path).
CREATE FUNCTION admin.study_dataset_path(p_client_id uuid, p_study_code text, p_sha256 text, p_version int) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p_client_id::text || '/' || p_study_code || '/study-datasets/' || p_sha256 || '/study-dataset-v' || p_version || '.xlsx' $$;

-- The study's order datasets a new version must combine: per live order of the study, its released, current version.
CREATE FUNCTION admin.study_current_sources(p_study_id uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(array_agg(d.id ORDER BY d.id), '{}')
    FROM admin.dataset d JOIN admin."order" o ON o.id = d.order_id
   WHERE o.study_id = p_study_id AND o.archived_at IS NULL AND d.status = 'released' AND d.archived_at IS NULL $$;

CREATE FUNCTION admin.publish_study_dataset(p_study_id uuid, p_expected_version int, p_storage_path text, p_sha256 text,
                                            p_source_dataset_ids uuid[], p_sample_count int, p_lipid_count int) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; next_version int; v_sources uuid[]; current uuid[]; prev admin.study_dataset; dropped text; new_id uuid;
BEGIN
  PERFORM admin.require_lab_writer('publish study datasets');
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE; -- one publish per study at a time
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.study_dataset WHERE study_id = s.id;
  IF p_expected_version IS DISTINCT FROM next_version THEN
    RAISE EXCEPTION 'version % of % was taken by another publish; build it again as v%', p_expected_version, s.code, next_version USING ERRCODE = 'PT409';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'p_sha256 must be a SHA-256' USING ERRCODE = '22023'; END IF;
  IF p_storage_path IS DISTINCT FROM admin.study_dataset_path(s.client_id, s.code, p_sha256, next_version) THEN
    RAISE EXCEPTION 'the workbook must be stored at %', admin.study_dataset_path(s.client_id, s.code, p_sha256, next_version) USING ERRCODE = '22023';
  END IF;
  IF p_sample_count IS NULL OR p_sample_count < 1 OR p_lipid_count IS NULL OR p_lipid_count < 1 THEN
    RAISE EXCEPTION 'a study dataset needs its sample and lipid counts' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_sources FROM unnest(p_source_dataset_ids) x WHERE x IS NOT NULL;
  current := admin.study_current_sources(s.id);
  IF cardinality(current) = 0 THEN
    RAISE EXCEPTION '% has no released order dataset yet', s.code USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_sources IS DISTINCT FROM current OR cardinality(p_source_dataset_ids) <> cardinality(v_sources) THEN
    RAISE EXCEPTION 'the sources must be the released, current datasets of %''s orders; reload and build again', s.code USING ERRCODE = '22023';
  END IF;

  SELECT * INTO prev FROM admin.study_dataset WHERE study_id = s.id AND status = 'released' ORDER BY version DESC LIMIT 1;
  IF FOUND THEN
    IF (SELECT array_agg(x ORDER BY x) FROM unnest(prev.source_dataset_ids) x) = v_sources THEN
      RAISE EXCEPTION 'nothing new since v% of %: no order dataset was released since', prev.version, s.code USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    -- A version only adds: every order of the previous one must still be there (its current dataset, perhaps newer).
    SELECT string_agg(DISTINCT o.code, ', ' ORDER BY o.code) INTO dropped
      FROM admin.dataset d JOIN admin."order" o ON o.id = d.order_id
     WHERE d.id = ANY (prev.source_dataset_ids)
       AND NOT EXISTS (SELECT 1 FROM admin.dataset n WHERE n.id = ANY (v_sources) AND n.order_id = d.order_id);
    IF dropped IS NOT NULL THEN
      RAISE EXCEPTION 'v% of % holds % with no released dataset now; a version only adds orders', prev.version, s.code, dropped
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;

  INSERT INTO admin.study_dataset (client_id, study_id, version, storage_path, sha256, source_dataset_ids, sample_count, lipid_count, released_by)
  VALUES (s.client_id, s.id, next_version, p_storage_path, p_sha256, p_source_dataset_ids, p_sample_count, p_lipid_count, auth.uid())
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;

CREATE FUNCTION admin.withdraw_study_dataset(p_study_dataset_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE sd admin.study_dataset;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'withdrawing a study dataset needs a reason' USING ERRCODE = '22023'; END IF;
  SELECT * INTO sd FROM admin.study_dataset WHERE id = p_study_dataset_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'study dataset % not found', p_study_dataset_id USING ERRCODE = 'no_data_found'; END IF;
  IF sd.status <> 'released' THEN RAISE EXCEPTION 'this study dataset version is already withdrawn' USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  UPDATE admin.study_dataset SET status = 'withdrawn', archived_at = now(), archived_reason = btrim(p_reason) WHERE id = sd.id;
END $$;

-- ---------------------------------------------------------------- 3. Nexo

-- A study dataset Nexo may open: released, not withdrawn, and none of the order datasets it combines was withdrawn.
CREATE FUNCTION admin.is_open_study_dataset(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.study_dataset sd
                  WHERE sd.id = p_id AND sd.status = 'released' AND sd.archived_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM admin.dataset d WHERE d.id = ANY (sd.source_dataset_ids) AND d.status = 'withdrawn')) $$;

-- Same signature and result type as 0009, so OR REPLACE keeps its grants (EXECUTE to nexo_reader only). The first
-- branch is 0009's query unchanged.
CREATE OR REPLACE FUNCTION admin.nexo_dataset(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.storage_path, d.sha256
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
   WHERE d.id = p_dataset_id
     AND d.status = 'released'
     AND d.archived_at IS NULL
  UNION ALL
  SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256
    FROM admin.study_dataset sd
    JOIN admin.study s ON s.id = sd.study_id
   WHERE sd.id = p_dataset_id
     AND admin.is_open_study_dataset(sd.id) $$;

CREATE OR REPLACE FUNCTION admin.is_nexo_object(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.dataset d
                  WHERE d.storage_path = p_name AND d.status = 'released' AND d.archived_at IS NULL)
      OR EXISTS (SELECT 1 FROM admin.study_dataset sd
                  WHERE sd.storage_path = p_name AND admin.is_open_study_dataset(sd.id)) $$;

-- 0024's function, its first branch unchanged; a study dataset follows the same caller rule with its study's client.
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
     AND who.caller_view IS NOT NULL $$;

-- ---------------------------------------------------------------- 4. admin-files

-- <client_id>/<STDnnn>/study-datasets/<sha256>/study-dataset-v<N>.xlsx of a live study of that client.
CREATE FUNCTION admin.is_study_files_path(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT coalesce(p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/STD[0-9]{3,}/study-datasets/[0-9a-f]{64}/study-dataset-v[1-9][0-9]{0,5}\.xlsx$', false)
              AND EXISTS (SELECT 1 FROM admin.study s
                           WHERE s.client_id::text = split_part(p_name, '/', 1) AND s.code = split_part(p_name, '/', 2)
                             AND s.archived_at IS NULL) $$;
-- Answers only lab writers (anyone else learns nothing), like 0012's is_referenced_admin_file.
CREATE FUNCTION admin.is_referenced_study_file(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT p_name IS NULL OR NOT admin.is_lab_writer() OR EXISTS (SELECT 1 FROM admin.study_dataset WHERE storage_path = p_name) $$;

CREATE POLICY admin_files_study_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'admin-files' AND admin.is_lab_writer() AND admin.is_study_files_path(name));
CREATE POLICY admin_files_study_orphan_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'admin-files' AND admin.is_lab_writer() AND admin.is_study_files_path(name)
         AND NOT admin.is_referenced_study_file(name));

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.freeze_study_dataset(), admin.study_dataset_path(uuid, text, text, int),
  admin.study_current_sources(uuid), admin.publish_study_dataset(uuid, int, text, text, uuid[], int, int),
  admin.withdraw_study_dataset(uuid, text), admin.is_open_study_dataset(uuid), admin.is_study_files_path(text),
  admin.is_referenced_study_file(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.publish_study_dataset(uuid, int, text, text, uuid[], int, int), admin.withdraw_study_dataset(uuid, text)
  TO authenticated;
-- Evaluated inside the two storage policies above, with the caller's privileges.
GRANT EXECUTE ON FUNCTION admin.is_study_files_path(text), admin.is_referenced_study_file(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
