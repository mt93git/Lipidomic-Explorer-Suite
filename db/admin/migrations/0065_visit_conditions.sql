-- A tube's conditions (Receive a tube, step 4; asked for by the project owner, 2026-12-07): the assay's conditions typed
-- when the tube is received (as the Atlas file name types them, e.g. Vehicle TL0259), printed on the tube's label in its
-- one code (<patient>-D<day>-Vehicle-TL0259).
--
-- They live in their own table, admin.visit_condition, as the tube's comment does (0054): admin.visit gets no new column
-- (a client member read the visit rows of its own client before 0056). One row per visit at most: the conditions (one to
-- six, each 1-30 characters of letters, digits and +, so the label's hyphen stays its only separator), who set them and
-- when. Only lab staff read it (admin.is_lab_staff), and nobody writes it directly: the app role holds SELECT only.
-- admin.set_visit_conditions is its only writer, for the roles that receive tubes (admin.require_lab_writer); it refuses
-- a run that looks like a medical record number (admin.looks_like_mrn) without repeating it. The first conditions of a
-- visit stay: a second reception of the same draw keeps them (as it keeps the visit's reception date and token), and
-- the answer is what is stored. No row is ever deleted. The audit trigger is not attached, as for the comment.
-- 0001-0064 are never edited.

CREATE TABLE IF NOT EXISTS admin.visit_condition (
  visit_id   uuid PRIMARY KEY REFERENCES admin.visit,
  conditions text[] NOT NULL,
  set_by     uuid REFERENCES auth.users,
  set_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT visit_condition_count CHECK (cardinality(conditions) BETWEEN 1 AND 6),
  -- Every condition is 1-30 characters of letters, digits and + (no element may hold the "_" used to join them here).
  CONSTRAINT visit_condition_text CHECK (array_to_string(conditions, '_', '') ~ '^[A-Za-z0-9+]{1,30}(_[A-Za-z0-9+]{1,30}){0,5}$')
);
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.visit_condition FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.visit_condition FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
ALTER TABLE admin.visit_condition ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS visit_condition_read ON admin.visit_condition;
CREATE POLICY visit_condition_read ON admin.visit_condition FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.visit_condition FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.visit_condition TO authenticated;

CREATE OR REPLACE FUNCTION admin.set_visit_conditions(p_visit_id uuid, p_conditions text[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; v_stored text[];
BEGIN
  PERFORM admin.require_lab_writer('set a tube''s conditions');
  IF coalesce(cardinality(p_conditions), 0) = 0 THEN
    RAISE EXCEPTION 'Type at least one condition' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_conditions) > 6 THEN
    RAISE EXCEPTION 'Six conditions at most' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE char_length(t) > 30) THEN
    RAISE EXCEPTION 'A condition is 30 characters at most' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE t IS NULL OR t !~ '^[A-Za-z0-9+]+$') THEN
    RAISE EXCEPTION 'A condition is letters, digits and + only' USING ERRCODE = '22023';
  END IF;
  -- Letters, digits and + only (ASCII), so the record-number check reads them as the browser does.
  IF admin.looks_like_mrn(array_to_string(p_conditions, ' ')) OR admin.looks_like_mrn(array_to_string(p_conditions, '_')) THEN
    RAISE EXCEPTION 'The conditions must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051).
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: its conditions cannot change' USING ERRCODE = '55000';
  END IF;
  INSERT INTO admin.visit_condition (visit_id, conditions, set_by, set_at)
  VALUES (p_visit_id, p_conditions, auth.uid(), clock_timestamp())
  ON CONFLICT (visit_id) DO NOTHING;
  SELECT conditions INTO STRICT v_stored FROM admin.visit_condition WHERE visit_id = p_visit_id;
  RETURN jsonb_build_object('conditions', to_jsonb(v_stored));
END $$;

REVOKE EXECUTE ON FUNCTION admin.set_visit_conditions(uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_conditions(uuid, text[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
