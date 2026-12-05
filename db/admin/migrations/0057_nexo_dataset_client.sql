-- admin.nexo_dataset also answers the dataset's client (2026-12-05). 0001-0056 are never edited.
--
-- The Nexo API opens a collaboration project's dataset with the nexo_reader token, whatever the project's workspace.
-- The collaboration sidecar already checks the dataset against the person and the workspace (admin.nexo_dataset_for_caller);
-- with the client in this answer the API refuses, on its own, a project of one client's workspace a dataset of another
-- (frontends/nexo-api/datasets.R api_dataset_admin).
--
-- Same rows as 0048 (both branches unchanged), one more last column, client_id: admin.dataset.client_id for an order
-- dataset, admin.study_dataset.client_id for a study dataset. A new result type needs DROP and CREATE (OR REPLACE cannot
-- change it), so the grants are given again exactly as 0009: EXECUTE to nexo_reader only. Running it twice is harmless.
-- Nothing depends on the function (the admin-files policy calls admin.is_nexo_object, which is untouched).

DROP FUNCTION IF EXISTS admin.nexo_dataset(uuid);
CREATE FUNCTION admin.nexo_dataset(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.storage_path, d.sha256, d.client_id
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
   WHERE d.id = p_dataset_id
     AND d.status = 'released'
     AND d.archived_at IS NULL
  UNION ALL
  SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256, sd.client_id
    FROM admin.study_dataset sd
    JOIN admin.study s ON s.id = sd.study_id
   WHERE sd.id = p_dataset_id
     AND admin.is_open_study_dataset(sd.id) $$;

REVOKE EXECUTE ON FUNCTION admin.nexo_dataset(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_dataset(uuid) TO nexo_reader;

NOTIFY pgrst, 'reload schema';
