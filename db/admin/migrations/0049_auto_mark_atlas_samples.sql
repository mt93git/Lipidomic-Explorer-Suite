-- Admin selects live-neutrophil samples after visit assignment. Lock each sample as the manual
-- toggle does so checking for a previous unmark and marking through the audited RPC are atomic.
CREATE OR REPLACE FUNCTION admin.auto_mark_atlas_samples(p_sample_ids uuid[]) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE sample_id_to_mark uuid;
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');

  FOR sample_id_to_mark IN
    SELECT x.id FROM admin.sample x
    JOIN admin.visit v ON v.id = x.visit_id AND v.archived_at IS NULL
    JOIN admin.patient p ON p.id = v.patient_id AND p.archived_at IS NULL
    WHERE x.id = ANY(p_sample_ids) AND x.archived_at IS NULL
      AND (p.code || '-D' || v.day) ~ '^([A-Za-z]+)-?(\d+)-D(\d+)$'
    ORDER BY x.id FOR UPDATE OF x
  LOOP
    -- An existing row is either already marked or has unmarked_at set by staff.
    IF NOT EXISTS (
      SELECT FROM admin.sample_destination
      WHERE sample_id = sample_id_to_mark AND destination = 'behaviour_atlas'
    ) THEN
      PERFORM admin.set_sample_destination(sample_id_to_mark, 'behaviour_atlas', true);
    END IF;
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION admin.auto_mark_atlas_samples(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.auto_mark_atlas_samples(uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
