-- A patient registered under the wrong client moves to another one (the project owner, 2026-12-15). 0001-0095 are never
-- edited; this file only adds one function.
--
-- admin.move_patient_to_client(patient, client, reason): the whole patient, with every tube (archived ones too: a tube and
-- its patient always have one client, 0043) and each tube's place (0082). The code, days, dates, conditions, comments,
-- requests, clinical fields and Atlas tokens stay. A lab Owner or Admin, with a reason (admin.visit_fix_reason, 0066).
--   - A tube that arrived with an order of the old client is detached from it: the order is not the new client's. The audit
--     keeps which order it was.
--   - Refused, since the old client's records hold the patient and never change: samples in its orders (linked to a tube,
--     or live and waiting to be linked: the next link would create the patient there again), a pseudonym in its published
--     data (0058), a tube that left for the partner centre (0082), a tube's Atlas exclusion (0055, append-only), and a tube
--     in a behaviour dataset (0078).
--   - Refused when the new client already has that person in any spelling, archived ones too: two people are never merged.
-- The patient and its tubes change in ONE statement: the (patient_id, client_id) key between them is checked at its end.
-- Audited: the rows' own audit rows and one audit_event 'patient_client' with both clients and the reason.
-- Every UPDATE has a WHERE clause (0052). Running it twice is harmless.
--
-- Rollback (by hand; patients already moved stay moved):
--   DROP FUNCTION IF EXISTS admin.move_patient_to_client(uuid, uuid, text); NOTIFY pgrst, 'reload schema';

CREATE OR REPLACE FUNCTION admin.move_patient_to_client(p_patient uuid, p_client uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE p admin.patient; c admin.client; v_reason text; v_old uuid; v_client uuid; v_visits uuid[]; v_orders jsonb;
BEGIN
  IF NOT admin.is_lab_manager() THEN
    RAISE EXCEPTION 'Only a lab Owner or Admin can move a patient to another client' USING ERRCODE = '42501';
  END IF;
  v_reason := admin.visit_fix_reason(p_reason);
  SELECT client_id INTO v_old FROM admin.patient WHERE id = p_patient;
  IF NOT FOUND THEN RAISE EXCEPTION 'patient not found' USING ERRCODE = 'no_data_found'; END IF;
  SELECT * INTO c FROM admin.client WHERE id = p_client FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client not found' USING ERRCODE = 'no_data_found'; END IF;
  IF c.id = v_old THEN RAISE EXCEPTION 'This patient is already of that client' USING ERRCODE = '22023'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'The other client is archived: it takes no patient' USING ERRCODE = '55000'; END IF;

  -- Both clients' people (0061), always in the same order, then the patient and its tubes (0051).
  FOR v_client IN SELECT u FROM unnest(ARRAY[v_old, c.id]) AS u ORDER BY u LOOP
    PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || v_client::text));
  END LOOP;
  SELECT * INTO STRICT p FROM admin.patient WHERE id = p_patient FOR UPDATE;
  IF p.client_id <> v_old THEN RAISE EXCEPTION 'This patient just moved: reload the page' USING ERRCODE = '55000'; END IF;
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This patient is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  PERFORM FROM admin.visit WHERE patient_id = p.id ORDER BY id FOR UPDATE;
  v_visits := ARRAY(SELECT id FROM admin.visit WHERE patient_id = p.id ORDER BY id);

  IF EXISTS (SELECT FROM admin.sample x WHERE x.visit_id = ANY(v_visits))
     OR EXISTS (SELECT FROM admin.sample x WHERE x.client_id = v_old AND x.visit_id IS NULL AND x.archived_at IS NULL
                   AND (lower(btrim(x.patient_term)) = lower(p.code) OR admin.person_key(x.patient_term) = admin.person_key(p.code))) THEN
    RAISE EXCEPTION 'This patient has samples in this client''s orders: a patient with samples cannot move to another client' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM admin.client_pseudonym WHERE patient_id = p.id)
     OR EXISTS (SELECT FROM admin.behaviour_draw WHERE visit_id = ANY(v_visits)) THEN
    RAISE EXCEPTION 'This patient already has a pseudonym in this client''s published data: it cannot move to another client' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM admin.partner_shipment_item WHERE visit_id = ANY(v_visits)) THEN
    RAISE EXCEPTION 'A tube of this patient left for the partner centre: it cannot move to another client' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM admin.visit_atlas_exclusion WHERE visit_id = ANY(v_visits)) THEN
    RAISE EXCEPTION 'A tube of this patient was excluded from the Atlas, and that record never changes: it cannot move to another client' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM admin.patient o WHERE o.client_id = c.id
                AND (lower(o.code) = lower(p.code) OR admin.person_key(o.code) = admin.person_key(p.code)
                     OR admin.patient_code_key(o.code) = admin.patient_code_key(p.code))) THEN
    IF admin.refuses_patient_code(p.code) THEN
      RAISE EXCEPTION 'The other client already has a patient with this name: rename one of them first (Edit label)' USING ERRCODE = '22023';
    END IF;
    RAISE EXCEPTION 'The other client already has a patient called %: rename one of them first (Edit label)', p.code USING ERRCODE = '22023';
  END IF;

  v_orders := coalesce((SELECT jsonb_object_agg(id, order_id) FROM admin.visit WHERE id = ANY(v_visits) AND order_id IS NOT NULL), '{}');
  WITH person AS (UPDATE admin.patient SET client_id = c.id, study_id = NULL WHERE id = p.id),
       place AS (UPDATE admin.visit_box_position SET client_id = c.id WHERE visit_id = ANY(v_visits))
  UPDATE admin.visit SET client_id = c.id, order_id = NULL WHERE id = ANY(v_visits);

  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), c.id, 'patient_client', p.id, 'UPDATE', jsonb_build_object('client_id', v_old, 'orders', v_orders),
          jsonb_build_object('client_id', c.id, 'code', p.code, 'tubes', cardinality(v_visits), 'reason', v_reason));
  RETURN jsonb_build_object('patient_id', p.id, 'client_id', c.id, 'code', p.code, 'tubes', cardinality(v_visits));
END $$;
REVOKE EXECUTE ON FUNCTION admin.move_patient_to_client(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.move_patient_to_client(uuid, uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
