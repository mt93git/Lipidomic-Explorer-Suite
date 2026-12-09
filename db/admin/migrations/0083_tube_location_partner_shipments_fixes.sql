-- Fixes of the review of 0082 (campaign "sample sync risks", batch W5, round 1: ASTR1-ASTR14).
-- 0001-0082 are never edited; everything here is additive and replay-safe (IF NOT EXISTS, OR REPLACE). Functions are
-- recreated from their latest bodies: admin.receive_tube, admin.create_partner_shipment, admin.partner_shipment_text,
-- admin.place_visit_tube and admin.refuse_shared_slot from 0082, admin.merge_visits from 0068, admin.set_box_location
-- from 0041; CREATE OR REPLACE keeps their owners, grants, SECURITY DEFINER and pinned search_path.
--
-- 1. ASTR3: one key for a box and a position, admin.slot_key (trimmed, upper case), for the box catalog
--    (admin.storage_box_location) and the live slots of the three holders (box_position, shipment_tube,
--    visit_box_position): one unique index each on the key. Before any index, the migration looks for live rows that
--    already share a key and stops with a message naming them (nothing changed, no row rewritten): the lab moves one
--    of them (Storage, Receive shipment, the tube's page) or, for the catalog, tells the maintainer which spelling
--    stays. admin.refuse_shared_slot now also refuses a slot its own table holds in another case (PT409, the holder
--    named as before). Storage (admin.set_box_location) and the tube's place (admin.place_visit_tube) find a box by its
--    key: "Caja" and "CAJA" are one box in one freezer; a tube takes the catalog's spelling of the box.
-- 2. ASTR2: a box's freezer is decided by its first writer. Storage and the tube's place take one advisory lock per box
--    key before reading the catalog, so a second writer waits and reads the first one's row: a box placed in freezer A
--    by one operator is refused in freezer B for the other one (no ON CONFLICT DO UPDATE overwrite).
-- 3. ASTR14: Storage does not clear the freezer of a box holding received tubes (55000); moving the box to another
--    freezer stays allowed (the tubes move with it).
-- 4. ASTR4: a reception places only a tube without a place; a tube already placed is never moved by a reception (a lost
--    answer retried with another key): moving is admin.set_visit_location's alone.
-- 5. ASTR1, ASTR5, ASTR8, ASTR9, ASTR10, ASTR11: admin.create_partner_shipment locks each aliquot FOR UPDATE before
--    checking it (two shipments of one aliquot take turns); archives the live place of each tube and aliquot it records
--    (reason 'shipped', same transaction); refuses a tube whose patient is archived, a tube asked for another partner
--    centre, and a date sent before the tube's reception; never writes a patient code the patient rule refuses
--    (admin.refuses_patient_code) into an error; refuses an email address in its texts (admin.looks_like_email_address,
--    0076) and a tracking number written as a record (admin.tracking_names_a_record: an explicit clinical prefix such as
--    MRN, NHC or Patient; carriers' numbers pass).
-- 6. ASTR6: admin.merge_visits refuses a merge whose tube merged away has a place or left in a live shipment.
-- The Atlas bridge (admin.atlas_expectations) is not changed.

-- ---------------------------------------------------------------- 1. ASTR3: no live rows already sharing a key

-- Before anything is created: live rows already sharing a key stop the migration (nothing changed, no row rewritten).
-- Box labels and positions are the lab's storage labels, never a patient's.
DO $$
DECLARE dup text;
BEGIN
  SELECT string_agg(k, ', ' ORDER BY k) INTO dup FROM (
    SELECT upper(btrim(box)) AS k FROM admin.storage_box_location GROUP BY 1 HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0083 stopped, nothing changed: the storage box catalog has two rows for box % written in another case or spacing. Tell the maintainer which spelling stays, then apply 0083 again.', dup
      USING ERRCODE = '23505';
  END IF;
  SELECT string_agg(k, '; ' ORDER BY k) INTO dup FROM (
    SELECT upper(btrim(box)) || ' position ' || upper(btrim(position)) AS k FROM admin.box_position
     WHERE archived_at IS NULL GROUP BY upper(btrim(box)), upper(btrim(position)) HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0083 stopped, nothing changed: two live aliquots in Storage share box % (written in another case or spacing). Move one of them in Storage, then apply 0083 again.', dup
      USING ERRCODE = '23505';
  END IF;
  SELECT string_agg(k, '; ' ORDER BY k) INTO dup FROM (
    SELECT upper(btrim(box)) || ' position ' || upper(btrim("position")) AS k FROM admin.shipment_tube
     WHERE archived_at IS NULL AND box IS NOT NULL GROUP BY upper(btrim(box)), upper(btrim("position")) HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0083 stopped, nothing changed: two live checked-in tubes of Receive shipment share box % (written in another case or spacing). Move one of them, then apply 0083 again.', dup
      USING ERRCODE = '23505';
  END IF;
  SELECT string_agg(k, '; ' ORDER BY k) INTO dup FROM (
    SELECT upper(btrim(box)) || ' position ' || upper(btrim("position")) AS k FROM admin.visit_box_position
     WHERE archived_at IS NULL GROUP BY upper(btrim(box)), upper(btrim("position")) HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0083 stopped, nothing changed: two live received tubes share box % (written in another case or spacing). Move one of them on its page, then apply 0083 again.', dup
      USING ERRCODE = '23505';
  END IF;
END $$;

-- The one key of a box or a position: trimmed, upper case (as 0041's refuse_shared_slot compared them). A SQL-standard
-- body: bound when created, so it needs no search_path and the indexes below can use it.
CREATE OR REPLACE FUNCTION admin.slot_key(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN upper(btrim(p_text));
REVOKE EXECUTE ON FUNCTION admin.slot_key(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS storage_box_location_box_key ON admin.storage_box_location (admin.slot_key(box));
CREATE UNIQUE INDEX IF NOT EXISTS box_position_live_slot_key ON admin.box_position (admin.slot_key(box), admin.slot_key(position))
  WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS shipment_tube_live_slot_key ON admin.shipment_tube (admin.slot_key(box), admin.slot_key("position"))
  WHERE archived_at IS NULL AND box IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS visit_box_position_live_slot_key ON admin.visit_box_position (admin.slot_key(box), admin.slot_key("position"))
  WHERE archived_at IS NULL;
-- 0082's index on upper(box), upper(position) is the same key (its box and position are stored trimmed): replaced.
DROP INDEX IF EXISTS admin.visit_box_position_live_slot;

-- 0082's body, with the key and each table's own rows too (another row of the same table in another case: before 0083
-- only the literal unique index of 0001/0032 stood there). The holder is named as before.
CREATE OR REPLACE FUNCTION admin.refuse_shared_slot() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  v_box text;
  v_position text;
  holder text;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.box IS NULL OR NEW."position" IS NULL THEN RETURN NEW; END IF;
  v_box := admin.slot_key(NEW.box);
  v_position := admin.slot_key(NEW."position");
  -- The three tables take the same lock for a slot, so the second writer sees the first one's row.
  PERFORM pg_advisory_xact_lock(hashtext('admin.slot:' || v_box || '|' || v_position));
  SELECT x.sample_code INTO holder FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id
   WHERE admin.slot_key(t.box) = v_box AND admin.slot_key(t."position") = v_position AND t.archived_at IS NULL
     AND (TG_TABLE_NAME <> 'shipment_tube' OR t.id <> NEW.id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Box % position % holds tube % (checked in at Receive shipment); choose another position', NEW.box, NEW."position", holder
      USING ERRCODE = 'PT409';
  END IF;
  SELECT a.aliquot_code INTO holder FROM admin.box_position p JOIN admin.aliquot a ON a.id = p.aliquot_id
   WHERE admin.slot_key(p.box) = v_box AND admin.slot_key(p.position) = v_position AND p.archived_at IS NULL
     AND (TG_TABLE_NAME <> 'box_position' OR p.id <> NEW.id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'box % position % already holds aliquot % in Storage; choose another position', NEW.box, NEW."position", holder
      USING ERRCODE = 'PT409';
  END IF;
  -- 0082: a received mother tube (never named: its patient's code is the lab's).
  IF EXISTS (SELECT FROM admin.visit_box_position t
              WHERE admin.slot_key(t.box) = v_box AND admin.slot_key(t."position") = v_position AND t.archived_at IS NULL
                AND (TG_TABLE_NAME <> 'visit_box_position' OR t.id <> NEW.id)) THEN
    RAISE EXCEPTION 'Box % position % holds a received tube (Receive a tube); choose another position', NEW.box, NEW."position"
      USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------- 2. ASTR2, ASTR3: the box's freezer, one writer at a time

-- 0082's body. 0083: the box found by its key under the box's lock (ASTR2, ASTR3); a box with a freezer keeps it (the
-- first writer's), a box without one takes the freezer chosen; the tube takes the catalog's spelling of the box.
CREATE OR REPLACE FUNCTION admin.place_visit_tube(p_visit admin.visit, p_freezer_id uuid, p_box text, p_position text) RETURNS uuid
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE f admin.freezer; loc admin.storage_box_location; other admin.freezer; cur admin.visit_box_position;
        v_box text := btrim(p_box); v_position text := btrim(p_position); v_id uuid;
BEGIN
  SELECT * INTO f FROM admin.freezer WHERE id = p_freezer_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Freezer not found' USING ERRCODE = 'P0002'; END IF;
  IF f.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Freezer % is archived; choose another one', f.name USING ERRCODE = '55000'; END IF;
  -- One writer of a box's place at a time (admin.set_box_location takes the same lock): the second one reads the row
  -- the first one wrote, and is refused if the freezer differs.
  PERFORM pg_advisory_xact_lock(hashtext('admin.box:' || admin.slot_key(v_box)));
  SELECT * INTO loc FROM admin.storage_box_location WHERE admin.slot_key(box) = admin.slot_key(v_box) FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO admin.storage_box_location (box, freezer_id, rack_id, updated_by) VALUES (v_box, f.id, NULL, auth.uid());
  ELSIF loc.freezer_id IS NULL THEN
    v_box := loc.box;
    UPDATE admin.storage_box_location SET freezer_id = f.id, rack_id = NULL, updated_at = now(), updated_by = auth.uid() WHERE id = loc.id;
  ELSIF loc.freezer_id <> f.id THEN
    SELECT * INTO other FROM admin.freezer WHERE id = loc.freezer_id;
    RAISE EXCEPTION 'Box % is in freezer %; choose that freezer or another box', loc.box, other.name USING ERRCODE = '22023';
  ELSE
    v_box := loc.box;
  END IF;
  SELECT * INTO cur FROM admin.visit_box_position WHERE visit_id = p_visit.id AND archived_at IS NULL FOR UPDATE;
  IF FOUND AND admin.slot_key(cur.box) = admin.slot_key(v_box) AND admin.slot_key(cur."position") = admin.slot_key(v_position) THEN
    RETURN cur.id;
  END IF;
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

-- 0041's body. 0083: the box found by its key under the box's lock (ASTR3; one row per box in any case or spacing) and
-- its freezer not cleared while received tubes are in it (ASTR14).
CREATE OR REPLACE FUNCTION admin.set_box_location(p_box text, p_freezer_id uuid, p_rack_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE v_box text := nullif(btrim(p_box), ''); f admin.freezer; r admin.freezer_rack; loc admin.storage_box_location;
BEGIN
  PERFORM admin.require_lab_writer('set where a storage box is');
  IF v_box IS NULL OR length(v_box) > 120 THEN RAISE EXCEPTION 'Enter a box' USING ERRCODE = '22023'; END IF;
  IF p_freezer_id IS NULL AND p_rack_id IS NOT NULL THEN
    RAISE EXCEPTION 'Choose the freezer the rack is in' USING ERRCODE = '22023';
  END IF;
  IF p_freezer_id IS NOT NULL THEN
    SELECT * INTO f FROM admin.freezer WHERE id = p_freezer_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Freezer not found' USING ERRCODE = 'P0002'; END IF;
    IF f.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Freezer % is archived; choose another one', f.name USING ERRCODE = '55000'; END IF;
  END IF;
  IF p_rack_id IS NOT NULL THEN
    SELECT * INTO r FROM admin.freezer_rack WHERE id = p_rack_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rack not found' USING ERRCODE = 'P0002'; END IF;
    IF r.freezer_id <> f.id THEN RAISE EXCEPTION 'Rack % is not in freezer %', r.name, f.name USING ERRCODE = '22023'; END IF;
    IF r.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Rack % is archived; choose another one', r.name USING ERRCODE = '55000'; END IF;
  END IF;
  -- The tube's place (admin.place_visit_tube) takes the same lock: a tube placed meanwhile is seen below.
  PERFORM pg_advisory_xact_lock(hashtext('admin.box:' || admin.slot_key(v_box)));
  SELECT * INTO loc FROM admin.storage_box_location WHERE admin.slot_key(box) = admin.slot_key(v_box) FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO admin.storage_box_location (box, freezer_id, rack_id, updated_by) VALUES (v_box, p_freezer_id, p_rack_id, auth.uid());
    RETURN;
  END IF;
  IF p_freezer_id IS NULL AND loc.freezer_id IS NOT NULL
     AND EXISTS (SELECT FROM admin.visit_box_position t WHERE admin.slot_key(t.box) = admin.slot_key(loc.box) AND t.archived_at IS NULL) THEN
    RAISE EXCEPTION 'Box % holds received tubes (Receive a tube): move them to another box before clearing its freezer', loc.box
      USING ERRCODE = '55000';
  END IF;
  UPDATE admin.storage_box_location SET freezer_id = p_freezer_id, rack_id = p_rack_id, updated_at = now(), updated_by = auth.uid()
   WHERE id = loc.id;
END $$;

-- ---------------------------------------------------------------- 3. ASTR4: a reception never moves a placed tube

-- 0082's body; only the place's step changes (0083, ASTR4).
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
  -- 0083 (ASTR4): only for a tube that has no place yet. A tube already placed stays where it is (a lost answer retried
  -- with another key, or a second reception of the same draw): moving it is admin.set_visit_location's alone. The visit
  -- is locked here, as every writer of its place locks it.
  IF v_place AND NOT EXISTS (SELECT FROM admin.visit_box_position WHERE visit_id = v.id AND archived_at IS NULL) THEN
    PERFORM admin.place_visit_tube(v, p_freezer_id, p_box, p_position);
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

-- ---------------------------------------------------------------- 4. ASTR6: no merge away of a placed or shipped tube

-- 0068's body, plus the check of the tube merged away's place and shipment (0083, ASTR6).
CREATE OR REPLACE FUNCTION admin.merge_visits(p_keep uuid, p_drop uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE k admin.visit; d admin.visit; p admin.patient; v_reason text; donor boolean;
        k_day int; moved_for text[]; n_samples int; locked uuid[]; one_client uuid;
        kc admin.visit_comment; dc admin.visit_comment; kcond admin.visit_condition; dcond admin.visit_condition;
        mark admin.visit_atlas_exclusion; held admin.visit_box_position; shipped date;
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
  -- 0083 (ASTR6): the tube merged away has no place and left in no shipment (both stay on its archived id: the slot
  -- would stay taken and the kept tube could be sent again). Both are written under the visit's lock, held here.
  SELECT * INTO held FROM admin.visit_box_position WHERE visit_id = d.id AND archived_at IS NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'The tube merged away is in box % position %: clear its place (or merge the other way) before merging', held.box, held."position"
      USING ERRCODE = '55000';
  END IF;
  SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
   WHERE i.visit_id = d.id AND i.archived_at IS NULL AND s.archived_at IS NULL ORDER BY s.sent_on LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'The tube merged away left in the shipment to the partner centre sent on %: it cannot be merged away (merge the other way)', shipped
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

-- ---------------------------------------------------------------- 5. shipments to the partner centre

-- A tracking number written as a record: an explicit clinical prefix (MRN, NHC, NHI, HCN, EHR, EMR, SSN, Patient,
-- Chart, Record, glued to its digits or not; MR, HC, PT and Pat only as a word of their own). Carriers' numbers (digits,
-- or letters and digits such as 1Z..., EA...US) pass. The browser's copy: trackingNamesARecord in
-- frontends/admin/src/lib/partner-shipments.ts.
CREATE OR REPLACE FUNCTION admin.tracking_names_a_record(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(upper(p_text) ~ '(^|[ -])((MRN|NHC|NHI|HCN|EHR|EMR|SSN|PATIENT|CHART|RECORD)([ -]|[0-9]|$)|(MR|HC|PT|PAT)([ -]|$))', false)
$$;
REVOKE EXECUTE ON FUNCTION admin.tracking_names_a_record(text) FROM PUBLIC, anon, authenticated, service_role;

-- 0082's body, plus an email address refused (0083, ASTR11).
CREATE OR REPLACE FUNCTION admin.partner_shipment_text(p_value text, p_label text, p_max int) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v text := admin.atlas_partner_recipient(p_value);
BEGIN
  IF char_length(v) > p_max THEN RAISE EXCEPTION '% is % characters at most', p_label, p_max USING ERRCODE = '22023'; END IF;
  IF admin.atlas_partner_recipient_has_mrn(v) THEN
    RAISE EXCEPTION '% must not contain a medical record number', p_label USING ERRCODE = '22023';
  END IF;
  -- 0083 (ASTR11): nor an email address (0076's rule), also without repeating it.
  IF admin.looks_like_email_address(v) THEN
    RAISE EXCEPTION '% must not contain an email address', p_label USING ERRCODE = '22023';
  END IF;
  RETURN v;
END $$;

-- 0082's body. 0083: aliquots FOR UPDATE (ASTR1); places archived 'shipped' (ASTR5); the patient and the partner centre
-- asked for checked under the visit's lock (ASTR8); the reception date (ASTR9); no refused patient code in an error
-- (ASTR10); the tracking number's clinical prefixes (ASTR11).
CREATE OR REPLACE FUNCTION admin.create_partner_shipment(
  p_partner text, p_sent_on date, p_carrier text, p_tracking_number text, p_packed_by uuid,
  p_visit_ids uuid[] DEFAULT '{}', p_aliquot_ids uuid[] DEFAULT '{}'
) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_partner text; v_carrier text; v_tracking text := nullif(btrim(p_tracking_number), '');
        visits uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_visit_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        aliquots uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_aliquot_ids, '{}')) AS x WHERE x IS NOT NULL ORDER BY x);
        v admin.visit; a admin.aliquot; p admin.patient; v_id uuid; shipped date; tube text; tube_of text; v_day text;
BEGIN
  PERFORM admin.require_lab_writer('record a shipment to the partner centre');
  v_partner := admin.partner_shipment_text(p_partner, 'The partner centre', 200);
  v_carrier := admin.partner_shipment_text(p_carrier, 'The carrier', 80);
  IF v_partner IS NULL THEN RAISE EXCEPTION 'Enter the partner centre' USING ERRCODE = '22023'; END IF;
  IF v_carrier IS NULL THEN RAISE EXCEPTION 'Enter the carrier' USING ERRCODE = '22023'; END IF;
  IF v_tracking IS NOT NULL AND v_tracking !~ '^[A-Za-z0-9]([A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$' THEN
    RAISE EXCEPTION 'A tracking number is letters, digits, spaces and hyphens, 40 at most' USING ERRCODE = '22023';
  END IF;
  -- 0083 (ASTR11): a tracking number written as a record ("MRN 4521", "Patient 1234"); carriers' numbers pass.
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

  -- The visits after their patients (0051's order), then the aliquots in id order.
  PERFORM admin.lock_atlas_visits(visits);
  -- 0083 (ASTR1): each aliquot FOR UPDATE (as Storage's lock_aliquot), so two shipments of one aliquot take turns and
  -- the second sees the first one's line (FOR SHARE let both check it free at once). The visits are FOR UPDATE already.
  PERFORM FROM admin.aliquot WHERE id = ANY(aliquots) ORDER BY id FOR UPDATE;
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
    -- 0083 (ASTR10): a stored code the patient rule refuses (0050's legacy record-number-shaped codes, a long bare
    -- number) is never written into an error; the tube is then "a tube chosen" with its day.
    v_day := CASE WHEN v.day IS NULL THEN 'day pending' ELSE 'day ' || v.day END;
    IF admin.refuses_patient_code(p.code) THEN
      tube := 'A tube chosen (' || v_day || ')';
      tube_of := 'a tube chosen (' || v_day || ')';
    ELSE
      tube := 'Tube ' || p.code || CASE WHEN v.day IS NULL THEN ' (day pending)' ELSE ' day ' || v.day END;
      tube_of := 'tube ' || p.code || CASE WHEN v.day IS NULL THEN ' (day pending)' ELSE ' day ' || v.day END;
    END IF;
    IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived: it cannot be sent', tube USING ERRCODE = '55000'; END IF;
    -- 0083 (ASTR8): the patient archived while the page was open; the partner centre the tube was asked for (0051's
    -- recipient, compared as written there, in any case).
    IF p.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'The patient of % is archived: it cannot be sent', tube_of USING ERRCODE = '55000';
    END IF;
    IF v.partner_recipient IS NOT NULL AND lower(admin.atlas_partner_recipient(v.partner_recipient)) <> lower(v_partner) THEN
      RAISE EXCEPTION '% was asked for the partner centre "%": record it in a shipment to that centre', tube, v.partner_recipient
        USING ERRCODE = '22023';
    END IF;
    -- 0083 (ASTR9): never sent before it was received (when the reception date is known).
    IF v.received_on IS NOT NULL AND p_sent_on < v.received_on THEN
      RAISE EXCEPTION '% was received on %: the date sent cannot be before it', tube, v.received_on USING ERRCODE = '22023';
    END IF;
    SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
     WHERE i.visit_id = v.id AND i.archived_at IS NULL AND s.archived_at IS NULL AND s.id <> v_id LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '% already left in the shipment sent on %', tube, shipped USING ERRCODE = '23505';
    END IF;
    INSERT INTO admin.partner_shipment_item (shipment_id, client_id, visit_id) VALUES (v_id, v.client_id, v.id);
    -- 0083 (ASTR5): what left holds no position (the same transaction; the slot is free again).
    UPDATE admin.visit_box_position SET archived_at = now(), archived_reason = 'shipped' WHERE visit_id = v.id AND archived_at IS NULL;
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
    -- 0083 (ASTR5): the aliquot leaves its Storage slot (as remove_aliquot, reason 'shipped').
    UPDATE admin.box_position SET archived_at = now(), archived_reason = 'shipped' WHERE aliquot_id = a.id AND archived_at IS NULL;
  END LOOP;
  RETURN v_id;
END $$;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- BEGIN;
--   -- Run again the bodies of admin.refuse_shared_slot, admin.place_visit_tube, admin.receive_tube,
--   -- admin.partner_shipment_text and admin.create_partner_shipment from 0082, admin.merge_visits from 0068 and
--   -- admin.set_box_location from 0041 (CREATE OR REPLACE: grants stay).
--   CREATE UNIQUE INDEX IF NOT EXISTS visit_box_position_live_slot ON admin.visit_box_position (upper(box), upper("position")) WHERE archived_at IS NULL;
--   DROP INDEX admin.storage_box_location_box_key, admin.box_position_live_slot_key, admin.shipment_tube_live_slot_key,
--     admin.visit_box_position_live_slot_key;
--   DROP FUNCTION admin.slot_key(text), admin.tracking_names_a_record(text);
--   -- The places archived 'shipped' stay archived (the tubes and aliquots left); the audit rows stay.
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
