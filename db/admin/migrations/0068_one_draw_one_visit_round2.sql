-- One blood draw, one visit: fixes of the second adversarial review of 0066/0067 (campaign "sample sync risks", batch
-- W1-A, round 2, the findings still open; 2026-12-08). 0001-0067 are never edited. Every function replaced here is
-- recreated from its latest body (named in its section) with the same signature, so CREATE OR REPLACE keeps its owner,
-- grants, SECURITY DEFINER and search_path; the new helpers are revoked from everybody. Every UPDATE has a WHERE clause
-- (0052). Running it twice is harmless.
--
--   ASTR1  admin.pending_draw: the order's reception days prove a sample's draw only when the sample has no shipment. A
--          sample whose own shipment is archived or not received yet proves nothing: the pending tube stays pending and
--          the sample is reported in 'pending_kept' ("...has no usable reception date...").
--   ASTR2  admin.receive_tube: a retry (same request key) of a reception whose tube was merged away or archived since
--          (or whose patient was archived) answers the first answer with 'archived': true and no token or issue.
--   ASTR9  admin.assign_order_visits: a sample whose PatientTerm is record-number-like and that keeps the tube it had is
--          reported in 'refused' and stored with a fixed reason (the term is never repeated).
--   ASTR10 The order is locked FOR NO KEY UPDATE (a merge copying it onto its kept tube only needs FOR KEY SHARE); the
--          link locks its samples, then every patient and every visit of those patients in UUID order (as
--          admin.lock_atlas_visits); the writers that may reach the Atlas label guard (0064, which takes the client's
--          lock admin.patient:<client>) take that lock first: merge_visits, receive_tube, set_visit_atlas_request,
--          set_sample_destination and auto_mark_atlas_samples. One order everywhere: client lock, samples, patients,
--          visits.
--   ASTR11 admin.merge_visits refuses to copy a comment of the dropped tube that the current comment rule (0061's
--          admin.set_visit_comment) refuses.
--   ASTR13 The deploy (frontends/deploy/lab-autodeploy/autodeploy.sh) applies all the new migrations of a commit in ONE
--          transaction: 0066's registry change and 0067's revision bump are published together, or not at all.
--   ASTR16 A donor's sample already on a live tube of that donor stays there; the donor's other samples are taken one
--          shipment at a time (a draw), never all of them onto one new tube.
--   ASTR17 The link locks the order's live samples before it reads their terms: a correction committed meanwhile is read.
--   ASTR20 admin.stamp_lipidomics_request no longer reads a session setting: a moved Lipidomics request takes who asked
--          and when from the merged-away visit, named in admin.lipidomics_request_move (new, written only by
--          admin.merge_visits, for its own transaction).
--   ASTR21 admin.receive_tube ignores a day sent for a donor's tube (as the page and 0062's clinical import do).
--   ASTR22 A day given to another tube of the patient while the link dated the pending tube makes the link resolve its
--          target again; a patient whose tubes keep changing refuses its samples only (never the whole order).
--   ASTR23 admin.guard_sample_visit_link (new trigger on admin.sample): a sample is never newly linked to an archived
--          tube or to a tube of an archived patient (the visit and its patient are locked FOR SHARE); the setters of the
--          Atlas request and of the reception date refuse an archived tube; the reassignment trigger (0064) requests
--          only a live tube of a live patient.
--   ASTR24 The rollback below clears the open link refusals when going back past 0067 (0066's link never clears them).
--   ASTR27 The link never dates, creates or links a tube of an archived patient: its new samples are refused ("This
--          patient is archived..."); a sample already on one of its tubes stays.
--
-- Rollback (by hand; no row is deleted, the audit trail keeps every change):
--   1. Tell the Atlas the tokens a merge withdrew (the query at the end of 0067's rollback): they stay withdrawn.
--   2. Run again the bodies of admin.pending_draw, admin.assign_order_visits, admin.merge_visits, admin.receive_tube and
--      admin.stamp_lipidomics_request from 0067_one_draw_one_visit_fixes.sql; admin.set_visit_atlas_request,
--      admin.set_visit_received_on, admin.set_sample_destination and admin.auto_mark_atlas_samples from
--      0051_atlas_bridge.sql; admin.request_atlas_for_reassigned_samples from 0064_legacy_donor_atlas_label.sql
--      (CREATE OR REPLACE keeps their grants and triggers). admin.lipidomics_request_move stays (nothing writes it).
--   3. Then the statements below, as they are. The refusals are cleared because a rollback past 0067 (to 0066's link,
--      which neither writes nor clears them) would leave a sample listed as refused after a later link succeeded; with
--      0067's link they are written again at its next run.
-- BEGIN rollback statements
--   DROP TRIGGER IF EXISTS guard_sample_visit_link ON admin.sample;
--   DROP FUNCTION IF EXISTS admin.guard_sample_visit_link();
--   UPDATE admin.sample_link_refusal SET cleared_at = clock_timestamp() WHERE cleared_at IS NULL;
--   NOTIFY pgrst, 'reload schema';
-- END rollback statements

-- ---------------------------------------------------------------- 1. admin.lipidomics_request_move (ASTR20)

-- A merge's leave to move a Lipidomics request: the kept visit, the merged-away visit whose stamp it takes, and the
-- merge's transaction. Written only by admin.merge_visits (SECURITY DEFINER); nobody else reads or writes it.
CREATE TABLE IF NOT EXISTS admin.lipidomics_request_move (
  kept     uuid NOT NULL REFERENCES admin.visit,
  dropped  uuid NOT NULL REFERENCES admin.visit,
  xact     xid8 NOT NULL DEFAULT pg_current_xact_id(),
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kept, xact)
);
DROP TRIGGER IF EXISTS refuse_delete ON admin.lipidomics_request_move;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.lipidomics_request_move FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.lipidomics_request_move;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.lipidomics_request_move FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
ALTER TABLE admin.lipidomics_request_move ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.lipidomics_request_move FROM PUBLIC, anon, authenticated, service_role;

-- 0067's body; the moved request's author and time come from the merged-away visit the merge named for this transaction.
CREATE OR REPLACE FUNCTION admin.stamp_lipidomics_request() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE had boolean := TG_OP = 'UPDATE' AND 'lipidomics' = ANY(OLD.requested_for);
        src admin.visit;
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
    IF TG_OP = 'UPDATE' THEN
      SELECT d.* INTO src FROM admin.lipidomics_request_move m JOIN admin.visit d ON d.id = m.dropped
       WHERE m.kept = NEW.id AND m.xact = pg_current_xact_id()
         AND d.patient_id = NEW.patient_id AND 'lipidomics' = ANY(d.requested_for) AND d.lipidomics_requested_at IS NOT NULL;
    END IF;
    IF src.id IS NOT NULL THEN
      NEW.lipidomics_requested_by := src.lipidomics_requested_by;
      NEW.lipidomics_requested_at := src.lipidomics_requested_at;
    ELSE
      NEW.lipidomics_requested_by := auth.uid();
      NEW.lipidomics_requested_at := clock_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 2. a sample's link to a tube (ASTR23)

-- A sample newly linked to a tube (inserted with one, or moved): the tube's patient and then the tube are locked FOR
-- SHARE (a merge or an archive of either waits, or is waited for) and must be live. A sample already on a tube that is
-- archived later stays there; only a new link is refused. SECURITY DEFINER: a lab writer's direct write (0018) may not
-- lock admin.visit itself.
CREATE OR REPLACE FUNCTION admin.guard_sample_visit_link() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; v_patient uuid; p_archived timestamptz;
BEGIN
  IF NEW.visit_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.visit_id IS NOT DISTINCT FROM OLD.visit_id) THEN
    RETURN NEW;
  END IF;
  SELECT patient_id INTO v_patient FROM admin.visit WHERE id = NEW.visit_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key says it
  SELECT archived_at INTO p_archived FROM admin.patient WHERE id = v_patient FOR SHARE;
  SELECT * INTO v FROM admin.visit WHERE id = NEW.visit_id FOR SHARE;
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: it takes no sample' USING ERRCODE = '55000';
  END IF;
  IF p_archived IS NOT NULL OR v.patient_id IS DISTINCT FROM v_patient THEN
    RAISE EXCEPTION 'This patient is archived: its tubes take no new sample' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_sample_visit_link() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS guard_sample_visit_link ON admin.sample;
CREATE TRIGGER guard_sample_visit_link BEFORE INSERT OR UPDATE OF visit_id ON admin.sample
  FOR EACH ROW EXECUTE FUNCTION admin.guard_sample_visit_link();

-- 0064's body; only a live tube of a live patient is requested for the Atlas.
CREATE OR REPLACE FUNCTION admin.request_atlas_for_reassigned_samples() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  DECLARE visits uuid[]; v_id uuid;
  BEGIN
    visits := ARRAY(
      SELECT DISTINCT n.visit_id FROM new_samples n
        JOIN old_samples o ON o.id = n.id
        JOIN admin.visit v ON v.id = n.visit_id AND v.client_id = n.client_id
        JOIN admin.sample_destination d ON d.sample_id = n.id
          AND d.destination = 'behaviour_atlas' AND d.unmarked_at IS NULL
       WHERE n.visit_id IS DISTINCT FROM o.visit_id
       ORDER BY n.visit_id
    );
    PERFORM admin.lock_atlas_visits(visits);
    FOREACH v_id IN ARRAY visits LOOP
      -- The locks keep the point 1 eligibility checks valid through the request.
      IF EXISTS (
        SELECT FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
         WHERE v.id = v_id AND v.requested_for_cleared_at IS NULL
           AND v.archived_at IS NULL AND p.archived_at IS NULL
           AND v.received_on IS NOT NULL AND admin.atlas_label(p.code) IS NOT NULL
           AND admin.atlas_label_collision(p.id) IS NULL
           AND NOT ('behaviour_atlas' = ANY(v.requested_for))
           AND EXISTS (SELECT FROM new_samples n WHERE n.visit_id = v.id AND n.client_id = v.client_id)
      ) THEN
        PERFORM admin.merge_visit_requests(v_id, NULL, ARRAY['behaviour_atlas'], NULL);
      END IF;
    END LOOP;
    RETURN NULL;
  END $$;

-- 0051's bodies; the client's lock first (ASTR10), and an archived tube refused after its lock (ASTR23).
CREATE OR REPLACE FUNCTION admin.set_visit_atlas_request(p_visit_id uuid, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit;
BEGIN
  PERFORM admin.require_lab_writer('choose whether a visit is requested for the Atlas');
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the visit is requested for the Atlas' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || client_id::text)) FROM admin.visit WHERE id = p_visit_id;
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  IF p_on THEN
    PERFORM admin.merge_visit_requests(p_visit_id, NULL, ARRAY['behaviour_atlas'], NULL);
  ELSE
    UPDATE admin.visit SET requested_for = array_remove(requested_for, 'behaviour_atlas') WHERE id = p_visit_id;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION admin.set_visit_received_on(p_visit_id uuid, p_received_on date) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit;
BEGIN
  PERFORM admin.require_lab_writer('correct the reception date');
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  UPDATE admin.visit SET received_on = p_received_on WHERE id = p_visit_id;
END $$;

CREATE OR REPLACE FUNCTION admin.set_sample_destination(p_sample_id uuid, p_destination text, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');
  IF p_destination IS DISTINCT FROM 'behaviour_atlas' THEN
    RAISE EXCEPTION 'unknown sample destination %', p_destination USING ERRCODE = '22023';
  END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'Say whether the sample goes there' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || client_id::text)) FROM admin.sample WHERE id = p_sample_id;
  PERFORM admin.mark_atlas_sample(p_sample_id, p_on, false);
END $$;

CREATE OR REPLACE FUNCTION admin.auto_mark_atlas_samples(p_sample_ids uuid[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE selected_samples uuid[]; selected_visits uuid[]; selected_sample uuid;
        n_marked integer := 0; skipped jsonb := '[]'; one_client uuid;
BEGIN
  PERFORM admin.require_lab_writer('choose where a sample goes');
  FOR one_client IN SELECT DISTINCT client_id FROM admin.sample WHERE id = ANY(p_sample_ids) ORDER BY client_id LOOP
    PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || one_client::text));
  END LOOP;

  SELECT ARRAY(
    SELECT x.id FROM admin.sample x
    JOIN admin.visit v ON v.id = x.visit_id AND v.archived_at IS NULL
    JOIN admin.patient p ON p.id = v.patient_id AND p.archived_at IS NULL
    WHERE x.id = ANY(p_sample_ids) AND x.archived_at IS NULL AND v.day >= 0
    ORDER BY x.id FOR UPDATE OF x
  ) INTO selected_samples;

  selected_visits := ARRAY(SELECT DISTINCT visit_id FROM admin.sample WHERE id = ANY(selected_samples));
  PERFORM admin.lock_atlas_visits(selected_visits);

  FOREACH selected_sample IN ARRAY selected_samples LOOP
    BEGIN
      IF admin.mark_atlas_sample(selected_sample, true, true) THEN n_marked := n_marked + 1; END IF;
    EXCEPTION WHEN invalid_parameter_value OR object_not_in_prerequisite_state THEN
      skipped := skipped || jsonb_build_array(jsonb_build_object('sample_id', selected_sample, 'reason', SQLERRM));
    END;
  END LOOP;
  RETURN jsonb_build_object('marked', n_marked, 'skipped', skipped);
END $$;

-- ---------------------------------------------------------------- 3. admin.receive_tube (ASTR2, ASTR10, ASTR21)

-- 0067's body, plus: the client's lock first; a retry of a reception whose tube (or patient) was archived since is
-- answered as archived, without its token; a donor's tube takes no day (one sent is ignored).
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
        result jsonb; v_day int := p_day;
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
      -- 0068 (ASTR2): the tube was merged away or archived since (or its patient): the receipt is history, its token
      -- is not offered for use.
      IF EXISTS (SELECT FROM admin.visit rv JOIN admin.patient rp ON rp.id = rv.patient_id
                  WHERE rv.id = (done.result ->> 'visit_id')::uuid AND (rv.archived_at IS NOT NULL OR rp.archived_at IS NOT NULL)) THEN
        RETURN done.result || jsonb_build_object('archived', true, 'tube_token', NULL, 'tube_issue', NULL);
      END IF;
      RETURN done.result;
    END IF;
  END IF;

  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  -- 0068 (ASTR10): the client's people lock first, also when the person was chosen (resolve_person takes it otherwise),
  -- so the Atlas label guard (0064) never takes it after a visit.
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || c.id::text));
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
  -- 0068 (ASTR21): a donor's tube has no day (A3-18), whoever calls: the day sent is ignored, as the page and the
  -- clinical import (0062) do; the tube is the donor's pending tube of that reception date.
  IF admin.is_donor_code(p.code) THEN v_day := NULL; END IF;

  -- As 0051: the dated visit, or the live pending one of that reception date; retried when a concurrent writer moves it.
  LOOP
    IF v_day IS NOT NULL THEN
      INSERT INTO admin.visit (client_id, patient_id, day, order_id, received_on)
        VALUES (c.id, p.id, v_day, p_order_id, reception_date)
        ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO v;
    ELSE
      INSERT INTO admin.visit (client_id, patient_id, order_id, received_on)
        VALUES (c.id, p.id, p_order_id, reception_date)
        ON CONFLICT (patient_id, received_on) WHERE day IS NULL AND archived_at IS NULL DO NOTHING RETURNING * INTO v;
    END IF;
    v_visit_created := FOUND;
    EXIT WHEN v_visit_created;
    IF v_day IS NOT NULL THEN
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = v_day FOR UPDATE;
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

