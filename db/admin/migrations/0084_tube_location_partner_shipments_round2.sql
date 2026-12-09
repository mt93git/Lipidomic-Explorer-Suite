-- Fixes of the second review of 0082-0083 (campaign "sample sync risks", batch W5, round 2: ASTR1-ASTR21).
-- 0001-0083 are never edited; everything here is additive and replay-safe (IF NOT EXISTS, OR REPLACE, DROP ... IF
-- EXISTS before a signature change). Functions are recreated from their latest bodies: admin.refuse_shared_slot,
-- admin.place_visit_tube, admin.set_box_location, admin.create_partner_shipment, admin.partner_shipment_text,
-- admin.tracking_names_a_record and admin.merge_visits from 0083; admin.visit_place_given from 0082;
-- admin.check_in_tube from 0032; admin.require_free_slot, admin.place_aliquot, admin.move_aliquot, admin.storage_boxes
-- and admin.storage_aliquots from 0025. CREATE OR REPLACE keeps their owners, grants, SECURITY DEFINER and pinned
-- search_path; the one new signature (set_box_location) gets 0041's grants again below. No role, membership,
-- CURRENT_USER, SESSION_USER or SET ROLE is touched.
--
-- 1. ASTR3, ASTR15: one cell key. admin.cell_key reads a position as the Storage map does (frontends/admin
--    src/lib/visual-map.ts parsePosition: one row letter and a column of one or two digits, with spaces or a hyphen
--    between, "C-04" = "c 4" = "C4"; anything else trimmed, upper case). With admin.slot_key (0083) for the box, it is
--    the key of every live slot index (box_position, shipment_tube, visit_box_position), of the slot's advisory lock
--    and of every comparison (admin.refuse_shared_slot, the Storage reads). Before the indexes, the migration looks at
--    the three live inventories together (an aliquot and a checked-in tube sharing a cell before 0041 survived each
--    table's own check) and stops with a message listing the shared cells: nothing is rewritten.
-- 2. ASTR1: one live line per tube and per aliquot in all the shipments (unique indexes); archiving a shipment archives
--    its lines (trigger), so its tubes and aliquots may leave again. A second shipment of an item is refused even in
--    REPEATABLE READ, where its snapshot cannot see the first one's line.
-- 3. ASTR5: what left in a live shipment is never placed again (admin.place_visit_tube, place_aliquot, move_aliquot,
--    under the item's lock) and is not offered in Storage's "Waiting for a box". ASTR18: places of 0082 still live for
--    a tube or aliquot in a live shipment are archived 'shipped' here (0083 archived them only for new shipments).
-- 4. ASTR2, ASTR14: storage_box_location gets a version, raised by every writer of a box (Storage and the tube's
--    place). admin.set_box_location takes the place the form showed (freezer and rack, none for a box without one) and
--    refuses when the box is elsewhere now; a REPEATABLE READ save after a tube went in fails on the raised version.
-- 5. ASTR8: an aliquot of a sample linked to a tube (0043) is checked as its tube: the tube locked with the patients,
--    the patient not archived, the partner centre the tube was asked for, its reception date.
-- 6. ASTR9: a tube's reception date (visit.received_on, any writer) is never after the date sent of a live shipment
--    holding it or an aliquot of its samples (trigger on the visit's update, under its row lock).
-- 7. ASTR11, ASTR19, ASTR20: admin.names_a_clinical_record, one rule for an explicit clinical prefix followed by a
--    number, the prefix spelled with separators or not ("MRN 0042", "M-R-N 0042", "NHC: 77", "Patient 12"); a suffix
--    such as the country of a postal number ("EA 123456785 PT") is not a prefix. Used by the tracking number, the free
--    texts of a shipment (partner, carrier, who confirmed), the partner recipient asked at reception (with 0051's
--    seven digits and 0076's email address: admin.partner_recipient_refused, the same rule for reception and shipment)
--    and the box and position labels (with an email address: admin.storage_label_refused, checked by a trigger before
--    any write). Errors never repeat a stored recipient or label the rules refuse (admin.shown_label). A recipient
--    is checked only when it changes: an older one stays readable and is corrected by receiving the tube again with
--    the right partner centre.
-- 8. ASTR16: Storage's reads count the three kinds of holder by the common keys: admin.storage_boxes and the new
--    admin.storage_box_occupants (the checked-in tubes and received tubes of a box: a sample code, or "a received
--    tube" without its patient).
-- 9. ASTR17: Receive shipment takes its sample FOR KEY SHARE before the slot's lock (admin.check_in_tube), so a merge
--    holding that sample never waits for a tube page that waits for the slot.
-- The Atlas bridge (admin.atlas_expectations) is not changed.

-- ---------------------------------------------------------------- 1. the keys and the rules (no data read yet)

-- A position as the Storage map reads it: "C-04", " c 4 " and "C4" are the cell C4; anything else trimmed, upper case.
-- A SQL-standard body (bound when created): the indexes below can use it.
CREATE OR REPLACE FUNCTION admin.cell_key(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN CASE WHEN upper(btrim(p_text)) ~ '^[A-Z][[:space:]]*-?[[:space:]]*[0-9]{1,2}$'
              THEN substr(upper(btrim(p_text)), 1, 1)
                   || (regexp_replace(upper(btrim(p_text)), '^[A-Z][[:space:]]*-?[[:space:]]*', ''))::int::text
              ELSE upper(btrim(p_text)) END;

-- An explicit clinical prefix followed by a number: MRN, NHC, NHI, HCN, EHR, EMR, SSN, MR, HC, PT, Pat (each letter may
-- be separated by spaces, hyphens or dots), Patient, Chart or Record, then optionally No, Num, Number or ID, then a
-- digit. The prefix starts the text or follows a separator. The browser's copy: namesAClinicalRecord in
-- frontends/admin/src/lib/partner-shipments.ts (same cases tested on both sides).
CREATE OR REPLACE FUNCTION admin.names_a_clinical_record(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(upper(normalize(p_text, NFKC)) ~ ('(^|[^A-Z0-9])('
    || 'M[^A-Z0-9]*R[^A-Z0-9]*N|N[^A-Z0-9]*H[^A-Z0-9]*[CI]|H[^A-Z0-9]*C[^A-Z0-9]*N|E[^A-Z0-9]*[HM][^A-Z0-9]*R|S[^A-Z0-9]*S[^A-Z0-9]*N'
    || '|PATIENT|CHART|RECORD|PAT|M[^A-Z0-9]*R|H[^A-Z0-9]*C|P[^A-Z0-9]*T'
    || ')[^A-Z0-9]*((NO|NUM|NUMBER|ID)[^A-Z0-9]*)?[0-9]'), false)
$$;

-- A box or position label that names a patient record or an email address (ASTR20).
CREATE OR REPLACE FUNCTION admin.storage_label_refused(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(admin.names_a_clinical_record(p_text) OR admin.looks_like_email_address(p_text), false)
$$;

-- A stored label as an error may repeat it: hidden when the rules refuse it (a label written before 0084).
CREATE OR REPLACE FUNCTION admin.shown_label(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN admin.storage_label_refused(p_text) THEN '(label hidden)' ELSE p_text END
$$;

-- The partner recipient (0051), at reception and in a shipment: seven digits (0051), an email address (0076) or an
-- explicit clinical prefix (ASTR11). Takes the text as stored (admin.atlas_partner_recipient applied).
CREATE OR REPLACE FUNCTION admin.partner_recipient_refused(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(admin.atlas_partner_recipient_has_mrn(p_text) OR admin.looks_like_email_address(p_text)
                  OR admin.names_a_clinical_record(p_text), false)
$$;

-- ---------------------------------------------------------------- 2. data left by 0082 (ASTR15, ASTR1, ASTR18)

-- Before anything is written: a tube or aliquot in two live shipments, or a cell held twice across the three
-- inventories, stops the migration with the list (nothing changed, no row rewritten). A place of what left in a live
-- shipment does not hold its cell (it is archived just below). Box and position labels are the lab's storage labels;
-- a label the rules refuse is hidden.
DO $$
DECLARE dup text;
BEGIN
  SELECT string_agg(k, '; ' ORDER BY k) INTO dup FROM (
    SELECT coalesce('aliquot ' || a.aliquot_code, 'a tube') || ' (' || string_agg(s.sent_on::text, ' and ' ORDER BY s.sent_on) || ')' AS k
      FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
      LEFT JOIN admin.aliquot a ON a.id = i.aliquot_id
     WHERE i.archived_at IS NULL AND s.archived_at IS NULL
     GROUP BY i.visit_id, i.aliquot_id, a.aliquot_code HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0084 stopped, nothing changed: these left in two live shipments to the partner centre: %. Archive the line recorded by mistake (or its shipment), then apply 0084 again.', dup
      USING ERRCODE = '23505';
  END IF;
  SELECT string_agg(k, '; ' ORDER BY k) INTO dup FROM (
    SELECT 'box ' || admin.shown_label(min(h.box)) || ' position ' || admin.cell_key(min(h.pos)) || ': '
           || string_agg(h.holder, ', ' ORDER BY h.holder) AS k
      FROM (SELECT p.box, p.position AS pos, 'aliquot ' || a.aliquot_code || ' (Storage)' AS holder
              FROM admin.box_position p JOIN admin.aliquot a ON a.id = p.aliquot_id
             WHERE p.archived_at IS NULL AND NOT EXISTS (SELECT FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
                                                          WHERE i.aliquot_id = p.aliquot_id AND i.archived_at IS NULL AND s.archived_at IS NULL)
            UNION ALL
            SELECT t.box, t."position", 'tube ' || x.sample_code || ' (Receive shipment)'
              FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id WHERE t.archived_at IS NULL AND t.box IS NOT NULL
            UNION ALL
            SELECT v.box, v."position", 'a received tube (Receive a tube)'
              FROM admin.visit_box_position v
             WHERE v.archived_at IS NULL AND NOT EXISTS (SELECT FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
                                                          WHERE i.visit_id = v.visit_id AND i.archived_at IS NULL AND s.archived_at IS NULL)) h
     GROUP BY admin.slot_key(h.box), admin.cell_key(h.pos) HAVING count(*) > 1) d;
  IF dup IS NOT NULL THEN
    RAISE EXCEPTION '0084 stopped, nothing changed: these cells have two live holders (written as one cell, such as C-04 and C4, or shared before 0041 between Storage and Receive shipment): %. Move one holder of each cell (Storage, the tube''s page; a tube of a confirmed receipt: tell the maintainer), then apply 0084 again.', dup
      USING ERRCODE = '23505';
  END IF;
END $$;

-- A shipment archived by hand before 0084 releases its lines (as the trigger below does from now on).
UPDATE admin.partner_shipment_item i SET archived_at = s.archived_at, archived_reason = 'shipment archived'
  FROM admin.partner_shipment s
 WHERE s.id = i.shipment_id AND s.archived_at IS NOT NULL AND i.archived_at IS NULL;
-- What left in a live shipment holds no place (0083 did it only for shipments recorded after it).
UPDATE admin.visit_box_position p SET archived_at = now(), archived_reason = 'shipped'
 WHERE p.archived_at IS NULL
   AND EXISTS (SELECT FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
                WHERE i.visit_id = p.visit_id AND i.archived_at IS NULL AND s.archived_at IS NULL);
UPDATE admin.box_position p SET archived_at = now(), archived_reason = 'shipped'
 WHERE p.archived_at IS NULL
   AND EXISTS (SELECT FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
                WHERE i.aliquot_id = p.aliquot_id AND i.archived_at IS NULL AND s.archived_at IS NULL);

-- ---------------------------------------------------------------- 3. indexes (ASTR1, ASTR3)

CREATE UNIQUE INDEX IF NOT EXISTS partner_shipment_item_one_live_visit ON admin.partner_shipment_item (visit_id)
  WHERE archived_at IS NULL AND visit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS partner_shipment_item_one_live_aliquot ON admin.partner_shipment_item (aliquot_id)
  WHERE archived_at IS NULL AND aliquot_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS box_position_live_cell_key ON admin.box_position (admin.slot_key(box), admin.cell_key(position))
  WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS shipment_tube_live_cell_key ON admin.shipment_tube (admin.slot_key(box), admin.cell_key("position"))
  WHERE archived_at IS NULL AND box IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS visit_box_position_live_cell_key ON admin.visit_box_position (admin.slot_key(box), admin.cell_key("position"))
  WHERE archived_at IS NULL;
-- 0083's indexes on the plain key are covered by the cell key (two equal plain keys have equal cell keys).
DROP INDEX IF EXISTS admin.box_position_live_slot_key;
DROP INDEX IF EXISTS admin.shipment_tube_live_slot_key;
DROP INDEX IF EXISTS admin.visit_box_position_live_slot_key;

-- ASTR2, ASTR14: a box's version, raised by each writer of the box.
ALTER TABLE admin.storage_box_location ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1;

-- ---------------------------------------------------------------- 4. triggers

-- ASTR20: a box or position label that names a patient record or an email address is refused before it is written
-- (and audited). Runs before one_slot (trigger names in order), so no refused label reaches its message. A label
-- written before 0084 is checked only when it changes.
CREATE OR REPLACE FUNCTION admin.refuse_clinical_storage_label() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n jsonb := to_jsonb(NEW); o jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) END;
BEGIN
  IF (o IS NULL OR n ->> 'box' IS DISTINCT FROM o ->> 'box') AND admin.storage_label_refused(n ->> 'box') THEN
    RAISE EXCEPTION 'A box label must not name a patient record or an email address: choose another label' USING ERRCODE = '22023';
  END IF;
  IF n ? 'position' AND (o IS NULL OR n ->> 'position' IS DISTINCT FROM o ->> 'position')
     AND admin.storage_label_refused(n ->> 'position') THEN
    RAISE EXCEPTION 'A position must not name a patient record or an email address: choose another position' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER a_storage_label BEFORE INSERT OR UPDATE OF box, "position" ON admin.box_position
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_clinical_storage_label();
CREATE OR REPLACE TRIGGER a_storage_label BEFORE INSERT OR UPDATE OF box, "position" ON admin.shipment_tube
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_clinical_storage_label();
CREATE OR REPLACE TRIGGER a_storage_label BEFORE INSERT OR UPDATE OF box, "position" ON admin.visit_box_position
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_clinical_storage_label();
CREATE OR REPLACE TRIGGER a_storage_label BEFORE INSERT OR UPDATE OF box ON admin.storage_box_location
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_clinical_storage_label();

-- 0083's body with the cell key (ASTR3) in the lock and the comparisons, and the labels shown through shown_label
-- (ASTR20: a row written before 0084 may carry a label the rules refuse).
CREATE OR REPLACE FUNCTION admin.refuse_shared_slot() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  v_box text;
  v_position text;
  holder text;
BEGIN
  IF NEW.archived_at IS NOT NULL OR NEW.box IS NULL OR NEW."position" IS NULL THEN RETURN NEW; END IF;
  v_box := admin.slot_key(NEW.box);
  v_position := admin.cell_key(NEW."position");
  -- The three tables take the same lock for a cell, so the second writer sees the first one's row.
  PERFORM pg_advisory_xact_lock(hashtext('admin.slot:' || v_box || '|' || v_position));
  SELECT x.sample_code INTO holder FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id
   WHERE admin.slot_key(t.box) = v_box AND admin.cell_key(t."position") = v_position AND t.archived_at IS NULL
     AND (TG_TABLE_NAME <> 'shipment_tube' OR t.id <> NEW.id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Box % position % holds tube % (checked in at Receive shipment); choose another position',
      admin.shown_label(NEW.box), admin.shown_label(NEW."position"), holder USING ERRCODE = 'PT409';
  END IF;
  SELECT a.aliquot_code INTO holder FROM admin.box_position p JOIN admin.aliquot a ON a.id = p.aliquot_id
   WHERE admin.slot_key(p.box) = v_box AND admin.cell_key(p.position) = v_position AND p.archived_at IS NULL
     AND (TG_TABLE_NAME <> 'box_position' OR p.id <> NEW.id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'box % position % already holds aliquot % in Storage; choose another position',
      admin.shown_label(NEW.box), admin.shown_label(NEW."position"), holder USING ERRCODE = 'PT409';
  END IF;
  -- 0082: a received mother tube (never named: its patient's code is the lab's).
  IF EXISTS (SELECT FROM admin.visit_box_position t
              WHERE admin.slot_key(t.box) = v_box AND admin.cell_key(t."position") = v_position AND t.archived_at IS NULL
                AND (TG_TABLE_NAME <> 'visit_box_position' OR t.id <> NEW.id)) THEN
    RAISE EXCEPTION 'Box % position % holds a received tube (Receive a tube); choose another position',
      admin.shown_label(NEW.box), admin.shown_label(NEW."position") USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;

-- ASTR1: archiving a shipment archives its live lines, so the unique indexes let its tubes and aliquots leave again.
CREATE OR REPLACE FUNCTION admin.release_partner_shipment_items() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  UPDATE admin.partner_shipment_item SET archived_at = NEW.archived_at, archived_reason = 'shipment archived'
   WHERE shipment_id = NEW.id AND archived_at IS NULL;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER release_items AFTER UPDATE OF archived_at ON admin.partner_shipment
  FOR EACH ROW WHEN (OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL)
  EXECUTE FUNCTION admin.release_partner_shipment_items();

-- ASTR19: the partner recipient, checked when it is written or changed (a recipient stored before 0084 stays readable
-- and is corrected by writing another one), by the same rule as a shipment's partner centre. Never repeated.
CREATE OR REPLACE FUNCTION admin.refuse_partner_recipient() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF NEW.partner_recipient IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.partner_recipient IS DISTINCT FROM OLD.partner_recipient)
     AND admin.partner_recipient_refused(admin.atlas_partner_recipient(NEW.partner_recipient)) THEN
    RAISE EXCEPTION 'The partner recipient must not contain a medical record number, a patient record or an email address'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER partner_recipient_rule BEFORE INSERT OR UPDATE OF partner_recipient ON admin.visit
  FOR EACH ROW EXECUTE FUNCTION admin.refuse_partner_recipient();

-- ASTR9: a tube's reception date is never after the date sent of a live shipment holding it or an aliquot of one of
-- its samples. Every writer of visit.received_on holds the visit's row (the update); a shipment locks the tubes it
-- holds and the tubes of its aliquots first.
CREATE OR REPLACE FUNCTION admin.refuse_reception_after_shipment() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE first_sent date;
BEGIN
  SELECT min(s.sent_on) INTO first_sent
    FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
   WHERE i.archived_at IS NULL AND s.archived_at IS NULL
     AND (i.visit_id = NEW.id
          OR i.aliquot_id IN (SELECT a.id FROM admin.aliquot a JOIN admin.sample x ON x.id = a.sample_id WHERE x.visit_id = NEW.id));
  IF first_sent IS NOT NULL AND NEW.received_on > first_sent THEN
    RAISE EXCEPTION 'This tube (or an aliquot of it) left in the shipment to the partner centre sent on %: its reception date cannot be after that', first_sent
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER reception_before_shipment BEFORE UPDATE OF received_on ON admin.visit
  FOR EACH ROW WHEN (NEW.received_on IS DISTINCT FROM OLD.received_on AND NEW.received_on IS NOT NULL)
  EXECUTE FUNCTION admin.refuse_reception_after_shipment();

-- ---------------------------------------------------------------- 5. the tube's place and the box's freezer

-- 0082's body, plus the labels' rule (ASTR20), before anything is written.
CREATE OR REPLACE FUNCTION admin.visit_place_given(p_freezer_id uuid, p_box text, p_position text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE n int := (p_freezer_id IS NOT NULL)::int + (nullif(btrim(p_box), '') IS NOT NULL)::int + (nullif(btrim(p_position), '') IS NOT NULL)::int;
BEGIN
  IF n = 0 THEN RETURN false; END IF;
  IF n < 3 THEN RAISE EXCEPTION 'Choose the freezer, the box and the position, or none of them' USING ERRCODE = '22023'; END IF;
  IF length(btrim(p_box)) > 120 THEN RAISE EXCEPTION 'The box is 120 characters at most' USING ERRCODE = '22023'; END IF;
  IF length(btrim(p_position)) > 40 THEN RAISE EXCEPTION 'The position is 40 characters at most' USING ERRCODE = '22023'; END IF;
  -- 0084 (ASTR20): never repeated.
  IF admin.storage_label_refused(p_box) THEN
    RAISE EXCEPTION 'A box label must not name a patient record or an email address: choose another label' USING ERRCODE = '22023';
  END IF;
  IF admin.storage_label_refused(p_position) THEN
    RAISE EXCEPTION 'A position must not name a patient record or an email address: choose another position' USING ERRCODE = '22023';
  END IF;
  RETURN true;
END $$;

-- 0083's body. 0084: a tube in a live shipment is refused (ASTR5, under the visit's lock its callers hold); the box's
-- version is raised by every placement (ASTR14: Storage, even in REPEATABLE READ, sees that the box changed); the cell
-- key (ASTR3); a stored label the rules refuse is not repeated (ASTR20).
CREATE OR REPLACE FUNCTION admin.place_visit_tube(p_visit admin.visit, p_freezer_id uuid, p_box text, p_position text) RETURNS uuid
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE f admin.freezer; loc admin.storage_box_location; other admin.freezer; cur admin.visit_box_position;
        v_box text := btrim(p_box); v_position text := btrim(p_position); v_id uuid; shipped date;
BEGIN
  SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
   WHERE i.visit_id = p_visit.id AND i.archived_at IS NULL AND s.archived_at IS NULL ORDER BY s.sent_on LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'This tube left in the shipment to the partner centre sent on %: it has no place in the lab', shipped
      USING ERRCODE = '55000';
  END IF;
  SELECT * INTO f FROM admin.freezer WHERE id = p_freezer_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Freezer not found' USING ERRCODE = 'P0002'; END IF;
  IF f.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Freezer % is archived; choose another one', f.name USING ERRCODE = '55000'; END IF;
  -- One writer of a box's place at a time (admin.set_box_location takes the same lock).
  PERFORM pg_advisory_xact_lock(hashtext('admin.box:' || admin.slot_key(v_box)));
  SELECT * INTO loc FROM admin.storage_box_location WHERE admin.slot_key(box) = admin.slot_key(v_box) FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO admin.storage_box_location (box, freezer_id, rack_id, updated_by) VALUES (v_box, f.id, NULL, auth.uid());
  ELSIF loc.freezer_id IS NULL THEN
    v_box := loc.box;
    UPDATE admin.storage_box_location SET freezer_id = f.id, rack_id = NULL, updated_at = now(), updated_by = auth.uid(), version = version + 1
     WHERE id = loc.id;
  ELSIF loc.freezer_id <> f.id THEN
    SELECT * INTO other FROM admin.freezer WHERE id = loc.freezer_id;
    RAISE EXCEPTION 'Box % is in freezer %; choose that freezer or another box', admin.shown_label(loc.box), other.name USING ERRCODE = '22023';
  ELSE
    v_box := loc.box;
    UPDATE admin.storage_box_location SET version = version + 1 WHERE id = loc.id;
  END IF;
  SELECT * INTO cur FROM admin.visit_box_position WHERE visit_id = p_visit.id AND archived_at IS NULL FOR UPDATE;
  IF FOUND AND admin.slot_key(cur.box) = admin.slot_key(v_box) AND admin.cell_key(cur."position") = admin.cell_key(v_position) THEN
    RETURN cur.id;
  END IF;
  IF FOUND THEN
    UPDATE admin.visit_box_position SET archived_at = now(), archived_reason = 'moved' WHERE id = cur.id;
  END IF;
  BEGIN
    INSERT INTO admin.visit_box_position (client_id, visit_id, box, "position", placed_by)
      VALUES (p_visit.client_id, p_visit.id, v_box, v_position, auth.uid()) RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN -- another tube took the cell at the same moment
    RAISE EXCEPTION 'Box % position % was just taken by another tube', admin.shown_label(v_box), v_position USING ERRCODE = 'PT409';
  END;
  RETURN v_id;
END $$;

-- 0083's body with the place the form showed (ASTR2): p_previous_freezer_id and p_previous_rack_id, both null for a
-- box without a freezer (or not in the catalog yet). A box placed elsewhere since (a reception put it in a freezer,
-- another operator moved it) is refused and nothing changes; the operator reloads Storage. Every save raises the
-- box's version (ASTR14).
DROP FUNCTION IF EXISTS admin.set_box_location(text, uuid, uuid);
CREATE OR REPLACE FUNCTION admin.set_box_location(p_box text, p_freezer_id uuid, p_rack_id uuid,
                                                  p_previous_freezer_id uuid, p_previous_rack_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE v_box text := nullif(btrim(p_box), ''); f admin.freezer; r admin.freezer_rack; loc admin.storage_box_location;
        now_in admin.freezer; v_found boolean;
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
  v_found := FOUND;
  -- 0084 (ASTR2): the box is where the form showed it.
  IF (CASE WHEN v_found THEN loc.freezer_id END, CASE WHEN v_found THEN loc.rack_id END)
     IS DISTINCT FROM (p_previous_freezer_id, p_previous_rack_id) THEN
    SELECT * INTO now_in FROM admin.freezer WHERE id = loc.freezer_id;
    RAISE EXCEPTION 'Box % was placed elsewhere since this page was read (it is now %): reload Storage and choose again. Nothing was changed.',
      admin.shown_label(coalesce(loc.box, v_box)), CASE WHEN now_in.id IS NULL THEN 'in no freezer' ELSE 'in freezer ' || now_in.name END
      USING ERRCODE = '55000';
  END IF;
  IF NOT v_found THEN
    INSERT INTO admin.storage_box_location (box, freezer_id, rack_id, updated_by) VALUES (v_box, p_freezer_id, p_rack_id, auth.uid());
    RETURN;
  END IF;
  IF p_freezer_id IS NULL AND loc.freezer_id IS NOT NULL
     AND EXISTS (SELECT FROM admin.visit_box_position t WHERE admin.slot_key(t.box) = admin.slot_key(loc.box) AND t.archived_at IS NULL) THEN
    RAISE EXCEPTION 'Box % holds received tubes (Receive a tube): move them to another box before clearing its freezer', admin.shown_label(loc.box)
      USING ERRCODE = '55000';
  END IF;
  UPDATE admin.storage_box_location SET freezer_id = p_freezer_id, rack_id = p_rack_id, updated_at = now(), updated_by = auth.uid(),
         version = version + 1
   WHERE id = loc.id;
END $$;

-- ---------------------------------------------------------------- 6. Storage: what left is not placed again (ASTR5)

-- 0025's body. 0084: an aliquot in a live shipment is refused (ASTR5: under its lock, which a shipment takes FOR
-- UPDATE before recording it); its current place is not repeated when the rules refuse its label (ASTR20).
CREATE OR REPLACE FUNCTION admin.place_aliquot(p_aliquot_id uuid, p_box text, p_position text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  a admin.aliquot;
  slot record;
  cur admin.box_position;
  v_id uuid;
  shipped date;
BEGIN
  PERFORM admin.require_lab_writer('place aliquots');
  slot := admin.storage_slot(p_box, p_position);
  a := admin.lock_aliquot(p_aliquot_id);
  IF a.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'Aliquot % is archived (%); it cannot be placed', a.aliquot_code, a.archived_reason USING ERRCODE = '55000';
  END IF;
  SELECT s.sent_on INTO shipped FROM admin.partner_shipment_item i JOIN admin.partner_shipment s ON s.id = i.shipment_id
   WHERE i.aliquot_id = a.id AND i.archived_at IS NULL AND s.archived_at IS NULL ORDER BY s.sent_on LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Aliquot % left in the shipment to the partner centre sent on %: it has no place in the lab', a.aliquot_code, shipped
      USING ERRCODE = '55000';
  END IF;
  SELECT * INTO cur FROM admin.box_position WHERE aliquot_id = a.id AND archived_at IS NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'Aliquot % is already in box % position %; move it instead', a.aliquot_code, admin.shown_label(cur.box), admin.shown_label(cur.position)
      USING ERRCODE = '55000';
  END IF;
  PERFORM admin.require_free_slot(slot.box, slot.position);
  BEGIN
    INSERT INTO admin.box_position (client_id, aliquot_id, box, position) VALUES (a.client_id, a.id, slot.box, slot.position)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN -- another aliquot took the slot at the same moment
    RAISE EXCEPTION 'Box % position % was just taken by another aliquot', slot.box, slot.position USING ERRCODE = 'PT409';
  END;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------- 7. shipments to the partner centre

-- 0083's body: the clinical prefixes are admin.names_a_clinical_record's (ASTR11).
CREATE OR REPLACE FUNCTION admin.tracking_names_a_record(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT admin.names_a_clinical_record(p_text)
$$;

-- 0083's body, plus an explicit clinical prefix refused (ASTR11: "MRN 0042" in who confirmed).
CREATE OR REPLACE FUNCTION admin.partner_shipment_text(p_value text, p_label text, p_max int) RETURNS text
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v text := admin.atlas_partner_recipient(p_value);
BEGIN
  IF char_length(v) > p_max THEN RAISE EXCEPTION '% is % characters at most', p_label, p_max USING ERRCODE = '22023'; END IF;
  IF admin.atlas_partner_recipient_has_mrn(v) THEN
    RAISE EXCEPTION '% must not contain a medical record number', p_label USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_email_address(v) THEN
    RAISE EXCEPTION '% must not contain an email address', p_label USING ERRCODE = '22023';
  END IF;
  IF admin.names_a_clinical_record(v) THEN
    RAISE EXCEPTION '% must not name a medical record or a patient', p_label USING ERRCODE = '22023';
  END IF;
  RETURN v;
END $$;

-- 0083's body. 0084: one live line per tube and aliquot (ASTR1: the unique indexes settle two shipments at once, also
-- in REPEATABLE READ); the tube of an aliquot's sample is locked with the tubes and checked as one (ASTR8); a stored
-- recipient the rules refuse is not repeated (ASTR19).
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

-- ---------------------------------------------------------------- 8. Storage's reads (ASTR5, ASTR16)

-- 0025's body. 0084: every box holding something in any of the three inventories, by its common key (the catalog's
-- spelling when it has one), with the cells taken by any holder.
CREATE OR REPLACE FUNCTION admin.storage_boxes() RETURNS TABLE (box text, occupied int)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'only lab staff (owner, admin, operator) may read storage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT coalesce(min(l.box), min(h.label)), count(DISTINCT admin.cell_key(h.cell))::int
    FROM (SELECT p.box AS label, p.position AS cell FROM admin.box_position p WHERE p.archived_at IS NULL
          UNION ALL
          SELECT t.box, t."position" FROM admin.shipment_tube t WHERE t.archived_at IS NULL AND t.box IS NOT NULL
          UNION ALL
          SELECT v.box, v."position" FROM admin.visit_box_position v WHERE v.archived_at IS NULL) h
    LEFT JOIN admin.storage_box_location l ON admin.slot_key(l.box) = admin.slot_key(h.label)
   GROUP BY admin.slot_key(h.label)
   ORDER BY 1;
END $$;

-- 0025's body. 0084: a box is found by its key (ASTR16); an aliquot in a live shipment is not "waiting for a box"
-- (ASTR5).
CREATE OR REPLACE FUNCTION admin.storage_aliquots(p_box text, p_search text)
  RETURNS TABLE (aliquot_id uuid, aliquot_code text, sample_code text, client_id uuid, client_name text, order_code text,
                 archived_reason text, box text, "position" text, placed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  v_box text := nullif(btrim(p_box), '');
  v_search text := upper(nullif(btrim(p_search), ''));
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'only lab staff (owner, admin, operator) may read storage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT a.id, a.aliquot_code, s.sample_code, a.client_id, c.name, o.code, a.archived_reason, p.box, p.position, p.created_at
    FROM admin.aliquot a
    JOIN admin.sample s ON s.id = a.sample_id
    JOIN admin."order" o ON o.id = s.order_id
    JOIN admin.client c ON c.id = a.client_id
    LEFT JOIN admin.box_position p ON p.aliquot_id = a.id AND p.archived_at IS NULL
   WHERE CASE
           WHEN v_box IS NOT NULL THEN admin.slot_key(p.box) = admin.slot_key(v_box)
           WHEN v_search IS NOT NULL THEN strpos(a.aliquot_code, v_search) > 0 AND (a.archived_at IS NULL OR p.id IS NOT NULL)
           ELSE p.id IS NULL AND a.archived_at IS NULL AND s.archived_at IS NULL AND o.archived_at IS NULL AND o.stage <> 'request'
                AND NOT EXISTS (SELECT FROM admin.partner_shipment_item i JOIN admin.partner_shipment ps ON ps.id = i.shipment_id
                                 WHERE i.aliquot_id = a.id AND i.archived_at IS NULL AND ps.archived_at IS NULL)
         END
   ORDER BY p.box, p.position, a.aliquot_code
   LIMIT 500;
END $$;

-- The other holders of a box (ASTR16), for Storage's map and its print: the tubes checked in at Receive shipment (by
-- sample code) and the received tubes (Receive a tube; never by patient). Lab staff only.
CREATE OR REPLACE FUNCTION admin.storage_box_occupants(p_box text)
  RETURNS TABLE (kind text, label text, client_name text, "position" text, placed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NOT admin.is_lab_staff(auth.uid()) THEN
    RAISE EXCEPTION 'only lab staff (owner, admin, operator) may read storage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT o.kind, o.label, o.client_name, o.cell, o.at FROM (
    SELECT 'checked_in_tube'::text AS kind, x.sample_code AS label, c.name AS client_name, t."position" AS cell, t.created_at AS at
      FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id JOIN admin.client c ON c.id = t.client_id
     WHERE t.archived_at IS NULL AND t.box IS NOT NULL AND admin.slot_key(t.box) = admin.slot_key(p_box)
    UNION ALL
    SELECT 'received_tube'::text, NULL::text, c.name, v."position", v.created_at
      FROM admin.visit_box_position v JOIN admin.client c ON c.id = v.client_id
     WHERE v.archived_at IS NULL AND admin.slot_key(v.box) = admin.slot_key(p_box)) o
   ORDER BY admin.cell_key(o.cell), o.label;
END $$;

-- ---------------------------------------------------------------- 9. merge and Receive shipment (ASTR17, ASTR20)

-- 0083's body; 0084 (ASTR20): the place of the tube merged away is shown through admin.shown_label.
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
    RAISE EXCEPTION 'The tube merged away is in box % position %: clear its place (or merge the other way) before merging',
      admin.shown_label(held.box), admin.shown_label(held."position")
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

-- 0032's body. 0084: the sample FOR KEY SHARE before the slot (ASTR17); the cell key in its own check (ASTR3).
CREATE OR REPLACE FUNCTION admin.check_in_tube(p_shipment_id uuid, p_label text, p_condition text, p_box text, p_position text, p_note text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  s admin.shipment;
  o admin."order";
  smp admin.sample;
  other_order text;
  v_label text := btrim(coalesce(p_label, ''));
  v_condition text := lower(btrim(coalesce(p_condition, '')));
  v_box text := nullif(btrim(p_box), '');
  v_position text := upper(nullif(btrim(p_position), ''));
  v_note text := nullif(btrim(p_note), '');
  holder text;
  n int;
  v_id uuid;
BEGIN
  PERFORM admin.require_lab_writer('check tubes in');
  s := admin.lock_shipment(p_shipment_id);
  SELECT * INTO o FROM admin."order" WHERE id = s.order_id;
  IF s.received_at IS NULL THEN
    RAISE EXCEPTION 'this shipment of % has not arrived; record its arrival first', o.code USING ERRCODE = '55000';
  END IF;
  IF s.receipt_confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'the receipt of this shipment of % is already confirmed; its tubes cannot change', o.code USING ERRCODE = '55000';
  END IF;
  IF v_label = '' THEN RAISE EXCEPTION 'Scan or type a tube label' USING ERRCODE = '22023'; END IF;
  IF v_condition NOT IN ('intact', 'hemolyzed', 'thawed', 'other') THEN
    RAISE EXCEPTION 'condition "%" is not one of intact, hemolyzed, thawed, other', v_condition USING ERRCODE = '22023';
  END IF;
  IF v_condition = 'other' AND v_note IS NULL THEN
    RAISE EXCEPTION 'describe the condition of tube % (other)', v_label USING ERRCODE = '22023';
  END IF;
  IF (v_box IS NULL) <> (v_position IS NULL) THEN
    RAISE EXCEPTION 'enter both a box and a position, or neither' USING ERRCODE = '22023';
  END IF;

  -- The label: a sample code of this manifest, or else one client sample id of it (case-insensitive).
  SELECT * INTO smp FROM admin.shipment_manifest(s.id) m WHERE m.sample_code = upper(v_label);
  IF NOT FOUND THEN
    SELECT count(*) INTO n FROM admin.shipment_manifest(s.id) m WHERE lower(m.client_sample_id) = lower(v_label);
    IF n > 1 THEN
      RAISE EXCEPTION 'client ID % is on % tubes of %; scan the ORD label instead', v_label, n, o.code USING ERRCODE = '22023';
    END IF;
    SELECT * INTO smp FROM admin.shipment_manifest(s.id) m WHERE lower(m.client_sample_id) = lower(v_label);
  END IF;
  IF smp.id IS NULL THEN
    SELECT od.code INTO other_order FROM admin.sample x JOIN admin."order" od ON od.id = x.order_id
     WHERE x.sample_code = upper(v_label) AND x.archived_at IS NULL;
    IF other_order IS NOT NULL AND other_order <> o.code THEN
      RAISE EXCEPTION 'tube % belongs to order %, not to %', upper(v_label), other_order, o.code USING ERRCODE = 'P0002';
    ELSIF other_order IS NOT NULL THEN
      RAISE EXCEPTION 'tube % of % is not on the manifest of this shipment (it was checked in on another one)', upper(v_label), o.code USING ERRCODE = 'P0002';
    END IF;
    RAISE EXCEPTION 'unknown tube label %: it is not on the manifest of %', v_label, o.code USING ERRCODE = 'P0002';
  END IF;

  -- 0084 (ASTR17): the sample before the slot's lock (the insert below takes it FOR KEY SHARE for its foreign key, after
  -- the slot): a merge holding this sample, waiting for a tube a tube page holds while it waits for this slot, would
  -- close a cycle.
  PERFORM FROM admin.sample WHERE id = smp.id FOR KEY SHARE;
  IF v_box IS NOT NULL THEN
    SELECT x.sample_code INTO holder FROM admin.shipment_tube t JOIN admin.sample x ON x.id = t.sample_id
     WHERE admin.slot_key(t.box) = admin.slot_key(v_box) AND admin.cell_key(t."position") = admin.cell_key(v_position)
       AND t.archived_at IS NULL AND t.sample_id <> smp.id;
    IF FOUND THEN
      RAISE EXCEPTION 'box % position % already holds tube %', v_box, v_position, holder USING ERRCODE = 'PT409';
    END IF;
  END IF;

  UPDATE admin.shipment_tube SET archived_at = now(), archived_reason = 'checked in again'
   WHERE sample_id = smp.id AND shipment_id = s.id AND archived_at IS NULL;
  BEGIN
    INSERT INTO admin.shipment_tube (client_id, shipment_id, sample_id, condition, condition_note, box, "position", checked_in_by)
    VALUES (s.client_id, s.id, smp.id, v_condition, v_note, v_box, v_position, auth.uid())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN -- another tube took the slot (or this tube was checked in) at the same moment
    RAISE EXCEPTION 'box % position % or tube % was just taken by another check-in', v_box, v_position, smp.sample_code USING ERRCODE = 'PT409';
  END;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.cell_key(text), admin.names_a_clinical_record(text), admin.storage_label_refused(text),
  admin.shown_label(text), admin.partner_recipient_refused(text), admin.refuse_clinical_storage_label(),
  admin.release_partner_shipment_items(), admin.refuse_partner_recipient(), admin.refuse_reception_after_shipment(),
  admin.set_box_location(text, uuid, uuid, uuid, uuid), admin.storage_box_occupants(text)
  FROM PUBLIC, anon, authenticated, service_role;
-- As 0041's set_box_location (lab writers; the function checks the role) and 0025's Storage reads (lab staff).
GRANT EXECUTE ON FUNCTION admin.set_box_location(text, uuid, uuid, uuid, uuid), admin.storage_box_occupants(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- rollback (by hand, in one transaction)
-- BEGIN;
--   DROP TRIGGER a_storage_label ON admin.box_position; DROP TRIGGER a_storage_label ON admin.shipment_tube;
--   DROP TRIGGER a_storage_label ON admin.visit_box_position; DROP TRIGGER a_storage_label ON admin.storage_box_location;
--   DROP TRIGGER release_items ON admin.partner_shipment; DROP TRIGGER partner_recipient_rule ON admin.visit;
--   DROP TRIGGER reception_before_shipment ON admin.visit;
--   DROP FUNCTION admin.set_box_location(text, uuid, uuid, uuid, uuid), admin.storage_box_occupants(text);
--   -- admin.set_box_location(text, uuid, uuid): 0083's body (CREATE FUNCTION) with 0041's grants (REVOKE from PUBLIC,
--   -- anon, authenticated, service_role; GRANT EXECUTE TO authenticated).
--   -- Run again the bodies of admin.refuse_shared_slot, admin.place_visit_tube, admin.partner_shipment_text,
--   -- admin.tracking_names_a_record, admin.create_partner_shipment and admin.merge_visits from 0083,
--   -- admin.visit_place_given from 0082, admin.check_in_tube from 0032 and admin.place_aliquot, admin.storage_boxes and
--   -- admin.storage_aliquots from 0025 (CREATE OR REPLACE: grants stay).
--   CREATE UNIQUE INDEX box_position_live_slot_key ON admin.box_position (admin.slot_key(box), admin.slot_key(position)) WHERE archived_at IS NULL;
--   CREATE UNIQUE INDEX shipment_tube_live_slot_key ON admin.shipment_tube (admin.slot_key(box), admin.slot_key("position")) WHERE archived_at IS NULL AND box IS NOT NULL;
--   CREATE UNIQUE INDEX visit_box_position_live_slot_key ON admin.visit_box_position (admin.slot_key(box), admin.slot_key("position")) WHERE archived_at IS NULL;
--   DROP INDEX admin.box_position_live_cell_key, admin.shipment_tube_live_cell_key, admin.visit_box_position_live_cell_key,
--     admin.partner_shipment_item_one_live_visit, admin.partner_shipment_item_one_live_aliquot;
--   ALTER TABLE admin.storage_box_location DROP COLUMN version;
--   DROP FUNCTION admin.refuse_clinical_storage_label(), admin.release_partner_shipment_items(), admin.refuse_partner_recipient(),
--     admin.refuse_reception_after_shipment(), admin.partner_recipient_refused(text), admin.shown_label(text),
--     admin.storage_label_refused(text), admin.names_a_clinical_record(text), admin.cell_key(text);
--   -- The places archived 'shipped' and the lines released 'shipment archived' stay archived; the audit rows stay.
--   NOTIFY pgrst, 'reload schema';
-- COMMIT;
