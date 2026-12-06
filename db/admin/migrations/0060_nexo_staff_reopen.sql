-- Staff read for reopening an existing Nexo project (2026-12-05). 0001-0059 are never edited.
--
-- The collaboration sidecar rebuilds an EXISTING project's dataset session for a person it found to be lab staff
-- (Quick check 2 of docs/admin/nexo-client-enable-checklist.md). The board may sit on a version retired since
-- (superseded or withdrawn), which the released-only admin.nexo_dataset (0009, 0048, 0057) no longer answers. The
-- Nexo API then asks, with the nexo_reader token, admin.nexo_dataset_reopen(p_dataset_id, p_actor)
-- (frontends/nexo-api/datasets.R api_dataset_admin(reopen = TRUE)):
--   - it answers any version that was ever released (an order dataset released, superseded or withdrawn; any study
--     dataset version, withdrawn included), with 0057's row shape, but only while p_actor is lab staff
--     (admin.is_lab_staff, evaluated at the call); anyone else, an unknown or a null actor, a version never released and
--     an unknown id get no row, as the released-only reader answers an unknown dataset;
--   - every answered read writes one admin.audit_event row: entity 'nexo_staff_reopen' (audit_event has no event column
--     and its action is INSERT or UPDATE), entity_id the dataset, actor p_actor, client_id the dataset's client, after
--     the kind, version and status read. audit_event keeps its policies: lab staff read it, nobody else.
--   - it updates and deletes nothing.
-- Storage: admin_files_nexo_reopen_read lets nexo_reader download (authenticated download only, as 0009) the workbook of
-- such a version only within 5 minutes after an audited reopen of it whose actor is still lab staff. Without that row,
-- 0009's policy alone applies: withdrawal and supersession stay immediate. nexo_reader still reads no admin table: the
-- policy calls admin.is_nexo_reopen_object (SECURITY DEFINER, EXECUTE for nexo_reader only).
-- Running it twice is harmless.

CREATE OR REPLACE FUNCTION admin.nexo_dataset_reopen(p_dataset_id uuid, p_actor uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  r record;
BEGIN
  IF p_dataset_id IS NULL OR p_actor IS NULL OR NOT admin.is_lab_staff(p_actor) THEN
    RETURN;
  END IF;
  SELECT x.* INTO r FROM (
    SELECT d.id, o.code, d.version, d.storage_path, d.sha256, d.client_id, 'order'::text AS kind, d.status
      FROM admin.dataset d
      JOIN admin."order" o ON o.id = d.order_id
     WHERE d.id = p_dataset_id
       AND d.status IN ('released', 'superseded', 'withdrawn')
    UNION ALL
    SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256, sd.client_id, 'study'::text, sd.status
      FROM admin.study_dataset sd
      JOIN admin.study s ON s.id = sd.study_id
     WHERE sd.id = p_dataset_id) x;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, after)
    VALUES (p_actor, r.client_id, 'nexo_staff_reopen', r.id, 'INSERT',
            jsonb_build_object('kind', r.kind, 'version', r.version, 'status', r.status));
  dataset_id := r.id; order_code := r.code; version := r.version; storage_path := r.storage_path;
  sha256 := r.sha256; client_id := r.client_id;
  RETURN NEXT;
END $$;

-- Evaluated inside the storage policy below, with the caller's privileges (hence EXECUTE for nexo_reader).
CREATE OR REPLACE FUNCTION admin.is_nexo_reopen_object(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (
    SELECT 1
      FROM (SELECT d.id FROM admin.dataset d
             WHERE d.storage_path = p_name AND d.status IN ('released', 'superseded', 'withdrawn')
            UNION ALL
            SELECT sd.id FROM admin.study_dataset sd WHERE sd.storage_path = p_name) v
      JOIN admin.audit_event a ON a.entity = 'nexo_staff_reopen' AND a.entity_id = v.id
     WHERE a.created_at >= now() - interval '5 minutes'
       AND admin.is_lab_staff(a.actor)) $$;

REVOKE EXECUTE ON FUNCTION admin.nexo_dataset_reopen(uuid, uuid), admin.is_nexo_reopen_object(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_dataset_reopen(uuid, uuid), admin.is_nexo_reopen_object(text) TO nexo_reader;

-- Same operation filter as 0009's admin_files_nexo_read: the authenticated download, nothing else.
DROP POLICY IF EXISTS admin_files_nexo_reopen_read ON storage.objects;
CREATE POLICY admin_files_nexo_reopen_read ON storage.objects FOR SELECT TO nexo_reader
  USING (bucket_id = 'admin-files'
         AND current_setting('storage.operation', true) = 'storage.object.get_authenticated'
         AND admin.is_nexo_reopen_object(name));

NOTIFY pgrst, 'reload schema';