-- ---------------------------------------------------------------- 4. admin.merge_visits (ASTR10, ASTR11, ASTR20)

-- 0067's body, plus: the client's lock first (ASTR10); a dropped tube's comment the current rule refuses is never
-- copied (ASTR11); a moved Lipidomics request is named in admin.lipidomics_request_move, never in a setting (ASTR20).
CREATE OR REPLACE FUNCTION admin.merge_visits(p_keep uuid, p_drop uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE k admin.visit; d admin.visit; p admin.patient; v_reason text; donor boolean;
        k_day int; moved_for text[]; n_samples int; locked uuid[]; one_client uuid;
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
  -- ASTR10 (0068): the client's people lock first (the link holds it from its start; the Atlas label guard takes it).
  FOR one_client IN SELECT DISTINCT client_id FROM admin.visit WHERE id IN (p_keep, p_drop) ORDER BY client_id LOOP
    PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || one_client::text));
  END LOOP;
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
  -- ASTR11 (0068): a comment written under an older rule is checked by the current one (0061's set_visit_comment)
  -- before it is copied; its author and time are kept.
  IF dc.comment IS NOT NULL AND kc.comment IS NULL
     AND (char_length(dc.comment) > 280 OR admin.looks_like_mrn(admin.ascii_digits(dc.comment)) OR admin.looks_like_record_number(dc.comment)) THEN
    RAISE EXCEPTION 'The comment of the tube merged away does not pass the current comment rules: change or clear it before merging'
      USING ERRCODE = '22023';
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
  -- moved Lipidomics request keeps who asked and when (ASTR8): admin.stamp_lipidomics_request reads them from the
  -- dropped visit this merge names for its own transaction (ASTR20).
  moved_for := ARRAY(SELECT r FROM unnest(d.requested_for) AS r
                      WHERE NOT (r = ANY(k.requested_for))
                        AND NOT (r = 'behaviour_atlas' AND k.requested_for_cleared_at IS NOT NULL)
                      ORDER BY r);
  IF cardinality(moved_for) > 0 OR (k.requested_by IS NULL AND d.requested_by IS NOT NULL)
     OR (k.partner_recipient IS NULL AND d.partner_recipient IS NOT NULL) THEN
    IF 'lipidomics' = ANY(moved_for) THEN
      INSERT INTO admin.lipidomics_request_move (kept, dropped) VALUES (k.id, d.id) ON CONFLICT DO NOTHING;
    END IF;
    PERFORM admin.merge_visit_requests(k.id, d.requested_by, moved_for,
                                       CASE WHEN k.partner_recipient IS NULL THEN d.partner_recipient END);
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

-- ---------------------------------------------------------------- 5. admin.pending_draw (ASTR1)

-- 0067's body. The proof of a sample's draw: the reception day of its own live shipment; the order's reception days
-- only when the sample has no shipment. A sample whose own shipment is archived or not received has no proof
-- ('unproven'): then the patient's only pending tube is not taken on trust, and the reason says why (with several
-- pending tubes none of which is proven, nothing is guessed and nothing reported, as 0066).
CREATE OR REPLACE FUNCTION admin.pending_draw(p_patient uuid, p_order uuid, p_samples uuid[], p_day int,
                                              OUT visit_id uuid, OUT kept_reason text)
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n_all int; n_fit int; n_shown int; shown_id text; fit_id text; any_other_order boolean; any_contradicted boolean; any_bad_token boolean;
        any_unproven boolean;
