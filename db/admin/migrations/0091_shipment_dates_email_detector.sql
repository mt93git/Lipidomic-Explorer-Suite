-- Two data fixes found by the review of 0089 (campaign "sample sync risks", batch 5, 2026-12-10). 0001-0090 are never
-- edited. Every function replaced here is recreated from its latest body (named in its section) with the same
-- signature, so CREATE OR REPLACE keeps its owner and grants; search_path pg_catalog, admin, pg_temp (0087). The new
-- functions have their grants written here. No lab data is rewritten (one revision bump, guarded, as 0076 did). No role,
-- membership, CURRENT_USER, SESSION_USER or SET ROLE is touched. Running it twice is harmless.
--
-- 1. A sample never moves to a tube received after one of its aliquots left for the partner centre. 0084 (ASTR9) keeps a
--    tube's reception date at or before the date sent of a live shipment holding it or an aliquot of its samples,
--    checked when the date changes (admin.refuse_reception_after_shipment). A sample that changed tube took its shipped
--    aliquots along unchecked: merging a tube into one received later (admin.merge_visits moves the dropped tube's
--    samples), or the order's link (admin.assign_order_visits) drawing a sample at such a tube.
--    - admin.refuse_sample_after_shipment (new, BEFORE UPDATE OF visit_id ON admin.sample) refuses the move with 22023,
--      which the order's link reports per sample, leaving that sample where it was (0066). It takes the new tube's row
--      FOR SHARE: a reception date written at the same time is waited for (or waits) and is then checked with the move.
--    - admin.create_partner_shipment (0084's body) takes the aliquots' samples FOR SHARE, in id order, before it reads
--      their tubes: a move in progress is waited for and the shipment then checks the sample's new tube (0084, ASTR8); a
--      move that waits for the shipment sees it. Every writer takes samples, then tubes, then aliquots, samples in id
--      order (merge_visits FOR UPDATE, the order's link FOR NO KEY UPDATE): no new wait cycle.
--    - An aliquot stays with its sample: admin.keep_aliquot_code (0025's body) also refuses a change of sample_id
--      (nothing in the Admin moves an aliquot; a lab writer could through the table and skip both date checks).
--    - admin.aliquot gets an index on sample_id (the check reads a sample's aliquots).
-- 2. admin.looks_like_email_address (0076's body) also finds an address whose domain has more labels before the one that
--    starts with a letter ("staff@lab.2.example"). The labels after the first are letters, digits and hyphens, so a
--    file path is not an address ("LC@2.1/QC.csv"). Its browser copy (looksLikeEmailAddress in
--    frontends/admin/src/lib/atlas-exclusion.ts) matches it. Every rule that uses it refuses or hides more: free texts
--    of shipments, box and position labels, exclusion notes for the Atlas, signer names in Nexo, activation names.
--    It is part of the code the Atlas reads: the revision row is locked first (an exclusion committed during the deploy
--    is seen, or moves the revision itself after this commit); the revision moves once only if a note the Atlas showed
--    is now hidden; the digest of the code is refreshed.
--
-- Rollback (by hand, as the migration owner, in one transaction; then NOTIFY pgrst, 'reload schema'):
--   DROP TRIGGER IF EXISTS sample_after_shipment ON admin.sample;
--   DROP FUNCTION IF EXISTS admin.refuse_sample_after_shipment();
--   DROP INDEX IF EXISTS admin.aliquot_sample;
--   -- admin.create_partner_shipment: 0084's body (the statement as it is in that file). admin.keep_aliquot_code: 0025's
--   -- body as CREATE OR REPLACE FUNCTION, with SET search_path = pg_catalog, admin, pg_temp.
--   -- admin.looks_like_email_address: lines 59-62 of 0076_atlas_exclusion_audit_privacy_fixes.sql as they are (the
--   -- digest of the Atlas code compares the text). Then, so a note that becomes visible again moves the revision:
--   SELECT 1 FROM admin.atlas_registry_revision WHERE singleton FOR UPDATE;
--   UPDATE admin.atlas_registry_revision SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
--    WHERE singleton AND EXISTS (SELECT FROM admin.visit v CROSS JOIN LATERAL (SELECT m.excluded, m.note, m.note_for_atlas FROM admin.visit_atlas_exclusion m WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1) last
--      WHERE v.tube_token IS NOT NULL AND last.excluded AND last.note_for_atlas AND NOT admin.looks_like_record_number(last.note)
--        AND NOT admin.looks_like_email_address(last.note) AND (normalize(last.note, NFKC) COLLATE pg_c_utf8) ~ '[^[:space:]@]@[^[:space:]@.]+(\.[[:alnum:]-]+)*\.[[:alpha:]]');
--   UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;

-- ---------------------------------------------------------------- 1. a sample follows its shipped aliquots' dates

CREATE INDEX IF NOT EXISTS aliquot_sample ON admin.aliquot (sample_id);

CREATE OR REPLACE FUNCTION admin.refuse_sample_after_shipment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE received date; first_sent date;
BEGIN
  SELECT v.received_on INTO received FROM admin.visit v WHERE v.id = NEW.visit_id FOR SHARE;
  IF received IS NULL THEN RETURN NEW; END IF;
  SELECT min(s.sent_on) INTO first_sent
    FROM admin.aliquot a
    JOIN admin.partner_shipment_item i ON i.aliquot_id = a.id AND i.archived_at IS NULL
    JOIN admin.partner_shipment s ON s.id = i.shipment_id AND s.archived_at IS NULL
   WHERE a.sample_id = NEW.id;
  -- No date in the sentence: the order's link and the Admin show a refusal as it is unless it has seven digits.
  IF first_sent IS NOT NULL AND received > first_sent THEN
    RAISE EXCEPTION 'An aliquot of this sample left for the partner centre before this tube was received: correct the tube''s reception date or the shipment first'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_sample_after_shipment() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER sample_after_shipment BEFORE UPDATE OF visit_id ON admin.sample
  FOR EACH ROW WHEN (NEW.visit_id IS DISTINCT FROM OLD.visit_id AND NEW.visit_id IS NOT NULL)
  EXECUTE FUNCTION admin.refuse_sample_after_shipment();

-- 0025's body, plus the sample: an aliquot stays with the sample it was taken from.
CREATE OR REPLACE FUNCTION admin.keep_aliquot_code() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF NEW.aliquot_code IS DISTINCT FROM OLD.aliquot_code THEN
    RAISE EXCEPTION 'cannot change the aliquot_code of aliquot %', OLD.id USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NEW.sample_id IS DISTINCT FROM OLD.sample_id THEN
    RAISE EXCEPTION 'An aliquot stays with the sample it was taken from' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION admin.create_partner_shipment(
  p_partner text, p_sent_on date, p_carrier text, p_tracking_number text, p_packed_by uuid,
  p_visit_ids uuid[] DEFAULT '{}', p_aliquot_ids uuid[] DEFAULT '{}'
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_partner text; v_carrier text; v_tracking text := nullif(btrim(p_tracking_number), '');
        visits uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_visit_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        aliquots uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_aliquot_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        linked uuid[]; v admin.visit; a admin.aliquot; p admin.patient; v_id uuid; shipped date; tube text; tube_of text; v_day text;
        what text; what_of text; v_recipient text;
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
  PERFORM FROM admin.sample WHERE id IN (SELECT al.sample_id FROM admin.aliquot al WHERE al.id = ANY(aliquots)) ORDER BY id FOR SHARE;
  -- The tubes chosen and the tubes of the aliquots' samples (ASTR8) after their patients (0051's order), then the
  -- aliquots in id order, FOR UPDATE (0083, ASTR1).
  linked := ARRAY(SELECT DISTINCT x.visit_id FROM admin.aliquot al JOIN admin.sample x ON x.id = al.sample_id
                   WHERE al.id = ANY(aliquots) AND x.visit_id IS NOT NULL ORDER BY x.visit_id);
  PERFORM admin.lock_atlas_visits(ARRAY(SELECT DISTINCT u FROM unnest(visits || linked) AS u ORDER BY u));
  PERFORM FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id FOR UPDATE;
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

-- The Atlas revision row first: an exclusion committed before this point is read below; one still running moves the
-- revision itself (its trigger waits for this lock) after this file commits.
SELECT 1 FROM admin.atlas_registry_revision WHERE singleton FOR UPDATE;

-- What the Atlas showed before this file (0078's atlas_expectations: the latest mark excludes the tube, its note is for
-- the Atlas, has no record number and no address by 0076's rule) and the new rule hides: the revision moves once. As
-- 0076's bump, it is not written to admin.atlas_registry_revision_log (only the bump trigger writes it: 0077,
-- starts_once). Applied again, the digest kept with the revision is already this code's: no second move.
CREATE OR REPLACE FUNCTION admin.looks_like_email_address(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce((normalize(p_text, NFKC) COLLATE pg_c_utf8) ~ '[^[:space:]@]@[^[:space:]@.]+(\.[[:alnum:]-]+)*\.[[:alpha:]]', false)
$$;
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton
   AND export_definition IS DISTINCT FROM admin.atlas_export_definition()
   AND EXISTS (SELECT FROM admin.visit v
                CROSS JOIN LATERAL (SELECT m.excluded, m.note, m.note_for_atlas FROM admin.visit_atlas_exclusion m
                                     WHERE m.visit_id = v.id ORDER BY m.seq DESC LIMIT 1) last
                WHERE v.tube_token IS NOT NULL AND last.excluded AND last.note_for_atlas
                  AND NOT admin.looks_like_record_number(last.note)
                  AND (normalize(last.note, NFKC) COLLATE pg_c_utf8) !~ '[^[:space:]@]@[^[:space:]@.]+\.[[:alpha:]]'
                  AND admin.looks_like_email_address(last.note));
-- The digest of the code the Atlas reads (0077, 0088), without moving the revision.
UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;

NOTIFY pgrst, 'reload schema';
