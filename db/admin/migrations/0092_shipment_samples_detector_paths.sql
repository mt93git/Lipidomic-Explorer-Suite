-- The review of 0091, round 2 (leftovers of the campaign "sample sync risks", batch 5, 2026-12-10). 0001-0091 are never
-- edited. Recreated from 0091's bodies with the same signatures (CREATE OR REPLACE keeps owners and grants; search_path
-- pg_catalog, admin, pg_temp). No lab data is rewritten (one revision bump, guarded). No role, membership,
-- CURRENT_USER, SESSION_USER or SET ROLE is touched. Running it twice is harmless.
--
-- 1. admin.create_partner_shipment (0091's body):
--    - every aliquot's sample is one it locked (FOR SHARE, before the tubes): an aliquot that was not visible when the
--      samples were locked (a row committed in between) is refused with 40001 (try again), so no aliquot leaves with a
--      sample that a link may still move to a later tube;
--    - the aliquots are locked FOR NO KEY UPDATE instead of FOR UPDATE: as strong against the aliquot's writers and
--      Storage (FOR UPDATE), and a batch's injection (its foreign key takes FOR KEY SHARE) no longer waits for a
--      shipment, which could make a wait cycle when the batch takes several aliquots in another order.
-- 2. admin.looks_like_email_address: 0076's rule, or an address whose domain labels are all letters, digits and hyphens
--    with more than two of them ("staff@lab.2.example"). 0091's rule let the first label be anything, so a file path
--    with an at sign and a dotted number ("LC@run/QC.2.csv") counted as an address; the paths 0076's rule already
--    counted still do. Its browser copy matches it (frontends/admin/src/lib/atlas-exclusion.ts, the shared cases in
--    db/admin/test/email-detector-cases.json, measured on PostgreSQL). The Atlas: the revision row is locked first; the
--    revision moves once only if a note 0091's rule hid is shown again; the digest of the code is refreshed.
--
-- Rollback of this file, back to 0091 (by hand, as the migration owner, in one transaction; then NOTIFY pgrst):
--   -- admin.create_partner_shipment and admin.looks_like_email_address: their statements in 0091 as they are (the
--   -- digest of the Atlas code compares the text). Then, under the revision row's lock, a note this file shows and
--   -- 0091 hides moves the revision once (the digest guard keeps a second run from moving it again):
--   SELECT 1 FROM admin.atlas_registry_revision WHERE singleton FOR UPDATE;
--   UPDATE admin.atlas_registry_revision SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
--    WHERE singleton AND export_definition IS DISTINCT FROM admin.atlas_export_definition()
--      AND EXISTS (SELECT FROM admin.visit v CROSS JOIN LATERAL (SELECT m.excluded, m.note, m.note_for_atlas FROM admin.visit_atlas_exclusion m WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1) last
--        WHERE v.tube_token IS NOT NULL AND last.excluded AND last.note_for_atlas AND NOT admin.looks_like_record_number(last.note) AND admin.looks_like_email_address(last.note)
--          AND (normalize(last.note, NFKC) COLLATE pg_c_utf8) !~ '[^[:space:]@]@([^[:space:]@.]+\.[[:alpha:]]|[[:alnum:]-]+(\.[[:alnum:]-]+)+\.[[:alpha:]])');
--   UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;
-- 0091's own rollback: add "AND export_definition IS DISTINCT FROM admin.atlas_export_definition()" to its revision
-- UPDATE (as written there, a second run moved the revision again).

-- ---------------------------------------------------------------- 1. the shipment's samples and aliquots

-- 0091's body (0084's, with its samples locked first); 0092: every aliquot's sample was locked, aliquots FOR NO KEY UPDATE.
CREATE OR REPLACE FUNCTION admin.create_partner_shipment(
  p_partner text, p_sent_on date, p_carrier text, p_tracking_number text, p_packed_by uuid,
  p_visit_ids uuid[] DEFAULT '{}', p_aliquot_ids uuid[] DEFAULT '{}'
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_partner text; v_carrier text; v_tracking text := nullif(btrim(p_tracking_number), '');
        visits uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_visit_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        aliquots uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_aliquot_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        linked uuid[]; v admin.visit; a admin.aliquot; p admin.patient; v_id uuid; shipped date; tube text; tube_of text; v_day text;
        what text; what_of text; v_recipient text; locked_samples uuid[];
BEGIN
  PERFORM admin.require_lab_writer('record a shipment to the partner centre');
  v_partner := admin.partner_shipment_text(p_partner, 'The partner centre', 200);
  v_carrier := admin.partner_shipment_text(p_carrier, 'The carrier', 80);
  IF v_partner IS NULL THEN RAISE EXCEPTION 'Enter the partner centre' USING ERRCODE = '22023'; END IF;
  IF v_carrier IS NULL THEN RAISE EXCEPTION 'Enter the carrier' USING ERRCODE = '22023'; END IF;
  IF v_tracking IS NOT NULL AND v_tracking !~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$' THEN
    RAISE EXCEPTION 'A tracking number is letters, digits, spaces and hyphens, 40 at most' USING ERRCODE = '22023';
  END IF;
  IF v_tracking IS NOT NULL AND admin.tracking_names_a_record(v_tracking) THEN
    RAISE EXCEPTION 'A tracking number must not name a medical record or a patient' USING ERRCODE = '22023';
  END IF;
  IF p_sent_on IS NULL THEN RAISE EXCEPTION 'Enter the date it was sent' USING ERRCODE = '22023'; END IF;
  IF p_sent_on > admin.lab_today() THEN RAISE EXCEPTION 'The date sent cannot be in the future' USING ERRCODE = '22023'; END IF;
  IF p_packed_by IS NULL OR NOT admin.is_lab_staff(p_packed_by) THEN
    RAISE EXCEPTION 'Choose who packed it from the lab staff' USING ERRCODE = '22023';
  END IF;
  IF cardinality(visits) + cardinality(aliquots) = 0 THEN
    RAISE EXCEPTION 'Choose the tubes or aliquots it contained' USING ERRCODE = '22023';
  END IF;
  IF cardinality(visits) + cardinality(aliquots) > 500 THEN
    RAISE EXCEPTION 'A shipment holds 500 tubes and aliquots at most' USING ERRCODE = '22023';
  END IF;

  -- 0091: the aliquots' samples first, FOR SHARE in id order, as merge_visits and the order's link lock samples (FOR
  -- UPDATE and FOR NO KEY UPDATE, in id order) before tubes: a sample moving to another tube is waited for and its new
  -- tube is the one locked and checked below; a move that waits for this shipment then sees it
  -- (admin.refuse_sample_after_shipment).
  locked_samples := ARRAY(SELECT id FROM admin.sample
                           WHERE id IN (SELECT al.sample_id FROM admin.aliquot al WHERE al.id = ANY(aliquots)) ORDER BY id FOR SHARE);
  -- The tubes chosen and the tubes of the aliquots' samples (ASTR8) after their patients (0051's order), then the
  -- aliquots in id order, FOR UPDATE (0083, ASTR1).
  linked := ARRAY(SELECT DISTINCT x.visit_id FROM admin.aliquot al JOIN admin.sample x ON x.id = al.sample_id
                   WHERE al.id = ANY(aliquots) AND x.visit_id IS NOT NULL ORDER BY x.visit_id);
  PERFORM admin.lock_atlas_visits(ARRAY(SELECT DISTINCT u FROM unnest(visits || linked) AS u ORDER BY u));
  -- 0092: FOR NO KEY UPDATE (as strong against every writer of the aliquot and Storage's FOR UPDATE), so a batch's
  -- injection, whose foreign key takes the aliquot FOR KEY SHARE, never waits for a shipment and makes no wait cycle.
  PERFORM FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id FOR NO KEY UPDATE;
  -- 0092: every aliquot's sample is one locked above (an aliquot that became visible after that lock was taken, or
  -- whose sample was not seen, could leave with a sample moving to a later tube): otherwise the shipment is tried again.
  IF EXISTS (SELECT FROM admin.aliquot al WHERE al.id = ANY(aliquots) AND NOT (al.sample_id = ANY(locked_samples))) THEN
    RAISE EXCEPTION 'The aliquots chosen changed while the shipment was recorded: try again' USING ERRCODE = '40001';
  END IF;
  -- A sample moved to another tube meanwhile (a merge): that tube is not locked; the shipment is tried again.
  IF EXISTS (SELECT FROM admin.aliquot al JOIN admin.sample x ON x.id = al.sample_id
              WHERE al.id = ANY(aliquots) AND x.visit_id IS NOT NULL AND NOT (x.visit_id = ANY(linked))) THEN
    RAISE EXCEPTION 'The tubes of these aliquots changed while the shipment was recorded: try again' USING ERRCODE = '40001';
  END IF;
  IF (SELECT count(*) FROM admin.visit WHERE id = ANY(visits)) <> cardinality(visits) THEN
    RAISE EXCEPTION 'A tube chosen was not found' USING ERRCODE = 'P0002';
  END IF;
  IF (SELECT count(*) FROM admin.aliquot WHERE id = ANY(aliquots)) <> cardinality(aliquots) THEN
    RAISE EXCEPTION 'An aliquot chosen was not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO admin.partner_shipment (created_by, partner, sent_on, carrier, tracking_number, packed_by)
    VALUES (auth.uid(), v_partner, p_sent_on, v_carrier, v_tracking, p_packed_by) RETURNING id INTO v_id;
  FOR v IN SELECT * FROM admin.visit WHERE id = ANY(visits) ORDER BY id LOOP
    -- The patient, locked FOR SHARE by lock_atlas_visits (archiving it waits for this shipment).
    SELECT * INTO p FROM admin.patient WHERE id = v.patient_id;
    -- 0083 (ASTR10): a stored code the patient rule refuses is never written into an error.
    v_day := CASE WHEN v.day IS NULL THEN 'day pending' ELSE 'day ' || v.day END;
    IF admin.refuses_patient_code(p.code) THEN
      tube := 'A tube chosen (' || v_day || ')';
      tube_of := 'a tube chosen (' || v_day || ')';
    ELSE
      tube := 'Tube ' || p.code || CASE WHEN v.day IS NULL THEN ' (day pending)' ELSE ' day ' || v.day END;
      tube_of := 'tube ' || p.code || CASE WHEN v.day IS NULL THEN ' (day pending)' ELSE ' day ' || v.day END;
    END IF;
    IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived: it cannot be sent', tube USING ERRCODE = '55000'; END IF;
    IF p.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'The patient of % is archived: it cannot be sent', tube_of USING ERRCODE = '55000';
    END IF;
    v_recipient := admin.atlas_partner_recipient(v.partner_recipient);
    IF v_recipient IS NOT NULL AND lower(v_recipient) <> lower(v_partner) THEN
      IF admin.partner_recipient_refused(v_recipient) THEN
        RAISE EXCEPTION '% was asked for a partner centre recorded in a way the current rules refuse: receive it again with the right partner centre, then record it', tube
          USING ERRCODE = '22023';
      END IF;
      RAISE EXCEPTION '% was asked for the partner centre "%": record it in a shipment to that centre', tube, v_recipient
        USING ERRCODE = '22023';
    END IF;
    IF v.received_on IS NOT NULL AND p_sent_on < v.received_on THEN
      RAISE EXCEPTION '% was received on %: the date sent cannot be before it', tube, v.received_on USING ERRCODE = '22023';
    END IF;
    SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
     WHERE i.visit_id = v.id AND i.archived_at IS NULL AND s.archived_at IS NULL AND s.id <> v_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '% already left in the shipment sent on %', tube, shipped USING ERRCODE = '23505';
    END IF;
    BEGIN
      INSERT INTO admin.partner_shipment_item (shipment_id, client_id, visit_id) VALUES (v_id, v.client_id, v.id);
    EXCEPTION WHEN unique_violation THEN -- recorded by another shipment this one's snapshot cannot see (ASTR1)
      RAISE EXCEPTION '% already left in another shipment to the partner centre, recorded at the same moment', tube USING ERRCODE = '23505';
    END;
    UPDATE admin.visit_box_position SET archived_at = now(), archived_reason = 'shipped' WHERE visit_id = v.id AND archived_at IS NULL;
  END LOOP;
  FOR a IN SELECT * FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id LOOP
    IF a.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Aliquot % is archived: it cannot be sent', a.aliquot_code USING ERRCODE = '55000';
    END IF;
    -- 0084 (ASTR8): the aliquot of a tube's sample is checked as its tube (locked above).
    SELECT vv.* INTO v FROM admin.sample x JOIN admin.visit vv ON vv.id = x.visit_id WHERE x.id = a.sample_id;
    IF FOUND THEN
      SELECT * INTO p FROM admin.patient WHERE id = v.patient_id;
      what := 'Aliquot ' || a.aliquot_code;
      what_of := 'the tube of aliquot ' || a.aliquot_code;
      IF p.archived_at IS NOT NULL THEN
        RAISE EXCEPTION 'The patient of % is archived: it cannot be sent', what_of USING ERRCODE = '55000';
      END IF;
      v_recipient := admin.atlas_partner_recipient(v.partner_recipient);
      IF v_recipient IS NOT NULL AND lower(v_recipient) <> lower(v_partner) THEN
        IF admin.partner_recipient_refused(v_recipient) THEN
          RAISE EXCEPTION '% comes from a tube asked for a partner centre recorded in a way the current rules refuse: receive the tube again with the right partner centre, then record it', what
            USING ERRCODE = '22023';
        END IF;
        RAISE EXCEPTION '% comes from a tube asked for the partner centre "%": record it in a shipment to that centre', what, v_recipient
          USING ERRCODE = '22023';
      END IF;
      IF v.received_on IS NOT NULL AND p_sent_on < v.received_on THEN
        RAISE EXCEPTION '% comes from a tube received on %: the date sent cannot be before it', what, v.received_on USING ERRCODE = '22023';
      END IF;
    END IF;
    SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
     WHERE i.aliquot_id = a.id AND i.archived_at IS NULL AND s.archived_at IS NULL AND s.id <> v_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Aliquot % already left in the shipment sent on %', a.aliquot_code, shipped USING ERRCODE = '23505';
    END IF;
    BEGIN
      INSERT INTO admin.partner_shipment_item (shipment_id, client_id, aliquot_id) VALUES (v_id, a.client_id, a.id);
    EXCEPTION WHEN unique_violation THEN -- recorded by another shipment this one's snapshot cannot see (ASTR1)
      RAISE EXCEPTION 'Aliquot % already left in another shipment to the partner centre, recorded at the same moment', a.aliquot_code
        USING ERRCODE = '23505';
    END;
    UPDATE admin.box_position SET archived_at = now(), archived_reason = 'shipped' WHERE aliquot_id = a.id AND archived_at IS NULL;
  END LOOP;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------- 2. the address detector

