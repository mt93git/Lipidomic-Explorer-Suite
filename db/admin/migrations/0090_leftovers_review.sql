-- The review of 0089 (leftovers of the campaign "sample sync risks", 2026-12-10). 0001-0089 are never edited; 0089 and
-- this file are one change. Recreated from 0089's body, with SECURITY DEFINER and search_path pg_catalog, admin, pg_temp
-- (0087); CREATE OR REPLACE keeps its owner and grants. No UPDATE or DELETE. No role, membership, CURRENT_USER,
-- SESSION_USER or SET ROLE is touched. Running it twice is harmless (OR REPLACE).
--
-- 1. admin.record_activation_email (0089's body) never names the person by a name that is an email address: a client
--    member named from the invited email when it was accepted (0023: no access request name) is written with no name,
--    as a person without one (admin.looks_like_email_address, 0076). The Admin's audit log then names them from People.
-- 2. A note on 0089's archive (no code changes): a released tube is placed again from its tube page
--    (admin.set_visit_location); a released aliquot waits for a box in Storage. Neither place is restored.
--
-- Rollback of 0089 and this file (by hand, as the migration owner, in one transaction; no row is deleted):
--   DROP FUNCTION IF EXISTS admin.archive_partner_shipment(uuid, text);
--   -- Then each body below as CREATE OR REPLACE FUNCTION (0015 and 0029 wrote CREATE FUNCTION, which fails while the
--   -- function exists), with LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp:
--   --   admin.record_invitation_audit() RETURNS trigger: the body of 0015_people.sql;
--   --   admin.record_activation_email(p_user_id uuid) RETURNS void: the body of 0029_activation.sql.
--   NOTIFY pgrst, 'reload schema';
-- Shipments already archived stay archived; audit rows written meanwhile keep no address.

CREATE OR REPLACE FUNCTION admin.record_activation_email(p_user_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  v_name text;
BEGIN
  IF NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Only a lab Owner or Admin can send activation emails' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM admin.lab_staff s WHERE s.user_id = p_user_id AND s.archived_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM admin.client_member m WHERE m.user_id = p_user_id AND m.archived_at IS NULL) THEN
    RAISE EXCEPTION 'This person has no active membership' USING ERRCODE = 'P0002';
  END IF;
  -- The lab name, else a client membership's name, else no name; a name that is an address is no name.
  v_name := coalesce(
    (SELECT nullif(btrim(s.display_name), '') FROM admin.lab_staff s
      WHERE s.user_id = p_user_id AND s.archived_at IS NULL AND NOT admin.looks_like_email_address(s.display_name)),
    (SELECT nullif(btrim(m.display_name), '') FROM admin.client_member m
      WHERE m.user_id = p_user_id AND m.archived_at IS NULL AND nullif(btrim(m.display_name), '') IS NOT NULL
        AND NOT admin.looks_like_email_address(m.display_name)
      ORDER BY m.created_at LIMIT 1));
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NULL, 'activation_email', p_user_id, 'INSERT', NULL, jsonb_build_object('user_id', p_user_id, 'name', v_name));
END $$;

NOTIFY pgrst, 'reload schema';
