-- Where a mother tube is and what leaves for the partner centre (campaign "sample sync risks", batch W5, risks 15 and 16).
-- 0001-0077 are never edited; everything here is additive and replay-safe (IF NOT EXISTS, OR REPLACE).
--
-- 1. Risk 15: the mother tube (the visit received in Receive a tube) gets an optional place: a freezer, a box and a
--    position, in the freezer and box catalog of 0041. admin.visit_box_position mirrors admin.box_position (0001, 0025):
--    one live row per tube, a move archives the old row ('moved') and inserts the new one, clearing archives it with the
--    lab's reason; nothing is deleted; every insert and update is audited (zz_audit). The freezer is the box's: a box
--    with a recorded place must be in the freezer chosen (refused otherwise), a box without one is recorded there
--    (admin.storage_box_location, as set_box_location writes it, no rack). An archived freezer is refused (55000).
--    Boxes have no archived state in 0041 (a box is a label; only freezers and racks are archived, and neither can be
--    archived while it holds a box), so there is no archived box to refuse beyond the box's archived freezer.
--    One slot, one holder (0041) now covers three tables: an aliquot in Storage (box_position), a checked-in tube of
--    Receive shipment (shipment_tube) and a received mother tube (visit_box_position); admin.refuse_shared_slot is
--    recreated from 0041's body with the third table (PT409).
--    Writers: admin.set_visit_location (set or change) and admin.clear_visit_location (with a reason, as a visit fix),
--    for the roles that receive tubes (admin.require_lab_writer); admin.receive_tube and admin.receive_tube_label take
--    an optional p_freezer_id, p_box and p_position (all three or none), recreated from their latest bodies (0068 and
--    0071) with the place written inside the same transaction. A reception without a place is unchanged; the repeat of a
--    reception (the same request key) returns the first answer and never moves the tube. Read: lab staff only, as the
--    visit (0056).
-- 2. Risk 16: an outbound shipment to a partner centre: admin.partner_shipment (the partner centre, date sent, carrier,
--    tracking number, who packed it, and the receipt: date and who confirmed it, both null while not confirmed yet) and
--    admin.partner_shipment_item (each tube or aliquot it contained). Lab staff only (admin.is_lab_staff, the roles that
--    write receptions); client members read nothing. Writers: admin.create_partner_shipment and
--    admin.confirm_partner_shipment_receipt (admin.require_lab_writer). The free text (partner centre, carrier, who
--    confirmed) is trimmed as 0051's partner recipient (admin.atlas_partner_recipient) and refused when it is
--    record-number-shaped (admin.atlas_partner_recipient_has_mrn). The tracking number is not checked that way (every
--    carrier's tracking number has seven digits or more): it is letters, digits, spaces and hyphens only, 40 at most.
--    A tube or aliquot that is archived, or already in another shipment not archived, is refused. The Atlas bridge
--    (admin.atlas_expectations, 0051-0077) is not changed and reads none of these tables.

-- ---------------------------------------------------------------- 1. the mother tube's place

CREATE TABLE IF NOT EXISTS admin.visit_box_position (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_reason text,
  client_id       uuid NOT NULL REFERENCES admin.client,
  visit_id        uuid NOT NULL,
  box             text NOT NULL CHECK (box = btrim(box) AND box <> '' AND length(box) <= 120),
  "position"      text NOT NULL CHECK ("position" = btrim("position") AND "position" <> '' AND length("position") <= 40),
  placed_by       uuid REFERENCES auth.users,
  FOREIGN KEY (visit_id, client_id) REFERENCES admin.visit (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);
-- A tube has one live place; a slot holds one live tube (compared trimmed and in any case, as refuse_shared_slot).
CREATE UNIQUE INDEX IF NOT EXISTS visit_box_position_live_visit ON admin.visit_box_position (visit_id) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS visit_box_position_live_slot ON admin.visit_box_position (upper(box), upper("position")) WHERE archived_at IS NULL;

CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.visit_box_position FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.visit_box_position FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.visit_box_position FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.visit_box_position ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS visit_box_position_read ON admin.visit_box_position;
CREATE POLICY visit_box_position_read ON admin.visit_box_position FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.visit_box_position FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.visit_box_position TO authenticated;

-- 0041's body, with the received mother tubes (visit_box_position) as the third holder of a slot.
CREATE OR REPLACE FUNCTION admin.refuse_shared_slot() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  v_box text;
  v_position text;
  holder text;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.box IS NULL OR NEW."position" IS NULL THEN RETURN NEW; END IF;
  v_box := upper(btrim(NEW.box));
  v_position := upper(btrim(NEW."position"));
  -- The three tables take the same lock for a slot, so the second writer sees the first one's row.
  PERFORM pg_advisory_xact_lock(hashtext('admin.slot:' || v_box || '|' || v_position));
  IF TG_TABLE_NAME <> 'shipment_tube' THEN
    SELECT x.sample_code INTO holder FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id
     WHERE upper(btrim(t.box)) = v_box AND upper(btrim(t."position")) = v_position AND t.archived_at IS NULL LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Box % position % holds tube % (checked in at Receive shipment); choose another position', NEW.box, NEW."position", holder
        USING ERRCODE = 'PT409';
    END IF;
  END IF;
  IF TG_TABLE_NAME <> 'box_position' THEN
    SELECT a.aliquot_code INTO holder FROM admin.box_position p JOIN admin.aliquot a ON a.id = p.aliquot_id
     WHERE upper(btrim(p.box)) = v_box AND upper(btrim(p.position)) = v_position AND p.archived_at IS NULL LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'box % position % already holds aliquot % in Storage; choose another position', NEW.box, NEW."position", holder
        USING ERRCODE = 'PT409';
    END IF;
  END IF;
  -- 0082: a received mother tube (never named: its patient's code is the lab's).
  IF EXISTS (SELECT FROM admin.visit_box_position t
              WHERE upper(t.box) = v_box AND upper(t."position") = v_position AND t.archived_at IS NULL
                AND (TG_TABLE_NAME <> 'visit_box_position' OR t.id <> NEW.id)) THEN
    RAISE EXCEPTION 'Box % position % holds a received tube (Receive a tube); choose another position', NEW.box, NEW."position"
      USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER one_slot BEFORE INSERT OR UPDATE OF box, "position", archived_at ON admin.visit_box_position
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_shared_slot();

-- The place sent: all three (trimmed) or none. Returns false for none.
CREATE OR REPLACE FUNCTION admin.visit_place_given(p_freezer_id uuid, p_box text, p_position text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE n int := (p_freezer_id IS NOT NULL)::int + (nullif(btrim(p_box), '') IS NOT NULL)::int + (nullif(btrim(p_position), '') IS NOT NULL)::int;
BEGIN
  IF n = 0 THEN RETURN false; END IF;
  IF n < 3 THEN RAISE EXCEPTION 'Choose the freezer, the box and the position, or none of them' USING ERRCODE = '22023'; END IF;
  IF length(btrim(p_box)) > 120 THEN RAISE EXCEPTION 'The box is 120 characters at most' USING ERRCODE = '22023'; END IF;
  IF length(btrim(p_position)) > 40 THEN RAISE EXCEPTION 'The position is 40 characters at most' USING ERRCODE = '22023'; END IF;
  RETURN true;
END $$;

-- Put a locked, live visit in a freezer, box and position; the caller checked the role and locked the visit. The same
-- place again writes nothing. Returns the live placement's id.
CREATE OR REPLACE FUNCTION admin.place_visit_tube(p_visit admin.visit, p_freezer_id uuid, p_box text, p_position text) RETURNS uuid
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE f admin.freezer; loc admin.storage_box_location; other admin.freezer; cur admin.visit_box_position;
        v_box text := btrim(p_box); v_position text := btrim(p_position); v_id uuid;
BEGIN
  SELECT * INTO f FROM admin.freezer WHERE id = p_freezer_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Freezer not found' USING ERRCODE = 'P0002'; END IF;
  IF f.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Freezer % is archived; choose another one', f.name USING ERRCODE = '55000'; END IF;
  -- The box's place (0041): the freezer chosen, or recorded there when the box has none.
  SELECT * INTO loc FROM admin.storage_box_location WHERE box = v_box FOR UPDATE;
  IF FOUND AND loc.freezer_id IS NOT NULL AND loc.freezer_id <> f.id THEN
    SELECT * INTO other FROM admin.freezer WHERE id = loc.freezer_id;
    RAISE EXCEPTION 'Box % is in freezer %; choose that freezer or another box', v_box, other.name USING ERRCODE = '22023';
  END IF;
  IF NOT FOUND OR loc.freezer_id IS NULL THEN
    INSERT INTO admin.storage_box_location (box, freezer_id, rack_id, updated_by) VALUES (v_box, f.id, NULL, auth.uid())
    ON CONFLICT (box) DO UPDATE SET freezer_id = EXCLUDED.freezer_id, rack_id = NULL, updated_at = now(), updated_by = EXCLUDED.updated_by;
  END IF;
  SELECT * INTO cur FROM admin.visit_box_position WHERE visit_id = p_visit.id AND archived_at IS NULL FOR UPDATE;
  IF FOUND AND upper(cur.box) = upper(v_box) AND upper(cur."position") = upper(v_position) THEN RETURN cur.id; END IF;
  IF FOUND THEN
    UPDATE admin.visit_box_position SET archived_at = now(), archived_reason = 'moved' WHERE id = cur.id;
  END IF;
  BEGIN
    INSERT INTO admin.visit_box_position (client_id, visit_id, box, "position", placed_by)
      VALUES (p_visit.client_id, p_visit.id, v_box, v_position, auth.uid()) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN -- another tube took the slot at the same moment
    RAISE EXCEPTION 'Box % position % was just taken by another tube', v_box, v_position USING ERRCODE = 'PT409';
  END;
  RETURN v_id;
END $$;

-- The tube's page: set or change its place. Returns the live placement's id.
CREATE OR REPLACE FUNCTION admin.set_visit_location(p_visit_id uuid, p_freezer_id uuid, p_box text, p_position text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit;
BEGIN
  PERFORM admin.require_lab_writer('set where a tube is');
  IF NOT admin.visit_place_given(p_freezer_id, p_box, p_position) THEN
    RAISE EXCEPTION 'Choose the freezer, the box and the position' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051).
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  RETURN admin.place_visit_tube(v, p_freezer_id, p_box, p_position);
END $$;

-- The tube's page: the tube leaves its box (used up, discarded, sent away), with the reason (as a tube's fix, 0066).
CREATE OR REPLACE FUNCTION admin.clear_visit_location(p_visit_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; cur admin.visit_box_position; v_reason text;
BEGIN
  PERFORM admin.require_lab_writer('set where a tube is');
  v_reason := admin.visit_fix_reason(p_reason);
  v := admin.lock_atlas_visit(p_visit_id);
  SELECT * INTO cur FROM admin.visit_box_position WHERE visit_id = v.id AND archived_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This tube is not in a box' USING ERRCODE = '55000'; END IF;
  UPDATE admin.visit_box_position SET archived_at = now(), archived_reason = v_reason WHERE id = cur.id;
END $$;

-- ---------------------------------------------------------------- 1b. admin.receive_tube and receive_tube_label with a place

-- Replay-safe: the old signatures are dropped if present, the new ones replaced.
DROP FUNCTION IF EXISTS admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean);
DROP FUNCTION IF EXISTS admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean);

-- 0068's body, plus the optional place (p_freezer_id, p_box, p_position: all three or none), written after the visit
-- and before the reception's key; the repeat of a reception returns before it, so it never moves the tube.
CREATE OR REPLACE FUNCTION admin.receive_tube(
  p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_create_only boolean DEFAULT false, p_request_key uuid DEFAULT NULL,
  p_patient_chosen boolean DEFAULT false, p_confirm_new boolean DEFAULT false,
  p_freezer_id uuid DEFAULT NULL, p_box text DEFAULT NULL, p_position text DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; o admin."order"; p admin.patient; v admin.visit; resolved record; done admin.reception_request;
        v_key text := admin.person_key(p_code); v_fingerprint text; v_patient_created boolean := false; v_visit_created boolean;
        result jsonb; v_day int := p_day; v_place boolean;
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
  -- 0082: a half place is refused before anything is written.
  v_place := admin.visit_place_given(p_freezer_id, p_box, p_position);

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
  -- 0082 (risk 15): the tube's place, in the same transaction (a taken slot or an archived freezer records nothing).
  IF v_place THEN PERFORM admin.place_visit_tube(v, p_freezer_id, p_box, p_position); END IF;
  result := jsonb_build_object('patient_id', p.id, 'visit_id', v.id, 'patient_created', v_patient_created,
                               'visit_created', v_visit_created, 'tube_token', v.tube_token, 'tube_issue', v.tube_issue,
                               'received_on', v.received_on);
  IF p_request_key IS NOT NULL THEN
    INSERT INTO admin.reception_request (request_key, actor, fingerprint, result)
      VALUES (p_request_key, auth.uid(), v_fingerprint, result);
  END IF;
  RETURN result;
END $$;

-- 0071's body, passing the place on to admin.receive_tube.
CREATE OR REPLACE FUNCTION admin.receive_tube_label(
  p_label text, p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_create_only boolean DEFAULT false, p_request_key uuid DEFAULT NULL,
  p_patient_chosen boolean DEFAULT false, p_confirm_new boolean DEFAULT false,
  p_freezer_id uuid DEFAULT NULL, p_box text DEFAULT NULL, p_position text DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_repeat boolean := p_request_key IS NOT NULL AND EXISTS (SELECT FROM admin.reception_request r WHERE r.request_key = p_request_key);
        result jsonb; twin text;
BEGIN
  result := admin.receive_tube(p_client_id => p_client_id, p_code => p_code, p_day => p_day, p_order_id => p_order_id,
    p_requested_by => p_requested_by, p_requested_for => p_requested_for, p_partner_recipient => p_partner_recipient,
    p_received_on => p_received_on, p_patient_id => p_patient_id, p_create_only => p_create_only, p_request_key => p_request_key,
    p_patient_chosen => p_patient_chosen, p_confirm_new => p_confirm_new,
    p_freezer_id => p_freezer_id, p_box => p_box, p_position => p_position);
  IF v_repeat OR nullif(btrim(p_label), '') IS NULL OR char_length(p_label) > 200 THEN RETURN result; END IF;
  -- admin.receive_tube holds the client's people lock (admin.patient:<client>) until the transaction ends: no patient
  -- of the client is created between this read and the commit.
  SELECT p.code INTO twin FROM admin.patient p
   WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND p.id IS DISTINCT FROM (result ->> 'patient_id')::uuid
     AND admin.patient_code_key(p.code) = admin.patient_code_key(p_label)
   ORDER BY p.created_at, p.id LIMIT 1;
  IF twin IS NOT NULL AND admin.refuses_patient_code(twin) THEN
    RAISE EXCEPTION 'Another patient of this client is recorded as this whole label. Nothing was recorded: ask a lab Owner or Admin which patient this is.'
      USING ERRCODE = '21000', HINT = 'person_label_twin';
  ELSIF twin IS NOT NULL THEN
    RAISE EXCEPTION 'Patient % of this client is recorded as this whole label. Nothing was recorded: read the label again and choose % or the person and day it reads as.', twin, twin
      USING ERRCODE = '21000', HINT = 'person_label_twin', DETAIL = twin;
  END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 2. shipments to the partner centre

CREATE TABLE IF NOT EXISTS admin.partner_shipment (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  archived_at          timestamptz,
  archived_reason      text,
  created_by           uuid REFERENCES auth.users,
  partner              text NOT NULL CHECK (partner <> '' AND length(partner) <= 200),
  sent_on              date NOT NULL,
  carrier              text NOT NULL CHECK (carrier <> '' AND length(carrier) <= 80),
  tracking_number      text CHECK (tracking_number ~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$'),
  packed_by            uuid NOT NULL REFERENCES auth.users,
  receipt_confirmed_on date,
  receipt_confirmed_by text CHECK (receipt_confirmed_by <> '' AND length(receipt_confirmed_by) <= 200),
  receipt_recorded_by  uuid REFERENCES auth.users,
  CHECK ((receipt_confirmed_on IS NULL) = (receipt_confirmed_by IS NULL)),
  CHECK (receipt_confirmed_on IS NULL OR receipt_confirmed_on >= sent_on),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);
-- The shipments not confirmed yet.
CREATE INDEX IF NOT EXISTS partner_shipment_unconfirmed ON admin.partner_shipment (sent_on) WHERE receipt_confirmed_on IS NULL AND archived_at IS NULL;

CREATE TABLE IF NOT EXISTS admin.partner_shipment_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  archived_reason text,
  shipment_id     uuid NOT NULL REFERENCES admin.partner_shipment,
  client_id       uuid NOT NULL REFERENCES admin.client,
  visit_id        uuid,
  aliquot_id      uuid,
  FOREIGN KEY (visit_id, client_id) REFERENCES admin.visit (id, client_id),
  FOREIGN KEY (aliquot_id, client_id) REFERENCES admin.aliquot (id, client_id),
  CHECK ((visit_id IS NULL) <> (aliquot_id IS NULL)),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS partner_shipment_item_visit ON admin.partner_shipment_item (shipment_id, visit_id) WHERE visit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS partner_shipment_item_aliquot ON admin.partner_shipment_item (shipment_id, aliquot_id) WHERE aliquot_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS partner_shipment_item_live_visit ON admin.partner_shipment_item (visit_id) WHERE archived_at IS NULL AND visit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS partner_shipment_item_live_aliquot ON admin.partner_shipment_item (aliquot_id) WHERE archived_at IS NULL AND aliquot_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['partner_shipment', 'partner_shipment_item'] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.%I FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.record_audit()', t);
    EXECUTE format('ALTER TABLE admin.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON admin.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON admin.%I FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()))', t || '_read', t);
    EXECUTE format('REVOKE ALL ON admin.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON admin.%I TO authenticated', t);
  END LOOP;
END $$;

-- Free text of a shipment, as 0051's partner recipient: trimmed (NFKC, Unicode blanks), blank as null, record-number
-- shaped refused without repeating it.
CREATE OR REPLACE FUNCTION admin.partner_shipment_text(p_value text, p_label text, p_max int) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v text := admin.atlas_partner_recipient(p_value);
BEGIN
  IF char_length(v) > p_max THEN RAISE EXCEPTION '% is % characters at most', p_label, p_max USING ERRCODE = '22023'; END IF;
  IF admin.atlas_partner_recipient_has_mrn(v) THEN
    RAISE EXCEPTION '% must not contain a medical record number', p_label USING ERRCODE = '22023';
  END IF;
  RETURN v;
END $$;

-- Today in the lab's time zone (as receive_tube's reception date).
CREATE OR REPLACE FUNCTION admin.lab_today() RETURNS date
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$ SELECT (clock_timestamp() AT TIME ZONE 'America/New_York')::date $$;

-- Record what left for the partner centre: the tubes (visits) and aliquots it contained. Returns the shipment's id.
CREATE OR REPLACE FUNCTION admin.create_partner_shipment(
  p_partner text, p_sent_on date, p_carrier text, p_tracking_number text, p_packed_by uuid,
  p_visit_ids uuid[] DEFAULT '{}', p_aliquot_ids uuid[] DEFAULT '{}'
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_partner text; v_carrier text; v_tracking text := nullif(btrim(p_tracking_number), '');
        visits uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_visit_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        aliquots uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_aliquot_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        v admin.visit; a admin.aliquot; v_id uuid; shipped date; tube text;
BEGIN
  PERFORM admin.require_lab_writer('record a shipment to the partner centre');
  v_partner := admin.partner_shipment_text(p_partner, 'The partner centre', 200);
  v_carrier := admin.partner_shipment_text(p_carrier, 'The carrier', 80);
  IF v_partner IS NULL THEN RAISE EXCEPTION 'Enter the partner centre' USING ERRCODE = '22023'; END IF;
  IF v_carrier IS NULL THEN RAISE EXCEPTION 'Enter the carrier' USING ERRCODE = '22023'; END IF;
  IF v_tracking IS NOT NULL AND v_tracking !~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$' THEN
    RAISE EXCEPTION 'A tracking number is letters, digits, spaces and hyphens, 40 at most' USING ERRCODE = '22023';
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

  -- The visits after their patients (0051's order), then the aliquots in id order.
  PERFORM admin.lock_atlas_visits(visits);
  PERFORM FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id FOR SHARE;
  IF (SELECT count(*) FROM admin.visit WHERE id = ANY(visits)) <> cardinality(visits) THEN
    RAISE EXCEPTION 'A tube chosen was not found' USING ERRCODE = 'P0002';
  END IF;
  IF (SELECT count(*) FROM admin.aliquot WHERE id = ANY(aliquots)) <> cardinality(aliquots) THEN
    RAISE EXCEPTION 'An aliquot chosen was not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO admin.partner_shipment (created_by, partner, sent_on, carrier, tracking_number, packed_by)
    VALUES (auth.uid(), v_partner, p_sent_on, v_carrier, v_tracking, p_packed_by) RETURNING id INTO v_id;
  FOR v IN SELECT * FROM admin.visit WHERE id = ANY(visits) ORDER BY id LOOP
    SELECT code INTO tube FROM admin.patient WHERE id = v.patient_id;
    tube := tube || CASE WHEN v.day IS NULL THEN ' (day pending)' ELSE ' day ' || v.day END;
    IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Tube % is archived: it cannot be sent', tube USING ERRCODE = '55000'; END IF;
    SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
     WHERE i.visit_id = v.id AND i.archived_at IS NULL AND s.archived_at IS NULL AND s.id <> v_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Tube % already left in the shipment sent on %', tube, shipped USING ERRCODE = '23505';
    END IF;
    INSERT INTO admin.partner_shipment_item (shipment_id, client_id, visit_id) VALUES (v_id, v.client_id, v.id);
  END LOOP;
  FOR a IN SELECT * FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id LOOP
    IF a.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'Aliquot % is archived: it cannot be sent', a.aliquot_code USING ERRCODE = '55000';
    END IF;
    SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
     WHERE i.aliquot_id = a.id AND i.archived_at IS NULL AND s.archived_at IS NULL AND s.id <> v_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Aliquot % already left in the shipment sent on %', a.aliquot_code, shipped USING ERRCODE = '23505';
    END IF;
    INSERT INTO admin.partner_shipment_item (shipment_id, client_id, aliquot_id) VALUES (v_id, a.client_id, a.id);
  END LOOP;
  RETURN v_id;
END $$;

-- The partner centre confirmed the receipt: the date and who confirmed it (a name or a desk, as they said it).
CREATE OR REPLACE FUNCTION admin.confirm_partner_shipment_receipt(p_shipment_id uuid, p_received_on date, p_confirmed_by text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE s admin.partner_shipment; v_by text;
BEGIN
  PERFORM admin.require_lab_writer('confirm the receipt of a shipment');
  v_by := admin.partner_shipment_text(p_confirmed_by, 'Who confirmed it', 200);
  IF v_by IS NULL THEN RAISE EXCEPTION 'Enter who confirmed the receipt' USING ERRCODE = '22023'; END IF;
  IF p_received_on IS NULL THEN RAISE EXCEPTION 'Enter the date it was received' USING ERRCODE = '22023'; END IF;
  IF p_received_on > admin.lab_today() THEN RAISE EXCEPTION 'The date received cannot be in the future' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM admin.partner_shipment WHERE id = p_shipment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shipment not found' USING ERRCODE = 'P0002'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This shipment is archived' USING ERRCODE = '55000'; END IF;
  IF s.receipt_confirmed_on IS NOT NULL THEN
    RAISE EXCEPTION 'The receipt of this shipment was already confirmed on %', s.receipt_confirmed_on USING ERRCODE = '55000';
  END IF;
  IF p_received_on < s.sent_on THEN
    RAISE EXCEPTION 'The date received is before the date sent (%)', s.sent_on USING ERRCODE = '22023';
  END IF;
  UPDATE admin.partner_shipment SET receipt_confirmed_on = p_received_on, receipt_confirmed_by = v_by, receipt_recorded_by = auth.uid()
   WHERE id = s.id;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.visit_place_given(uuid, text, text), admin.place_visit_tube(admin.visit, uuid, text, text),
  admin.set_visit_location(uuid, uuid, text, text), admin.clear_visit_location(uuid, text),
  admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text),
  admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text),
  admin.partner_shipment_text(text, text, int), admin.lab_today(),
  admin.create_partner_shipment(text, date, text, text, uuid, uuid[], uuid[]), admin.confirm_partner_shipment_receipt(uuid, date, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_location(uuid, uuid, text, text), admin.clear_visit_location(uuid, text),
  admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text),
  admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text),
  admin.create_partner_shipment(text, date, text, text, uuid, uuid[], uuid[]), admin.confirm_partner_shipment_receipt(uuid, date, text)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- Only before any tube has a place or any shipment is recorded worth keeping: the rows below go with their tables.
-- BEGIN;
--   DROP FUNCTION admin.receive_tube_label(text, uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text),
--     admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean, uuid, text, text);
--   -- admin.receive_tube: 0068's body and 0061's grants; admin.receive_tube_label: 0071's body and grants (CREATE FUNCTION).
--   DROP FUNCTION admin.create_partner_shipment(text, date, text, text, uuid, uuid[], uuid[]),
--     admin.confirm_partner_shipment_receipt(uuid, date, text), admin.partner_shipment_text(text, text, int), admin.lab_today(),
--     admin.set_visit_location(uuid, uuid, text, text), admin.clear_visit_location(uuid, text),
--     admin.place_visit_tube(admin.visit, uuid, text, text), admin.visit_place_given(uuid, text, text);
--   DROP TABLE admin.partner_shipment_item, admin.partner_shipment, admin.visit_box_position;
--   -- admin.refuse_shared_slot: 0041's body (CREATE OR REPLACE); its two triggers stay.
--   -- The audit rows of the three tables stay (audit_event is append-only).
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
