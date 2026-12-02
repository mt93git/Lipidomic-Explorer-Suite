-- Where a derived sample goes besides the lab's own analysis (2026-11-30). 0001-0043 are never edited; this is additive.
--
-- admin.sample_destination: one row per sample and destination. The only destination for now is 'behaviour_atlas'
-- (the sample goes to the Behaviour Atlas). The Atlas names a sample by its draw, "<patient pseudonym>-D<day>"
-- (Yale-012-D5), computed from the sample's visit (0043) and never typed; it must match the Atlas pattern
-- ^([A-Za-z]+)-?(\d+)-D(\d+)$, so a sample without a visit, a pseudonym the pattern does not read or a negative day
-- cannot be marked. Same rule as atlasCode in frontends/admin/src/lib/study.ts.
-- Nothing is deleted: unmarking sets unmarked_at/unmarked_by, marking again clears them and records who marked it.
-- Reads: lab staff and the client's own members (can_read_client), as for samples. Writes: lab writers (Owner, Admin,
-- Operator) only, through admin.set_sample_destination; every insert and update is audited (zz_audit).

CREATE TABLE admin.sample_destination (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  client_id   uuid NOT NULL REFERENCES admin.client,
  sample_id   uuid NOT NULL,
  destination text NOT NULL CHECK (destination IN ('behaviour_atlas')),
  marked_by   uuid REFERENCES auth.users,
  marked_at   timestamptz NOT NULL DEFAULT now(),
  unmarked_by uuid REFERENCES auth.users,
  unmarked_at timestamptz,
  UNIQUE (sample_id, destination),
  FOREIGN KEY (sample_id, client_id) REFERENCES admin.sample (id, client_id)
);
CREATE INDEX sample_destination_client ON admin.sample_destination (client_id);

CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.sample_destination FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.sample_destination FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.sample_destination FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.sample_destination ENABLE ROW LEVEL SECURITY;
CREATE POLICY sample_destination_read ON admin.sample_destination FOR SELECT TO authenticated USING (admin.can_read_client(client_id));
REVOKE ALL ON admin.sample_destination FROM PUBLIC, anon, authenticated;
GRANT SELECT ON admin.sample_destination TO authenticated;

-- Mark (p_on true) or unmark a sample for a destination. Marking needs a live sample whose visit gives a valid Atlas
-- code; unmarking always works. Setting what is already set changes nothing (and writes no audit row).
CREATE FUNCTION admin.set_sample_destination(p_sample_id uuid, p_destination text, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE x admin.sample; d admin.sample_destination; v_code text;
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');
  IF p_destination IS DISTINCT FROM 'behaviour_atlas' THEN
    RAISE EXCEPTION 'unknown sample destination %', p_destination USING ERRCODE = '22023';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the sample goes there' USING ERRCODE = '22023'; END IF;
  SELECT * INTO x FROM admin.sample WHERE id = p_sample_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sample % not found', p_sample_id USING ERRCODE = 'no_data_found'; END IF;
  SELECT * INTO d FROM admin.sample_destination WHERE sample_id = x.id AND destination = p_destination;

  IF NOT p_on THEN
    IF d.id IS NOT NULL AND d.unmarked_at IS NULL THEN
      UPDATE admin.sample_destination SET unmarked_at = now(), unmarked_by = auth.uid() WHERE id = d.id;
    END IF;
    RETURN;
  END IF;

  IF x.archived_at IS NOT NULL THEN RAISE EXCEPTION 'sample % is archived', x.sample_code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF x.visit_id IS NULL THEN
    RAISE EXCEPTION 'sample % is not linked to a visit (patient and day); it has no Atlas code', x.sample_code USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT p.code || '-D' || v.day INTO v_code FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE v.id = x.visit_id;
  IF v_code !~ '^([A-Za-z]+)-?(\d+)-D(\d+)$' THEN
    RAISE EXCEPTION 'the Atlas code % of sample % does not match the Atlas pattern (letters, digits, -D and a day of 0 or more)', v_code, x.sample_code
      USING ERRCODE = 'check_violation';
  END IF;

  IF d.id IS NULL THEN
    INSERT INTO admin.sample_destination (client_id, sample_id, destination, marked_by) VALUES (x.client_id, x.id, p_destination, auth.uid());
  ELSIF d.unmarked_at IS NOT NULL THEN
    UPDATE admin.sample_destination SET unmarked_at = NULL, unmarked_by = NULL, marked_at = now(), marked_by = auth.uid() WHERE id = d.id;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.set_sample_destination(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_sample_destination(uuid, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
