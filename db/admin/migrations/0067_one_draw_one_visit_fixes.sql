-- One blood draw, one visit: fixes of the adversarial review of 0066 (campaign "sample sync risks", batch W1-A FIXES,
-- findings ASTR1-ASTR14; 2026-12-08). 0001-0066 are never edited. Every function replaced here is recreated from its
-- latest body (named in its section) with the same signature, so CREATE OR REPLACE keeps its owner, grants, SECURITY
-- DEFINER and search_path; the new helpers are revoked from everybody. Every UPDATE has a WHERE clause (0052). Running it
-- twice is harmless.
--
--   ASTR1  admin.assign_order_visits dates a patient's pending tube only on proof: the reception day of the sample's own
--          shipment, or of any live shipment of the order when the sample has none (admin.pending_draw). A pending tube
--          received on another day, or that came with another order, stays pending; the answer lists those samples in
--          'pending_kept' ([{sample_code, reason}], only when there is one). The patient's only pending tube is still
--          dated when nothing contradicts it (no reception day known on either side).
--   ASTR2  The index visit_pending_reception (one pending tube per patient and reception date, 0051) leaves archived
--          visits out, and so do admin.receive_tube's conflict target and lookup; receive_tube refuses an archived dated
--          tube instead of reusing it. admin.merge_visits archives the dropped visit first: it keeps its reception date.
--   ASTR3  The link locks the visit it links to and checks it again (live, same patient, same day; a pending tube is
--          chosen again under the lock); when it changed, the target is resolved again.
--   ASTR4  Dating or creating a visit and linking its samples happen in one block: when no sample takes the visit, its
--          dating or creation is undone.
--   ASTR5  A PatientTerm whose new patient code the table refuses (over 80 characters) no longer aborts the order: its
--          samples are reported in 'refused' with "A patient ID is 80 characters at most"; the valid ones are linked.
--   ASTR6  A donor never gets a day: the link takes the donor's tube without a day (the samples' live tube, else a
--          compatible pending tube, else a new one without a day) and a merge never gives a donor's kept tube a day.
--   ASTR8  A Lipidomics request moved by a merge keeps who asked and when (admin.stamp_lipidomics_request, 0055's body,
--          takes them from the merge); two different partner centres refuse the merge.
--   ASTR9  admin.sample_link_refusal (new, lab-only as 0056): each sample whose last link was refused, with why; written
--          by the link on a refusal, cleared (cleared_at) when a later link of the sample succeeds. Read by the order page.
--   ASTR10 The merge and the link lock the samples first, then the patient and the visits (as the Atlas marking, 0051).
--   ASTR11 Two different comments refuse the merge (never joined); a moved comment keeps its author and time.
--   ASTR12 A merge is refused while the dropped tube is excluded from the Atlas (0055's current mark).
--   ASTR13 The Atlas registry revision is bumped here only when an archived visit with a token exists (0066 changed its
--          state or reason for the Atlas without a write of the visit).
--   ASTR14 The rollback below keeps 0066's archived-visit rule, receive_tube and the index, and lists the tokens a
--          merge withdrew.
-- A term or a refusal that looks like a record number is never repeated in the link's answer or in the refusal table.
--
-- Rollback (by hand; no row is deleted, the audit trail keeps every change):
--   1. Tell the Atlas which tokens a merge withdrew: they stay withdrawn after any rollback (their visits stay archived).
--   2. DROP FUNCTION IF EXISTS admin.pending_draw(uuid, uuid, uuid[], int); DROP FUNCTION IF EXISTS
--      admin.link_refusal_reason(text); DROP FUNCTION IF EXISTS admin.shown_term(text); then run again the bodies of
--      admin.merge_visits and admin.assign_order_visits from 0066_one_draw_one_visit.sql and admin.stamp_lipidomics_request
--      from 0055_tube_exclusion_lipidomics.sql (CREATE OR REPLACE keeps their grants and the trigger).
--   3. KEEP admin.atlas_expectations as 0066 left it (an archived visit is withdrawn): 0064's body, which 0066's own
--      rollback names, would report every merged-away token as expected again. KEEP admin.receive_tube of this migration
--      and the index visit_pending_reception (WHERE day IS NULL AND archived_at IS NULL): they go together, and 0051's
--      index cannot be built again once an archived pending tube shares a date with a live one.
--   4. admin.sample_link_refusal stays (never dropped, nothing writes it after the rollback); NOTIFY pgrst, 'reload schema'.
-- The tokens withdrawn by a merge (tell the Atlas before any rollback):
--   SELECT v.tube_token, v.id AS visit_id, v.archived_at FROM admin.visit v
--    WHERE v.tube_token IS NOT NULL AND v.archived_at IS NOT NULL AND v.archived_reason LIKE 'Merged into another tube: %'
--    ORDER BY v.archived_at, v.tube_token;

-- ---------------------------------------------------------------- 1. admin.sample_link_refusal (ASTR9)

-- One open row (cleared_at NULL) per sample whose last link was refused. The reason is the database's own refusal,
-- never a record-number-like text (admin.link_refusal_reason). Lab-only (0056): a client member reads none.
CREATE TABLE IF NOT EXISTS admin.sample_link_refusal (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id  uuid NOT NULL REFERENCES admin.client,
  order_id   uuid NOT NULL REFERENCES admin."order",
  sample_id  uuid NOT NULL REFERENCES admin.sample,
  reason     text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  refused_by uuid REFERENCES auth.users,
  refused_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cleared_at timestamptz,
  CONSTRAINT sample_link_refusal_cleared CHECK (cleared_at IS NULL OR cleared_at >= refused_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS sample_link_refusal_open ON admin.sample_link_refusal (sample_id) WHERE cleared_at IS NULL;
CREATE INDEX IF NOT EXISTS sample_link_refusal_order ON admin.sample_link_refusal (order_id) WHERE cleared_at IS NULL;
CREATE INDEX IF NOT EXISTS sample_link_refusal_client ON admin.sample_link_refusal (client_id);
DROP TRIGGER IF EXISTS refuse_delete ON admin.sample_link_refusal;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.sample_link_refusal FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.sample_link_refusal;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.sample_link_refusal FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS zz_audit ON admin.sample_link_refusal;
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.sample_link_refusal FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.sample_link_refusal ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sample_link_refusal_read ON admin.sample_link_refusal;
CREATE POLICY sample_link_refusal_read ON admin.sample_link_refusal FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.sample_link_refusal FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.sample_link_refusal TO authenticated;

-- A refusal as the link reports and stores it: never a record-number-like text, at most 500 characters.
CREATE OR REPLACE FUNCTION admin.link_refusal_reason(p_message text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN nullif(btrim(p_message), '') IS NULL OR admin.looks_like_record_number(p_message) OR admin.looks_like_mrn(p_message)
              THEN 'The database refused this link' ELSE left(p_message, 500) END $$;
REVOKE EXECUTE ON FUNCTION admin.link_refusal_reason(text) FROM PUBLIC, anon, authenticated, service_role;

-- A sample's term as the link's answer repeats it (the app's RECORD_NUMBER_HIDDEN, data/studies.ts).
CREATE OR REPLACE FUNCTION admin.shown_term(p_term text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN p_term IS NOT NULL AND (admin.looks_like_record_number(p_term) OR admin.looks_like_mrn(p_term))
              THEN 'hidden: it looks like a record number' ELSE p_term END $$;
REVOKE EXECUTE ON FUNCTION admin.shown_term(text) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 2. the pending index and admin.receive_tube (ASTR2)

-- One live pending tube per patient and reception date; an archived one (a merged-away tube keeps its date) is left out.
DROP INDEX IF EXISTS admin.visit_pending_reception;
CREATE UNIQUE INDEX visit_pending_reception ON admin.visit (patient_id, received_on) WHERE day IS NULL AND archived_at IS NULL;

-- 0061's body; the pending lookup and its conflict target leave archived visits out, and an archived dated tube is
-- refused (it is never reused). Same signature: CREATE OR REPLACE keeps the grants.
CREATE OR REPLACE FUNCTION admin.receive_tube(
  p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_create_only boolean DEFAULT false, p_request_key uuid DEFAULT NULL,
  p_patient_chosen boolean DEFAULT false, p_confirm_new boolean DEFAULT false
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; o admin."order"; p admin.patient; v admin.visit; resolved record; done admin.reception_request;
        v_key text := admin.person_key(p_code); v_fingerprint text; v_patient_created boolean := false; v_visit_created boolean;
        result jsonb;
        reception_date date := coalesce(p_received_on, (clock_timestamp() AT TIME ZONE 'America/New_York')::date);
BEGIN
  PERFORM admin.require_lab_writer('receive tubes');

  -- A repeat of a reception already recorded (its answer was lost): the first answer, nothing written. The digest is of
  -- what the page asked (the person by its key, not by how the server addressed it: a retry finds the person the first
  -- call created, and may send its id).
  IF p_request_key IS NOT NULL THEN
    v_fingerprint := md5(jsonb_build_array(p_client_id, v_key, p_day, p_order_id, p_requested_by,
      to_jsonb(ARRAY(SELECT DISTINCT d FROM unnest(coalesce(p_requested_for, '{}')) AS d ORDER BY d)),
      admin.atlas_partner_recipient(p_partner_recipient), p_received_on, coalesce(p_create_only, false))::text);
    PERFORM pg_advisory_xact_lock(hashtext('admin.reception_request:' || p_request_key::text));
    SELECT * INTO done FROM admin.reception_request WHERE request_key = p_request_key;
    IF FOUND THEN
      IF done.actor IS DISTINCT FROM auth.uid() OR done.fingerprint <> v_fingerprint
         OR (p_patient_id IS NOT NULL AND p_patient_id IS DISTINCT FROM (done.result ->> 'patient_id')::uuid) THEN
        RAISE EXCEPTION 'This reception was already recorded for another tube: nothing was recorded' USING ERRCODE = '22023';
      END IF;
      RETURN done.result;
    END IF;
  END IF;

  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
    IF NOT FOUND OR o.client_id <> c.id THEN
      RAISE EXCEPTION 'order not found for client %', c.name USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  IF admin.looks_like_mrn(p_code) OR admin.looks_like_record_number(p_code) THEN
    RAISE EXCEPTION 'Use a patient pseudonym without a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The text is a person's ID by itself (letters and a number) or a stored code of the client (a whole code such as
  -- P31D5, a bare legacy number): the resolver refuses anything else (not_a_person).
  IF p_code IS NULL OR length(p_code) > 80 OR admin.is_long_bare_number(p_code) THEN
    RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
  END IF;
  IF p_day IS NOT NULL AND p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'The study day is out of range' USING ERRCODE = '22023';
  END IF;

  IF p_patient_id IS NOT NULL THEN
    IF coalesce(p_create_only, false) THEN
      RAISE EXCEPTION 'A new person cannot be a patient already chosen' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO p FROM admin.patient WHERE id = p_patient_id AND client_id = c.id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'patient not found for client %', c.name USING ERRCODE = 'no_data_found'; END IF;
    IF admin.person_key(p.code) IS DISTINCT FROM v_key THEN
      RAISE EXCEPTION 'The patient ID does not name the person chosen: nothing was recorded' USING ERRCODE = '22023';
    END IF;
  END IF;
  -- Only a person the operator chose is taken by its id; an id the app inferred from the roster it read is checked
  -- against what the database resolves now (review of 2026-12-05, item 3).
  IF p_patient_id IS NULL OR NOT coalesce(p_patient_chosen, false) THEN
    resolved := admin.resolve_person(c.id, p_code, admin.person_standard_code(p_code), p_create_only, false, p_confirm_new);
    IF resolved.outcome = 'taken' THEN
      RAISE EXCEPTION 'This person is already recorded for this client: nothing was recorded'
        USING ERRCODE = '23505', HINT = 'person_taken';
    ELSIF resolved.outcome = 'ambiguous' THEN
      RAISE EXCEPTION 'Two or more people of this client have this ID: choose which one. Nothing was recorded.'
        USING ERRCODE = '21000', HINT = 'person_ambiguous';
    ELSIF resolved.outcome = 'bare_number' THEN
      SELECT * INTO p FROM admin.patient WHERE id = resolved.person_id;
      RAISE EXCEPTION 'An existing patient is recorded only as %: choose it or confirm a new person. Nothing was recorded.', p.code
        USING ERRCODE = '21000', HINT = 'person_bare_number';
    ELSIF resolved.outcome = 'not_a_person' THEN
      RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
    END IF;
    IF p_patient_id IS NOT NULL AND resolved.person_id IS DISTINCT FROM p_patient_id THEN
      RAISE EXCEPTION 'Two or more people of this client have this ID: choose which one. Nothing was recorded.'
        USING ERRCODE = '21000', HINT = 'person_ambiguous';
    END IF;
    SELECT * INTO p FROM admin.patient WHERE id = resolved.person_id FOR SHARE;
    v_patient_created := resolved.outcome = 'created';
  END IF;
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'patient % is archived', p.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;

  -- As 0051: the dated visit, or the live pending one of that reception date; retried when a concurrent writer moves it.
  LOOP
    IF p_day IS NOT NULL THEN
      INSERT INTO admin.visit (client_id, patient_id, day, order_id, received_on)
        VALUES (c.id, p.id, p_day, p_order_id, reception_date)
        ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO v;
    ELSE
      INSERT INTO admin.visit (client_id, patient_id, order_id, received_on)
        VALUES (c.id, p.id, p_order_id, reception_date)
        ON CONFLICT (patient_id, received_on) WHERE day IS NULL AND archived_at IS NULL DO NOTHING RETURNING * INTO v;
    END IF;
    v_visit_created := FOUND;
    EXIT WHEN v_visit_created;
    IF p_day IS NOT NULL THEN
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = p_day FOR UPDATE;
    ELSE
      SELECT * INTO v FROM admin.visit
       WHERE patient_id = p.id AND day IS NULL AND received_on = reception_date AND archived_at IS NULL FOR UPDATE;
    END IF;
    EXIT WHEN FOUND;
  END LOOP;
  -- 0067 (ASTR2): an archived tube of that day (a hand archive keeps its day) is never reused.
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000';
  END IF;

  IF NOT v_visit_created OR p_requested_by IS NOT NULL OR cardinality(p_requested_for) > 0 OR p_partner_recipient IS NOT NULL THEN
    v := admin.merge_visit_requests(v.id, p_requested_by, p_requested_for, p_partner_recipient);
  END IF;
  result := jsonb_build_object('patient_id', p.id, 'visit_id', v.id, 'patient_created', v_patient_created,
                               'visit_created', v_visit_created, 'tube_token', v.tube_token, 'tube_issue', v.tube_issue,
                               'received_on', v.received_on);
  IF p_request_key IS NOT NULL THEN
    INSERT INTO admin.reception_request (request_key, actor, fingerprint, result)
      VALUES (p_request_key, auth.uid(), v_fingerprint, result);
  END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 3. admin.stamp_lipidomics_request (ASTR8)

-- 0055's body. A Lipidomics request moved by admin.merge_visits keeps who asked and when: the merge names them, for the
-- kept visit only, in the transaction-local setting admin.merged_lipidomics_request, and clears it right after. Only
-- the trigger reads it; the app cannot set it (PostgREST runs no SET, and only SECURITY DEFINER functions write visits).
CREATE OR REPLACE FUNCTION admin.stamp_lipidomics_request() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE had boolean := TG_OP = 'UPDATE' AND 'lipidomics' = ANY(OLD.requested_for);
        moved jsonb := nullif(current_setting('admin.merged_lipidomics_request', true), '')::jsonb;
BEGIN
  IF (TG_OP = 'INSERT' AND (NEW.lipidomics_requested_by IS NOT NULL OR NEW.lipidomics_requested_at IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.lipidomics_requested_by, NEW.lipidomics_requested_at)
                              IS DISTINCT FROM (OLD.lipidomics_requested_by, OLD.lipidomics_requested_at)) THEN
    RAISE EXCEPTION 'Who asked for Lipidomics and when are written by the database; they cannot be written' USING ERRCODE = '428C9';
  END IF;
  IF had AND NOT ('lipidomics' = ANY(NEW.requested_for)) THEN
    RAISE EXCEPTION 'A Lipidomics request is kept: it cannot be removed' USING ERRCODE = '55000';
  END IF;
  IF NOT had AND 'lipidomics' = ANY(NEW.requested_for) THEN
    IF TG_OP = 'UPDATE' AND moved IS NOT NULL AND (moved ->> 'visit_id')::uuid = NEW.id AND moved ->> 'at' IS NOT NULL THEN
      NEW.lipidomics_requested_by := (moved ->> 'by')::uuid;
      NEW.lipidomics_requested_at := (moved ->> 'at')::timestamptz;
    ELSE
      NEW.lipidomics_requested_by := auth.uid();
      NEW.lipidomics_requested_at := clock_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 4. admin.merge_visits (ASTR2, 6, 8, 10, 11, 12)

-- 0066's body, plus: the samples are locked first (ASTR10); a donor's kept tube takes no day (ASTR6); two comments
-- (ASTR11), two partner centres (ASTR8) or a dropped tube excluded from the Atlas (ASTR12) refuse the merge; the dropped
-- visit is archived first and keeps its reception date (ASTR2); a moved Lipidomics request keeps who asked and when.
CREATE OR REPLACE FUNCTION admin.merge_visits(p_keep uuid, p_drop uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE k admin.visit; d admin.visit; p admin.patient; v_reason text; donor boolean;
        k_day int; moved_for text[]; n_samples int; locked uuid[];
        kc admin.visit_comment; dc admin.visit_comment; kcond admin.visit_condition; dcond admin.visit_condition;
        mark admin.visit_atlas_exclusion;
BEGIN
  PERFORM admin.require_lab_writer('merge two tubes');
  IF p_keep IS NULL OR p_drop IS NULL OR p_keep = p_drop THEN
    RAISE EXCEPTION 'Choose two different tubes' USING ERRCODE = '22023';
  END IF;
  v_reason := admin.visit_fix_reason(p_reason);
  IF NOT EXISTS (SELECT FROM admin.visit WHERE id = p_keep) OR NOT EXISTS (SELECT FROM admin.visit WHERE id = p_drop) THEN
    RAISE EXCEPTION 'visit not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- ASTR10: the samples of both tubes first, then both patients and both visits in UUID order (0051's batch order), as
  -- the Atlas marking (0051) and the order's link do.
  locked := ARRAY(SELECT x.id FROM admin.sample x WHERE x.visit_id IN (p_keep, p_drop) ORDER BY x.id FOR UPDATE);
  PERFORM admin.lock_atlas_visits(ARRAY[p_keep, p_drop]);
  -- A sample linked to one of the two tubes while this waited for them: taken now if free; if its writer still holds
  -- it (and may wait for these tubes), this merge stops instead of waiting.
  BEGIN
    PERFORM FROM admin.sample x WHERE x.visit_id IN (p_keep, p_drop) AND NOT (x.id = ANY(locked)) ORDER BY x.id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'Samples are being linked to these tubes right now: try the merge again in a moment' USING ERRCODE = '40001';
  END;
  SELECT * INTO STRICT k FROM admin.visit WHERE id = p_keep;
  SELECT * INTO STRICT d FROM admin.visit WHERE id = p_drop;
  IF k.patient_id <> d.patient_id THEN
    RAISE EXCEPTION 'Only two tubes of the same patient can be merged' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT p FROM admin.patient WHERE id = k.patient_id;
  IF k.archived_at IS NOT NULL OR d.archived_at IS NOT NULL OR p.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000';
  END IF;
  IF k.day IS NOT NULL AND d.day IS NOT NULL THEN
    RAISE EXCEPTION 'The two tubes have different days: they are two draws, not one' USING ERRCODE = '22023';
  END IF;
  IF d.tube_token IS NOT NULL AND k.tube_token IS NULL THEN
    RAISE EXCEPTION 'Keep the tube that has the Atlas token: merge the other tube into it' USING ERRCODE = '55000';
  END IF;
  IF d.tube_token IS NOT NULL AND d.day IS NOT NULL THEN
    RAISE EXCEPTION 'Both tubes have an Atlas token: keep the one with the day' USING ERRCODE = '55000';
  END IF;
  -- ASTR6: a donor's tube has no day (A3-18): the kept tube keeps its own (none, or a legacy one), never takes one.
  donor := admin.is_donor_code(p.code);
  k_day := CASE WHEN donor THEN k.day ELSE coalesce(k.day, d.day) END;
  IF k.tube_token IS NOT NULL AND k_day NOT BETWEEN 0 AND 999 THEN
    RAISE EXCEPTION 'A tube with an Atlas token takes a day from 0 to 999' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO kcond FROM admin.visit_condition WHERE visit_id = k.id;
  SELECT * INTO dcond FROM admin.visit_condition WHERE visit_id = d.id;
  IF kcond.visit_id IS NOT NULL AND dcond.visit_id IS NOT NULL AND kcond.conditions IS DISTINCT FROM dcond.conditions THEN
    RAISE EXCEPTION 'The two tubes have different conditions: they are two draws, not one' USING ERRCODE = '22023';
  END IF;
  -- ASTR11: two comments are never joined (one row per tube, 280 characters, its own author and time).
  SELECT * INTO kc FROM admin.visit_comment WHERE visit_id = k.id;
  SELECT * INTO dc FROM admin.visit_comment WHERE visit_id = d.id;
  IF kc.comment IS NOT NULL AND dc.comment IS NOT NULL AND kc.comment <> dc.comment THEN
    RAISE EXCEPTION 'Both tubes have a comment: keep one (change or clear the other) before merging' USING ERRCODE = '22023';
  END IF;
  -- ASTR8: one partner recipient per tube.
  IF k.partner_recipient IS NOT NULL AND d.partner_recipient IS NOT NULL AND k.partner_recipient <> d.partner_recipient THEN
    RAISE EXCEPTION 'The two tubes go to different partner centres: correct the recipient of one of them before merging'
      USING ERRCODE = '22023';
  END IF;
  -- ASTR12: the dropped tube's exclusion (0055) would leave with it.
  SELECT * INTO mark FROM admin.visit_atlas_exclusion WHERE visit_id = d.id ORDER BY seq DESC LIMIT 1;
  IF mark.excluded THEN
    RAISE EXCEPTION 'The tube merged away is excluded from the Atlas: include it again, or exclude the tube that stays, before merging'
      USING ERRCODE = '55000';
  END IF;

  -- ASTR2: the dropped visit is archived first (out of the pending index, so the kept one may take its date); it keeps
  -- its reception date, token, issue and exclusions, and lets go of the day the kept visit takes.
  UPDATE admin.visit
     SET archived_at = now(), archived_reason = 'Merged into another tube: ' || v_reason,
         day = CASE WHEN k.day IS NULL AND k_day IS NOT DISTINCT FROM d.day THEN NULL ELSE day END
   WHERE id = d.id;
  UPDATE admin.visit
     SET day = k_day, received_on = coalesce(received_on, d.received_on), label = coalesce(label, d.label),
         collection_time = coalesce(collection_time, d.collection_time), order_id = coalesce(order_id, d.order_id)
   WHERE id = k.id
     AND (day, received_on, label, collection_time, order_id)
         IS DISTINCT FROM (k_day, coalesce(received_on, d.received_on), coalesce(label, d.label),
                           coalesce(collection_time, d.collection_time), coalesce(order_id, d.order_id));

  -- The requests (0051, 0055): what the kept visit does not have yet; an Atlas request removed on it stays removed; a
  -- moved Lipidomics request keeps who asked and when (ASTR8, read by admin.stamp_lipidomics_request).
  moved_for := ARRAY(SELECT r FROM unnest(d.requested_for) AS r
                      WHERE NOT (r = ANY(k.requested_for))
                        AND NOT (r = 'behaviour_atlas' AND k.requested_for_cleared_at IS NOT NULL)
                      ORDER BY r);
  IF cardinality(moved_for) > 0 OR (k.requested_by IS NULL AND d.requested_by IS NOT NULL)
     OR (k.partner_recipient IS NULL AND d.partner_recipient IS NOT NULL) THEN
    IF 'lipidomics' = ANY(moved_for) THEN
      PERFORM set_config('admin.merged_lipidomics_request',
        jsonb_build_object('visit_id', k.id, 'by', d.lipidomics_requested_by, 'at', d.lipidomics_requested_at)::text, true);
    END IF;
    PERFORM admin.merge_visit_requests(k.id, d.requested_by, moved_for,
                                       CASE WHEN k.partner_recipient IS NULL THEN d.partner_recipient END);
    PERFORM set_config('admin.merged_lipidomics_request', '', true);
  END IF;

  -- The samples, archived ones too (the reassignment trigger requests the kept visit as it would for any move).
  UPDATE admin.sample SET visit_id = k.id WHERE visit_id = d.id;
  GET DIAGNOSTICS n_samples = ROW_COUNT;

  -- The comment (0054; one row per visit, never deleted: the dropped visit keeps its own row), with its author and time.
  IF dc.comment IS NOT NULL AND kc.comment IS NULL THEN
    INSERT INTO admin.visit_comment AS vc (visit_id, comment, comment_by, comment_at)
    VALUES (k.id, dc.comment, dc.comment_by, dc.comment_at)
    ON CONFLICT (visit_id) DO UPDATE
       SET comment = EXCLUDED.comment, comment_by = EXCLUDED.comment_by, comment_at = EXCLUDED.comment_at
     WHERE vc.visit_id = EXCLUDED.visit_id;
  END IF;
  -- The conditions (0065; written once: copied only when the kept visit has none).
  IF dcond.visit_id IS NOT NULL AND kcond.visit_id IS NULL THEN
    INSERT INTO admin.visit_condition (visit_id, conditions, set_by, set_at)
    VALUES (k.id, dcond.conditions, dcond.set_by, dcond.set_at) ON CONFLICT (visit_id) DO NOTHING;
  END IF;

  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), k.client_id, 'visit_merge', k.id, 'INSERT', NULL,
          jsonb_build_object('kept', k.id, 'dropped', d.id, 'patient_id', k.patient_id, 'day', k_day,
                             'samples_moved', n_samples, 'dropped_token', d.tube_token, 'reason', v_reason));
  RETURN jsonb_build_object('kept', k.id, 'dropped', d.id, 'day', k_day, 'samples_moved', n_samples,
                            'dropped_token_withdrawn', d.tube_token IS NOT NULL);
END $$;

-- ---------------------------------------------------------------- 5. admin.pending_draw (ASTR1, ASTR6)

-- The patient's live pending tube (day NULL) that is the draw of these samples of the order, or why none is. The proof
-- is a reception day: of the sample's own live shipment, else of any live shipment of the order. A tube is ruled out
-- when a sample's proof names other days (contradicted), when it came with another order, or when it holds an Atlas
-- token and p_day is outside 0-999 (p_day NULL: a donor's tube, which takes no day). The draw is the one tube received
-- on a proven day; else the patient's only pending tube when nothing rules it out. kept_reason: why the tubes ruled out
-- were left pending (NULL when there is no pending tube, or several none of which is proven or ruled out).
CREATE OR REPLACE FUNCTION admin.pending_draw(p_patient uuid, p_order uuid, p_samples uuid[], p_day int,
                                              OUT visit_id uuid, OUT kept_reason text)
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n_all int; n_fit int; n_shown int; shown_id text; fit_id text; any_other_order boolean; any_contradicted boolean; any_bad_token boolean;
BEGIN
  WITH order_days AS (
    SELECT coalesce(array_agg(DISTINCT (sh.received_at AT TIME ZONE 'America/New_York')::date), '{}') AS days
      FROM admin.shipment sh WHERE sh.order_id = p_order AND sh.archived_at IS NULL AND sh.received_at IS NOT NULL
  ), proof AS (
    SELECT CASE WHEN own.id IS NOT NULL THEN ARRAY[(own.received_at AT TIME ZONE 'America/New_York')::date] ELSE od.days END AS days
      FROM admin.sample x
      CROSS JOIN order_days od
      LEFT JOIN admin.shipment own ON own.id = x.shipment_id AND own.archived_at IS NULL AND own.received_at IS NOT NULL
     WHERE x.id = ANY(p_samples)
  ), pending AS (
    SELECT v.id,
           v.received_on IS NOT NULL AND EXISTS (SELECT FROM proof WHERE cardinality(proof.days) > 0 AND NOT (v.received_on = ANY(proof.days))) AS contradicted,
           v.received_on IS NOT NULL AND EXISTS (SELECT FROM proof WHERE v.received_on = ANY(proof.days)) AS shown,
           v.order_id IS NOT NULL AND v.order_id <> p_order AS other_order,
           v.tube_token IS NOT NULL AND p_day IS NOT NULL AND p_day NOT BETWEEN 0 AND 999 AS bad_token
      FROM admin.visit v
     WHERE v.patient_id = p_patient AND v.day IS NULL AND v.archived_at IS NULL
  ), judged AS (
    SELECT *, NOT contradicted AND NOT other_order AND NOT bad_token AS fit FROM pending
  )
  SELECT count(*), count(*) FILTER (WHERE fit), count(*) FILTER (WHERE fit AND shown),
         min(id::text) FILTER (WHERE fit AND shown), min(id::text) FILTER (WHERE fit),
         coalesce(bool_or(judged.other_order), false), coalesce(bool_or(judged.contradicted), false), coalesce(bool_or(judged.bad_token), false)
    INTO n_all, n_fit, n_shown, shown_id, fit_id, any_other_order, any_contradicted, any_bad_token
    FROM judged;
  IF n_shown = 1 THEN
    visit_id := shown_id::uuid;
  ELSIF n_all = 1 AND n_fit = 1 THEN
    visit_id := fit_id::uuid;
  ELSIF n_all > 0 THEN
    kept_reason := CASE
      WHEN n_all = 1 AND any_other_order THEN 'This patient has a pending tube that came with another order: it was left pending (set its day or merge it by hand)'
      WHEN n_all = 1 AND any_contradicted THEN 'This patient has a pending tube received on another day than this sample''s shipment: it was left pending (set its day or merge it by hand)'
      WHEN n_all = 1 AND any_bad_token THEN 'This patient has a pending tube with an Atlas token, which takes a day from 0 to 999: it was left pending (set its day or merge it by hand)'
      WHEN n_fit = 0 AND any_contradicted AND NOT any_other_order THEN 'This patient has a pending tube received on another day than this sample''s shipment: it was left pending (set its day or merge it by hand)'
      WHEN n_fit = 0 AND any_other_order THEN 'This patient has a pending tube that came with another order: it was left pending (set its day or merge it by hand)'
      END; -- several tubes none of which is ruled out or proven: nothing is guessed, and nothing to report (as 0066)
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION admin.pending_draw(uuid, uuid, uuid[], int) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 6. admin.assign_order_visits (ASTR1, 3, 4, 5, 6, 9, 10)

-- 0066's body, reorganised by draw: the order's samples are resolved to patients (a term whose new code the table
-- refuses is reported, ASTR5), locked (ASTR10), then taken one draw at a time (patient and day; a donor's draw has no
-- day, ASTR6). For each, in one block (ASTR4): the patient is locked, the visit found and locked (re-resolved when it
-- changed meanwhile, ASTR3), else the proven pending tube dated (ASTR1) or a new visit created, and the samples linked
-- one by one; when none links, the block is undone. Refusals are stored for the lab (ASTR9). Same keys as 0066, plus
-- 'pending_kept' only when there is one.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int := 0; n_dated int := 0; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; bad_terms text[] := '{}'; bad_reasons text[] := '{}';
        t_samples uuid[]; t_people uuid[]; one_new_day uuid[]; grp record; target admin.visit; link record;
        d_visit uuid; d_reason text; why text; created boolean; dated boolean; reused boolean; undone boolean; attempts int;
        g_linked uuid[]; g_refused jsonb; refused jsonb := '[]'; refused_ids uuid[] := '{}'; kept jsonb := '[]';
        v_hint text; v_new_code text;
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time

  -- Each term the order's live samples name, once (ignoring case and the ends' spaces): the client's exact stored code
  -- first (as before 0061), else the person its key names (never renamed), else a new one with the canonical spelling
  -- (a term that is not letters and a number keeps its trimmed text, as before). Ambiguous terms stay unlinked; a term
  -- whose new code the table refuses is reported with its samples (ASTR5).
  FOR term IN
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) lower(btrim(x.patient_term)) AS exact, btrim(x.patient_term) AS text
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  LOOP
    v_new_code := coalesce(admin.person_standard_code(term.text), term.text);
    BEGIN
      resolved := admin.resolve_person(o.client_id, term.text, v_new_code, false, true, true);
    EXCEPTION WHEN check_violation OR not_null_violation OR invalid_parameter_value OR string_data_right_truncation THEN
      bad_terms := bad_terms || term.exact;
      bad_reasons := bad_reasons || CASE WHEN char_length(v_new_code) > 80 THEN 'A patient ID is 80 characters at most'
                                         ELSE 'This patient ID cannot be recorded: correct the PatientTerm' END;
      CONTINUE;
    END;
    IF resolved.outcome IN ('found', 'archived', 'created') THEN
      terms := terms || term.exact;
      people := people || resolved.person_id;
      IF resolved.outcome = 'created' THEN n_patients := n_patients + 1; END IF;
    END IF;
  END LOOP;

  -- Each sample's patient: the one of the visit it is already linked to while its PatientTerm still names that patient
  -- (the exact code or the person key; a rerun never moves it to an alias), else the one its term resolved to.
  SELECT coalesce(array_agg(x.id ORDER BY x.sample_number), '{}'),
         coalesce(array_agg(coalesce(cur.patient_id, m.patient_id) ORDER BY x.sample_number), '{}')
    INTO t_samples, t_people
    FROM admin.sample x
    LEFT JOIN LATERAL (SELECT v.patient_id FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
                        WHERE v.id = x.visit_id AND (lower(p.code) = lower(btrim(x.patient_term))
                                                     OR admin.person_key(p.code) = admin.person_key(x.patient_term))) cur ON true
    LEFT JOIN unnest(terms, people) AS m(term, patient_id) ON m.term = lower(btrim(x.patient_term))
   WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
     AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     AND coalesce(cur.patient_id, m.patient_id) IS NOT NULL;

  -- ASTR5: the samples of a refused term, reported and stored; never linked.
  SELECT coalesce(jsonb_agg(jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code, 'reason', b.reason) ORDER BY x.sample_number), '[]')
    INTO g_refused
    FROM admin.sample x JOIN unnest(bad_terms, bad_reasons) AS b(term, reason) ON b.term = lower(btrim(x.patient_term))
   WHERE x.order_id = o.id AND x.archived_at IS NULL AND NOT (x.id = ANY(t_samples));
  IF jsonb_array_length(g_refused) > 0 THEN
    refused := refused || (SELECT jsonb_agg(e - 'sample_id') FROM jsonb_array_elements(g_refused) e);
    refused_ids := refused_ids || ARRAY(SELECT (e ->> 'sample_id')::uuid FROM jsonb_array_elements(g_refused) e);
    INSERT INTO admin.sample_link_refusal AS r (client_id, order_id, sample_id, reason, refused_by)
      SELECT o.client_id, o.id, (e ->> 'sample_id')::uuid, e ->> 'reason', auth.uid() FROM jsonb_array_elements(g_refused) e
    ON CONFLICT (sample_id) WHERE cleared_at IS NULL DO UPDATE
       SET order_id = EXCLUDED.order_id, reason = EXCLUDED.reason, refused_by = EXCLUDED.refused_by, refused_at = clock_timestamp()
     WHERE r.sample_id = EXCLUDED.sample_id;
  END IF;

  -- ASTR10: the samples first (then, draw by draw, the patient and the visit), the order of the Atlas marking (0051).
  PERFORM FROM admin.sample x WHERE x.id = ANY(t_samples) ORDER BY x.id FOR UPDATE;

  -- The patients with exactly one day this order needs and does not have yet (0066): only their pending tube may be
  -- dated (two new days and one pending tube: which draw it was is not known, so nothing is guessed).
  one_new_day := ARRAY(
    SELECT t.patient_id
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     WHERE NOT EXISTS (SELECT FROM admin.visit v WHERE v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term))
     GROUP BY t.patient_id
    HAVING count(DISTINCT admin.visit_day(x.time_point_term)) = 1);

  -- One draw at a time: a patient and a day (a donor's draw has no day, ASTR6), in patient order.
  FOR grp IN
    SELECT t.patient_id, admin.is_donor_code(p.code) AS donor,
           CASE WHEN admin.is_donor_code(p.code) THEN NULL ELSE admin.visit_day(x.time_point_term) END AS day,
           array_agg(x.id ORDER BY x.sample_number) AS samples,
           array_agg(x.sample_code ORDER BY x.sample_number) AS codes,
           (array_agg(admin.visit_label(x.time_point_term) ORDER BY x.sample_number))[1] AS label
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
      JOIN admin.patient p ON p.id = t.patient_id
     GROUP BY 1, 2, 3
     ORDER BY 1, 3
  LOOP
    created := false; dated := false; reused := false; undone := false; why := NULL;
    g_linked := '{}'; g_refused := '[]';
    BEGIN -- ASTR4: the visit's dating or creation and its links stand or fall together
      PERFORM FROM admin.patient WHERE id = grp.patient_id FOR SHARE; -- the patient before its visit (0051)
      attempts := 0;
      LOOP
        attempts := attempts + 1;
        IF attempts > 10 THEN
          RAISE EXCEPTION 'The tubes of a patient kept changing while its samples were linked: link again' USING ERRCODE = '40001';
        END IF;
        d_visit := NULL; d_reason := NULL;
        IF grp.donor THEN
          -- The live tube of this donor all the draw's samples are already on stays theirs.
          SELECT v.* INTO target FROM admin.visit v
           WHERE v.id = (SELECT CASE WHEN count(DISTINCT x.visit_id) = 1 AND count(x.visit_id) = count(*) THEN min(x.visit_id::text)::uuid END
                           FROM admin.sample x WHERE x.id = ANY(grp.samples))
             AND v.patient_id = grp.patient_id AND v.archived_at IS NULL
           FOR UPDATE;
          EXIT WHEN FOUND;
          SELECT r.visit_id, r.kept_reason INTO d_visit, d_reason FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, NULL) r;
        ELSE
          -- ASTR3: the visit of that day, locked; a visit changed by a concurrent writer is re-read under the lock (and
          -- skipped when it no longer has that day), so the loop resolves the target again.
          SELECT * INTO target FROM admin.visit WHERE patient_id = grp.patient_id AND day = grp.day FOR UPDATE;
          EXIT WHEN FOUND;
          IF grp.patient_id = ANY(one_new_day) THEN
            SELECT r.visit_id, r.kept_reason INTO d_visit, d_reason FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, grp.day) r;
          END IF;
        END IF;
        why := d_reason;
        IF d_visit IS NOT NULL THEN
          -- ASTR3: the pending tube locked, then chosen again under the lock; when it changed, start over.
          SELECT * INTO target FROM admin.visit
           WHERE id = d_visit AND patient_id = grp.patient_id AND day IS NULL AND archived_at IS NULL FOR UPDATE;
          CONTINUE WHEN NOT FOUND;
          CONTINUE WHEN (SELECT r.visit_id FROM admin.pending_draw(grp.patient_id, o.id, grp.samples, grp.day) r) IS DISTINCT FROM target.id;
          reused := true;
          IF grp.day IS NOT NULL THEN
            UPDATE admin.visit SET day = grp.day, label = coalesce(label, grp.label) WHERE id = target.id RETURNING * INTO target;
            dated := true;
          END IF;
          EXIT;
        END IF;
        IF grp.donor THEN
          INSERT INTO admin.visit (client_id, patient_id, order_id) VALUES (o.client_id, grp.patient_id, o.id) RETURNING * INTO target;
          created := true;
          EXIT;
        END IF;
        INSERT INTO admin.visit (client_id, patient_id, day, label) VALUES (o.client_id, grp.patient_id, grp.day, grp.label)
          ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO target;
        IF FOUND THEN created := true; EXIT; END IF;
      END LOOP;

      IF target.archived_at IS NOT NULL THEN
        -- The day is held by an archived visit (archived by hand): it takes no sample.
        SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                            'reason', 'This patient''s tube of that day is archived: it takes no sample') ORDER BY s.n)
          INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
      ELSE
        -- 0066 (risk 26): one sample at a time; a link the database refuses leaves that sample where it was.
        FOR link IN
          SELECT x.id, x.sample_code, x.visit_id FROM admin.sample x WHERE x.id = ANY(grp.samples) ORDER BY x.sample_number
        LOOP
          IF link.visit_id IS NOT DISTINCT FROM target.id THEN
            g_linked := g_linked || link.id;
            CONTINUE;
          END IF;
          BEGIN
            UPDATE admin.sample SET visit_id = target.id WHERE id = link.id;
            g_linked := g_linked || link.id;
          EXCEPTION WHEN invalid_parameter_value OR check_violation OR object_not_in_prerequisite_state THEN
            g_refused := g_refused || jsonb_build_array(jsonb_build_object('sample_id', link.id, 'sample_code', link.sample_code,
                                                                           'reason', admin.link_refusal_reason(SQLERRM)));
          END;
        END LOOP;
        IF cardinality(g_linked) = 0 AND (created OR dated) THEN
          RAISE EXCEPTION 'No sample took the tube' USING HINT = 'admin.assign_order_visits:undo';
        END IF;
      END IF;
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
      IF v_hint IS DISTINCT FROM 'admin.assign_order_visits:undo' THEN RAISE; END IF;
      -- ASTR4: the tube's dating or creation is undone with the block; the refusals stay reported.
      undone := true; created := false; dated := false;
    END;

    IF created THEN n_visits := n_visits + 1; END IF;
    IF dated THEN n_dated := n_dated + 1; END IF;
    IF why IS NOT NULL AND NOT reused AND NOT undone THEN
      kept := kept || (SELECT jsonb_agg(jsonb_build_object('sample_code', c, 'reason', why)) FROM unnest(grp.codes) AS c);
    END IF;
    IF jsonb_array_length(g_refused) > 0 THEN
      refused := refused || (SELECT jsonb_agg(e - 'sample_id') FROM jsonb_array_elements(g_refused) e);
      refused_ids := refused_ids || ARRAY(SELECT (e ->> 'sample_id')::uuid FROM jsonb_array_elements(g_refused) e);
      -- ASTR9: kept for the lab (one open row per sample) until a later link succeeds.
      INSERT INTO admin.sample_link_refusal AS r (client_id, order_id, sample_id, reason, refused_by)
        SELECT o.client_id, o.id, (e ->> 'sample_id')::uuid, e ->> 'reason', auth.uid() FROM jsonb_array_elements(g_refused) e
      ON CONFLICT (sample_id) WHERE cleared_at IS NULL DO UPDATE
         SET order_id = EXCLUDED.order_id, reason = EXCLUDED.reason, refused_by = EXCLUDED.refused_by, refused_at = clock_timestamp()
       WHERE r.sample_id = EXCLUDED.sample_id;
    END IF;
    IF cardinality(g_linked) > 0 THEN
      UPDATE admin.sample_link_refusal SET cleared_at = clock_timestamp() WHERE sample_id = ANY(g_linked) AND cleared_at IS NULL;
    END IF;
  END LOOP;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', admin.shown_term(x.time_point_term)) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT admin.refuses_patient_code(x.patient_term)
                              AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT (x.id = ANY(refused_ids)) AND (admin.refuses_patient_code(x.patient_term)
                              OR admin.visit_day(x.time_point_term) IS NOT NULL)), '[]')),
    count(*) FILTER (WHERE x.visit_id IS NULL AND admin.refuses_patient_code(x.patient_term))
    INTO result, n_refused
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
  IF n_refused > 0 THEN
    RAISE NOTICE 'Skipped % samples with patient codes that resemble medical record numbers', n_refused;
  END IF;
  -- The keys added since 0061 only when they say something, so an answer without them is 0061's, key for key.
  IF n_dated > 0 THEN result := result || jsonb_build_object('visits_dated', n_dated); END IF;
  IF jsonb_array_length(refused) > 0 THEN result := result || jsonb_build_object('refused', refused); END IF;
  IF jsonb_array_length(kept) > 0 THEN result := result || jsonb_build_object('pending_kept', kept); END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 7. the Atlas registry revision (ASTR13)

-- 0066 reports a token whose visit is archived as withdrawn ('archived'); a visit archived before it changed state or
-- reason for the Atlas without any write, so the revision did not move. Bumped here only when such a visit exists.
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton
   AND EXISTS (SELECT FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id JOIN admin.client c ON c.id = p.client_id
                WHERE v.tube_token IS NOT NULL AND v.archived_at IS NOT NULL AND p.archived_at IS NULL AND c.archived_at IS NULL);

NOTIFY pgrst, 'reload schema';
