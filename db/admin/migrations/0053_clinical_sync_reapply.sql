-- The clinical workbook sync can apply the same workbook again (2026-12-04). 0001-0052 are never edited.
--
-- The hourly sync applied a workbook only when its hash differed from the last applied one. A patient registered AFTER
-- the workbook's last change (its first tube received, or a history load) therefore stayed "Pending clinical" until the
-- clinicians edited the workbook again, although its row was already there. The same happened to a pending tube and
-- to anything a newer reader learnt to read.
--
-- admin.sync_clinical_workbook gains p_force (default false: every existing call behaves as before). With p_force and
-- the last applied hash, the rows are applied again (apply_clinical_rows only fills empty values, so nothing stored
-- is ever changed); when that fills nothing, the function answers {unchanged: true} and leaves no trace: no audit row,
-- the workbook's applied time untouched. The app decides when to ask: only when its preview says a field, a day or a
-- collection time would be filled (frontends/admin/src/lib/data/clinical-sync.ts).
--
-- A new parameter is a new signature: the three-argument function is dropped and created again with four, same
-- language, definer, search_path and grants (service role only, as 0047).
DROP FUNCTION admin.sync_clinical_workbook(uuid, jsonb, text);

CREATE FUNCTION admin.sync_clinical_workbook(p_client_id uuid, p_rows jsonb, p_sha256 text, p_force boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; result jsonb; open_ids uuid[]; completed jsonb; same boolean;
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  same := admin.last_clinical_sha(c.id) IS NOT DISTINCT FROM p_sha256;
  IF same AND NOT coalesce(p_force, false) THEN RETURN jsonb_build_object('unchanged', true); END IF;
  SELECT coalesce(array_agg(id), '{}') INTO open_ids FROM admin.patient WHERE client_id = c.id AND status <> 'complete' AND archived_at IS NULL;
  result := admin.apply_clinical_rows(c.id, p_rows);
  SELECT coalesce(jsonb_agg(code ORDER BY code), '[]') INTO completed FROM admin.patient WHERE id = ANY (open_ids) AND status = 'complete';
  -- The same workbook applied again that filled nothing: as if it had not been asked.
  IF same AND (result ->> 'patients_updated')::int = 0 AND (result ->> 'visits_dated')::int = 0 AND (result ->> 'times_set')::int = 0
     AND jsonb_array_length(completed) = 0 THEN
    RETURN jsonb_build_object('unchanged', true);
  END IF;
  INSERT INTO admin.clinical_workbook AS w (client_id, sha256, applied_at, applied_by) VALUES (c.id, p_sha256, now(), NULL)
  ON CONFLICT (client_id, sha256) WHERE study_id IS NULL DO UPDATE SET applied_at = now(), applied_by = NULL;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (NULL, c.id, 'workbook_sync', c.id, 'INSERT', NULL, jsonb_build_object('by', 'workbook-sync', 'sha256', p_sha256) || result);
  RETURN jsonb_build_object('unchanged', false, 'completed', completed) || result;
END $$;

REVOKE EXECUTE ON FUNCTION admin.sync_clinical_workbook(uuid, jsonb, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.sync_clinical_workbook(uuid, jsonb, text, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
