-- W4c (risk 25, F3 of the staging run, 2026-12-09): quality-control exclusions and signers reach Nexo. The exclusions travel
-- in the frozen workbook itself (Metadata qc_excluded / qc_exclusion_reason, written by the Admin server at build time,
-- frontends/admin src/lib/data/release.ts); nothing here changes them. This migration adds only what Nexo's API cannot read
-- today: the signers of the dataset version it opens, for the header of Nexo's Prepare (frontends/nexo-api/datasets.R).
-- 0001-0077 are never edited; no function is replaced, no table or grant of another function changes.
--
-- admin.nexo_dataset_signers(p_dataset_id): the live signatures (admin.signature, archived_at null) of that version, as
-- (display_name, role, signed_at) in signing order, and only when admin.nexo_dataset_for_caller (0058, the latest body)
-- answers the caller a row for that version: lab staff; an active member of the version's client with Nexo on, for a
-- version built with pseudonyms. Anyone else, and a version Nexo does not open, get no row; a version without
-- signatures (a study version) gets no row too. display_name is the signer's lab_staff.display_name, "Lab staff" when
-- blank; never the note, the retraction reason, a user id or an email (0059 Review 9a keeps notes staff-only).
-- Replay-safe: CREATE OR REPLACE, REVOKE/GRANT repeat harmlessly.
--
-- Rollback (nothing else depends on it; Nexo's API then leaves signers out, as when Admin cannot answer):
--   DROP FUNCTION IF EXISTS admin.nexo_dataset_signers(uuid);
--   NOTIFY pgrst, 'reload schema';

CREATE OR REPLACE FUNCTION admin.nexo_dataset_signers(p_dataset_id uuid)
  RETURNS TABLE (display_name text, role text, signed_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(nullif(btrim(ls.display_name), ''), 'Lab staff'), s.role, s.signed_at
    FROM admin.signature s
    LEFT JOIN admin.lab_staff ls ON ls.user_id = s.user_id
   WHERE s.dataset_id = p_dataset_id
     AND s.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM admin.nexo_dataset_for_caller(p_dataset_id))
   ORDER BY s.signed_at, s.id $$;

REVOKE EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_dataset_signers(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