BEGIN
  WITH proof AS (
    SELECT CASE WHEN x.shipment_id IS NULL
                THEN (SELECT coalesce(array_agg(DISTINCT (sh.received_at AT TIME ZONE 'America/New_York')::date), '{}')
                        FROM admin.shipment sh WHERE sh.order_id = p_order AND sh.archived_at IS NULL AND sh.received_at IS NOT NULL)
                WHEN own.id IS NOT NULL THEN ARRAY[(own.received_at AT TIME ZONE 'America/New_York')::date]
                ELSE '{}'::date[] END AS days,
           x.shipment_id IS NOT NULL AND own.id IS NULL AS unproven
      FROM admin.sample x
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
         coalesce(bool_or(judged.other_order), false), coalesce(bool_or(judged.contradicted), false), coalesce(bool_or(judged.bad_token), false),
         coalesce((SELECT bool_or(proof.unproven) FROM proof), false)
    INTO n_all, n_fit, n_shown, shown_id, fit_id, any_other_order, any_contradicted, any_bad_token, any_unproven
    FROM judged;
  IF n_shown = 1 THEN
    visit_id := shown_id::uuid;
  ELSIF n_all = 1 AND n_fit = 1 AND NOT any_unproven THEN
    visit_id := fit_id::uuid;
  ELSIF n_all > 0 THEN
    kept_reason := CASE
      WHEN n_all = 1 AND any_other_order THEN 'This patient has a pending tube that came with another order: it was left pending (set its day or merge it by hand)'
      WHEN n_all = 1 AND any_contradicted THEN 'This patient has a pending tube received on another day than this sample''s shipment: it was left pending (set its day or merge it by hand)'
      WHEN n_all = 1 AND any_bad_token THEN 'This patient has a pending tube with an Atlas token, which takes a day from 0 to 999: it was left pending (set its day or merge it by hand)'
      WHEN n_all = 1 AND any_unproven THEN 'This sample''s shipment has no usable reception date: the patient''s pending tube was left pending (set its day or merge it by hand)'
      WHEN n_fit = 0 AND any_contradicted AND NOT any_other_order THEN 'This patient has a pending tube received on another day than this sample''s shipment: it was left pending (set its day or merge it by hand)'
      WHEN n_fit = 0 AND any_other_order THEN 'This patient has a pending tube that came with another order: it was left pending (set its day or merge it by hand)'
      END; -- several tubes none of which is ruled out or proven: nothing is guessed, and nothing to report (as 0066)
  END IF;
END $$;

-- ---------------------------------------------------------------- 6. admin.assign_order_visits (ASTR9, 10, 16, 17, 22, 27)

-- 0067's body, plus: the order FOR NO KEY UPDATE and its live samples locked before their terms are read (ASTR10,
-- ASTR17); every patient and visit of the link locked in UUID order before any draw (ASTR10); a record-number-like
-- term on a sample that keeps its old tube is refused and stored (ASTR9); a donor's sample on a live tube of that donor
-- stays, the others are taken one shipment at a time (ASTR16); a day given meanwhile to another tube makes the draw
-- resolve its target again, and a patient whose tubes keep changing refuses its samples only (ASTR22); an archived
-- patient's tubes take no new sample (ASTR27). Same keys as 0067.
CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int := 0; n_dated int := 0; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; bad_terms text[] := '{}'; bad_reasons text[] := '{}';
        t_samples uuid[]; t_people uuid[]; one_new_day uuid[]; held uuid[]; grp record; target admin.visit; link record;
        d_visit uuid; d_reason text; why text; created boolean; dated boolean; reused boolean; undone boolean; attempts int;
        g_linked uuid[]; g_refused jsonb; refused jsonb := '[]'; refused_ids uuid[] := '{}'; kept jsonb := '[]';
        v_hint text; v_new_code text; v_constraint text;
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  -- ASTR10 (0068): FOR NO KEY UPDATE: a merge that copies this order onto its kept tube (a foreign key check, FOR KEY
  -- SHARE) never waits for the link while the link waits for its samples.
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time
  -- ASTR17 (0068): the order's live samples are locked before their terms are read: a correction of a PatientTerm
  -- committed while the link waited is what the link reads.
  PERFORM FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL ORDER BY x.id FOR NO KEY UPDATE;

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

  -- ASTR5: the samples of a refused term; ASTR9 (0068): a sample whose term is record-number-like and that keeps the
  -- tube it had (a fixed reason: the term is never repeated). Reported and stored; never linked.
  SELECT coalesce(jsonb_agg(e ORDER BY n), '[]') INTO g_refused FROM (
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code, 'reason', b.reason) AS e, x.sample_number AS n
      FROM admin.sample x JOIN unnest(bad_terms, bad_reasons) AS b(term, reason) ON b.term = lower(btrim(x.patient_term))
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND NOT (x.id = ANY(t_samples))
    UNION ALL
    SELECT jsonb_build_object('sample_id', x.id, 'sample_code', x.sample_code,
                              'reason', 'The PatientTerm looks like a medical record number: correct it on the sample (it keeps its previous tube)'),
           x.sample_number
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND x.visit_id IS NOT NULL AND admin.refuses_patient_code(x.patient_term)) r;
  IF jsonb_array_length(g_refused) > 0 THEN
    refused := refused || (SELECT jsonb_agg(e - 'sample_id') FROM jsonb_array_elements(g_refused) e);
    refused_ids := refused_ids || ARRAY(SELECT (e ->> 'sample_id')::uuid FROM jsonb_array_elements(g_refused) e);
    INSERT INTO admin.sample_link_refusal AS r (client_id, order_id, sample_id, reason, refused_by)
      SELECT o.client_id, o.id, (e ->> 'sample_id')::uuid, e ->> 'reason', auth.uid() FROM jsonb_array_elements(g_refused) e
    ON CONFLICT (sample_id) WHERE cleared_at IS NULL DO UPDATE
       SET order_id = EXCLUDED.order_id, reason = EXCLUDED.reason, refused_by = EXCLUDED.refused_by, refused_at = clock_timestamp()
     WHERE r.sample_id = EXCLUDED.sample_id;
  END IF;

  -- ASTR10 (0068): every patient of the link, then every visit of theirs, in UUID order (admin.lock_atlas_visits' order,
  -- the Atlas marking's and the merge's), before any draw: no visit is locked later in another order.
  PERFORM FROM admin.patient WHERE id = ANY(t_people) ORDER BY id FOR SHARE;
  PERFORM FROM admin.visit WHERE patient_id = ANY(t_people) ORDER BY id FOR UPDATE;

  -- ASTR16, ASTR27 (0068): samples that stay where they are: a donor's sample on a live tube of that donor (each draw of
  -- a donor is its own tube), and an archived patient's sample on one of its tubes (a historical link).
  held := ARRAY(
    SELECT x.id FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id JOIN admin.patient p ON p.id = t.patient_id
      JOIN admin.visit v ON v.id = x.visit_id AND v.patient_id = t.patient_id
     WHERE (admin.is_donor_code(p.code) AND v.archived_at IS NULL) OR p.archived_at IS NOT NULL);
  IF cardinality(held) > 0 THEN
    UPDATE admin.sample_link_refusal SET cleared_at = clock_timestamp() WHERE sample_id = ANY(held) AND cleared_at IS NULL;
  END IF;

  -- The patients with exactly one day this order needs and does not have yet (0066): only their pending tube may be
  -- dated (two new days and one pending tube: which draw it was is not known, so nothing is guessed).
  one_new_day := ARRAY(
    SELECT t.patient_id
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     WHERE NOT EXISTS (SELECT FROM admin.visit v WHERE v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term))
     GROUP BY t.patient_id
    HAVING count(DISTINCT admin.visit_day(x.time_point_term)) = 1);

  -- One draw at a time: a patient and a day; a donor's draw has no day (ASTR6) and is one shipment (ASTR16).
  FOR grp IN
    SELECT t.patient_id, admin.is_donor_code(p.code) AS donor, p.archived_at IS NOT NULL AS archived,
           CASE WHEN admin.is_donor_code(p.code) THEN NULL ELSE admin.visit_day(x.time_point_term) END AS day,
           CASE WHEN admin.is_donor_code(p.code) THEN x.shipment_id END AS shipment,
           array_agg(x.id ORDER BY x.sample_number) AS samples,
           array_agg(x.sample_code ORDER BY x.sample_number) AS codes,
           (array_agg(admin.visit_label(x.time_point_term) ORDER BY x.sample_number))[1] AS label
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
      JOIN admin.patient p ON p.id = t.patient_id
     WHERE NOT (x.id = ANY(held))
     GROUP BY 1, 2, 3, 4, 5
     ORDER BY 1, 4, 5
  LOOP
    created := false; dated := false; reused := false; undone := false; why := NULL;
    g_linked := '{}'; g_refused := '[]';
    IF grp.archived THEN
      -- ASTR27 (0068): an archived patient's tubes take no new sample, and are never dated or created for one.
      SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                          'reason', 'This patient is archived: its tubes take no new sample') ORDER BY s.n)
        INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
    ELSE
    BEGIN -- ASTR4: the visit's dating or creation and its links stand or fall together
      PERFORM FROM admin.patient WHERE id = grp.patient_id FOR SHARE; -- the patient before its visit (0051)
      attempts := 0;
      LOOP
        attempts := attempts + 1;
        IF attempts > 10 THEN
          -- ASTR22 (0068): this draw's samples are refused, never the whole order.
          RAISE EXCEPTION 'The tubes of this patient kept changing while its samples were linked: link again'
            USING HINT = 'admin.assign_order_visits:busy';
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
          IF grp.day IS NOT NULL THEN
            BEGIN
              UPDATE admin.visit SET day = grp.day, label = coalesce(label, grp.label) WHERE id = target.id RETURNING * INTO target;
            EXCEPTION WHEN unique_violation THEN
              -- ASTR22 (0068): another writer gave that day to another tube of the patient meanwhile: that tube is
              -- the draw now; resolve the target again.
              GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
              IF v_constraint IS DISTINCT FROM 'visit_patient_id_day_key' THEN RAISE; END IF;
              CONTINUE;
            END;
            dated := true;
          END IF;
          reused := true;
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
      IF v_hint = 'admin.assign_order_visits:busy' THEN
        g_linked := '{}';
        SELECT jsonb_agg(jsonb_build_object('sample_id', s.id, 'sample_code', s.code,
                                            'reason', 'The tubes of this patient kept changing while its samples were linked: link again') ORDER BY s.n)
          INTO g_refused FROM unnest(grp.samples, grp.codes) WITH ORDINALITY AS s(id, code, n);
      ELSIF v_hint IS DISTINCT FROM 'admin.assign_order_visits:undo' THEN
        RAISE;
      END IF;
      -- ASTR4: the tube's dating or creation is undone with the block; the refusals stay reported.
      undone := true; created := false; dated := false;
    END;
    END IF;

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

NOTIFY pgrst, 'reload schema';