-- The Atlas revision row first (0091's reason: an exclusion committed before this point is read below; one still
-- running moves the revision itself after this file commits).
SELECT 1 FROM admin.atlas_registry_revision WHERE singleton FOR UPDATE;

-- 0076's rule, or every domain label a letter, digit or hyphen with three labels or more ("staff@lab.2.example").
CREATE OR REPLACE FUNCTION admin.looks_like_email_address(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce((normalize(p_text, NFKC) COLLATE pg_c_utf8) ~ '[^[:space:]@]@([^[:space:]@.]+\.[[:alpha:]]|[[:alnum:]-]+(\.[[:alnum:]-]+)+\.[[:alpha:]])', false)
$$;
-- What 0091's rule hid and this one shows (the rest of 0078's export conditions holding): the revision moves once. Not
-- written to admin.atlas_registry_revision_log (only the bump trigger writes it: 0077, starts_once). Applied again, the
-- digest kept with the revision is already this code's: no second move.
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton
   AND export_definition IS DISTINCT FROM admin.atlas_export_definition()
   AND EXISTS (SELECT FROM admin.visit v
                CROSS JOIN LATERAL (SELECT m.excluded, m.note, m.note_for_atlas FROM admin.visit_atlas_exclusion m
                                     WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1) last
                WHERE v.tube_token IS NOT NULL AND last.excluded AND last.note_for_atlas
                  AND NOT admin.looks_like_record_number(last.note)
                  AND (normalize(last.note, NFKC) COLLATE pg_c_utf8) ~ '[^[:space:]@]@[^[:space:]@.]+(\.[[:alnum:]-]+)*\.[[:alpha:]]'
                  AND NOT admin.looks_like_email_address(last.note));
-- The digest of the code the Atlas reads (0077, 0088), without moving the revision.
UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;

NOTIFY pgrst, 'reload schema';
