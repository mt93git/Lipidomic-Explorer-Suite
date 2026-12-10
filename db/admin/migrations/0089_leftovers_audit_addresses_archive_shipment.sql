-- Leftovers of the campaign "sample sync risks" (2026-12-10). 0001-0088 are never edited. Every function replaced here
-- is recreated from its latest body (named in its section) with the same signature, so CREATE OR REPLACE keeps its
-- owner, grants and SECURITY DEFINER; its search_path is pinned to pg_catalog, admin, pg_temp (0087, ASTR16). The new
-- function has its grants written here. Every UPDATE has a WHERE clause (0052). No role, membership, CURRENT_USER,
-- SESSION_USER or SET ROLE is touched. Running it twice is harmless (OR REPLACE).
--
-- 1. Addresses in the audit trail (W3, review round 2, ASTR13: listed out of scope). Every lab staff member reads
--    admin.audit_event (0004, audit_event_read: admin.is_lab_staff), while invitations are read by lab Owners and
--    Admins only (0015, invitation_read). From now on:
--    - admin.record_invitation_audit (0015's body) leaves the invited email out of the before and after rows, as
--      admin.record_access_request_audit (0020) leaves out a request's personal data. The invitation keeps its email;
--      the audit row keeps the invitation's id (entity_id), its roles, dates and who wrote it.
--    - admin.record_activation_email (0029's body) names the person by their lab name, else a client membership's
--      name, else no name (0029 fell back to the account's email). The Admin's audit log then names them from People.
--    Existing audit rows are not touched (audit_event stays append-only, as 0075 left the clinical values already
--    audited). The Admin's audit log and its CSV export leave out an invitation row's email and an activation row's
--    name when it is an address (frontends/admin/src/lib/audit.ts), so rows written before this file are not shown
--    with them either.
-- 2. A shipment to the partner centre recorded by mistake (W5, out of scope point 4). admin.archive_partner_shipment
--    (new, lab writers: admin.require_lab_writer, as the shipment's other writers) archives a live shipment whose
--    receipt is not confirmed, with a reason (required; the free-text rules of the shipment's other texts,
--    admin.partner_shipment_text). 0084's trigger release_items archives its lines, so its tubes and aliquots may leave
--    again. The places they held, archived 'shipped' when the shipment was recorded, are not restored: the tubes and
--    aliquots wait for a box in Storage, like anything not placed yet. The shipment row is locked FOR UPDATE, as
--    admin.confirm_partner_shipment_receipt locks it: a confirmation and an archive of one shipment never both succeed.
--    A confirmed shipment is refused (the partner said it arrived).
--
-- Rollback (by hand, as the migration owner, in one transaction; no row is deleted; then NOTIFY pgrst):
--   DROP FUNCTION IF EXISTS admin.archive_partner_shipment(uuid, text);
--   -- Then run again the bodies of admin.record_invitation_audit from 0015_people.sql and admin.record_activation_email
--   -- from 0029_activation.sql, with SET search_path = pg_catalog, admin, pg_temp (0087). Shipments already archived
--   -- stay archived; audit rows written meanwhile keep no address.

-- ---------------------------------------------------------------- 1. no address in the audit trail

-- 0015's body, without the invited email (and, as before, without the token digest).
CREATE OR REPLACE FUNCTION admin.record_invitation_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE private text[] := ARRAY['token_sha256', 'email'];
BEGIN
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NEW.client_id, TG_TABLE_NAME, NEW.id, TG_OP,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) - private END,
          to_jsonb(NEW) - private);
  RETURN NULL;
END $$;

-- 0029's body: the lab name, else a client membership's name, else no name (never the account's email).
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
  v_name := coalesce(
    (SELECT nullif(btrim(s.display_name), '') FROM admin.lab_staff s WHERE s.user_id = p_user_id AND s.archived_at IS NULL),
    (SELECT nullif(btrim(m.display_name), '') FROM admin.client_member m
      WHERE m.user_id = p_user_id AND m.archived_at IS NULL AND nullif(btrim(m.display_name), '') IS NOT NULL ORDER BY m.created_at LIMIT 1));
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NULL, 'activation_email', p_user_id, 'INSERT', NULL, jsonb_build_object('user_id', p_user_id, 'name', v_name));
END $$;

-- ---------------------------------------------------------------- 2. archive a shipment recorded by mistake

CREATE OR REPLACE FUNCTION admin.archive_partner_shipment(p_shipment_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE s admin.partner_shipment; v_reason text;
BEGIN
  PERFORM admin.require_lab_writer('archive a shipment to the partner centre');
  v_reason := admin.partner_shipment_text(p_reason, 'The reason', 200);
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'Enter why the shipment is archived' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO s FROM admin.partner_shipment WHERE id = p_shipment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shipment not found' USING ERRCODE = 'P0002'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This shipment is already archived' USING ERRCODE = '55000'; END IF;
  IF s.receipt_confirmed_on IS NOT NULL THEN
    -- No date in the sentence: the Admin shows a refusal as it is unless it has seven digits (a record number).
    RAISE EXCEPTION 'The partner confirmed the receipt of this shipment: it cannot be archived' USING ERRCODE = '55000';
  END IF;
  -- 0084's trigger release_items archives its live lines (reason 'shipment archived').
  UPDATE admin.partner_shipment SET archived_at = now(), archived_reason = v_reason WHERE id = s.id;
END $$;

REVOKE EXECUTE ON FUNCTION admin.archive_partner_shipment(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.archive_partner_shipment(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
