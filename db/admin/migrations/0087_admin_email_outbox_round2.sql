-- The outbox's review, round 2 (campaign "sample sync risks", batch W4a, 2026-12-09). On top of 0086; 0001-0086 are never
-- edited. Every function replaced here is recreated from its latest body (named in its section) with its SECURITY
-- DEFINER, its grants and search_path pg_catalog, admin, pg_temp. Every UPDATE and DELETE has a WHERE clause (0052). No
-- role, membership, CURRENT_USER, SESSION_USER or SET ROLE is touched (the migration owner is not a superuser on staging
-- and production). 0085, 0086 and this file are applied together, in one transaction, by the deploy
-- (frontends/deploy/lab-autodeploy/autodeploy.sh, "together" mode), so no state only 0085 could leave (a 0085
-- withdrawal row without scope, a reminder marked sent when queued) exists: the outbox is empty when this file runs.
--
-- 1. ASTR1. The old signatures queue exactly like the new ones: a trigger queues each event's email, with the same stable
--    key as the *_notify functions, from the row the old function writes (a dataset released, an order requested or
--    answered, a shipment's arrival recorded by a lab writer and its receipt with a discrepancy, a batch version
--    acquired), so admin.release_dataset, request_order, accept_order, decline_order, receive_shipment,
--    confirm_shipment_receipt and acquire_batch queue in their own transaction whoever calls them; the *_notify
--    functions find the row by its key. admin.submit_access_request is the new admin.submit_access_request_notify's
--    reference (ASTR18). admin.sync_clinical_workbook queues the applied workbook's email (ASTR9) in its transaction;
--    admin.sync_clinical_workbook_notify adds the conflicts. admin.acquire_batch_notify answers the batch's outbox rows.
-- 2. ASTR9. An applied clinical workbook is queued by reference: counts, the ids of the patients made complete and,
--    per patient id, the names of the fields left as they were (200 and 50 at most, the rest counted, so the row never
--    reaches the 64 KiB cap). The client's name and the patient codes are read when it is sent.
-- 3. ASTR5, ASTR6, ASTR21. admin.notification_outbox_person reads, right before each email: the reservation, the event
--    rebuilt from the rows as they are then (a file hidden, a dataset withdrawn, a clinical session no longer refused:
--    the worker gives the row back and the next take rebuilds or cancels it), the matrix row in force and the person.
--    A clinical refusal keeps its episode (client_clinical_sync.refused_since) and is sent only while that episode is
--    the active one. A share row that holds titles (by_reference false) is cancelled.
-- 4. ASTR19. A release or withdrawal email (admin.notification_outbox_mandatory) never expires nor gives up: it is
--    retried (at most hourly) until it is delivered, cancelled because the dataset left that state, or resolved by hand
--    (admin.resolve_notification_outbox); from its sixth attempt or one day old it is reported, hourly, as overdue.
-- 5. ASTR12. A given-up or expired row stays pending alert (alert_ack_at NULL) and is reported again every hour by the
--    timer's run (admin.expire_notification_outbox) until admin.acknowledge_notification_outbox acknowledges it.
-- 6. ASTR3. A due results reminder that reached nobody is not done: it stays pending (the attempt given back, due again
--    in an hour) while the order is due; the 7-day and 23-hour limits do not apply to it while it has no attempt.
-- 7. ASTR15. release (the worker ran out of time or the event changed) gives the attempt back.
-- 8. ASTR17. Each row has a logical identity (its key; a results reminder's order) for the provider's idempotency key and
--    for the recipients already sent, so a row recreated keeps both.
-- 9. ASTR10. The hour between two share emails of an order counts from the last email delivered (log status sent).
-- 10. ASTR13. A clinical log row's reference is its client id, NULL without one; the rows already logged are cleaned in
--    batches through an exception of the append-only guard limited to that cleaning (no trigger is disabled).
-- 11. ASTR16. Every admin function pinned to pg_catalog, admin (the ones the *_notify functions delegate to among them)
--    is pinned to pg_catalog, admin, pg_temp.
-- 12. ASTR18. admin.access_request_reference writes numbers from 10000 whole (AR-10000, never AR-1000), and
--    admin.submit_access_request_notify takes the request's id and number from its own INSERT ... RETURNING.
-- 13. Access declined. admin.decline_access_request_notify stores the lab's note to the requester (access_request.
--    decline_note, erased with the request's personal data after 90 days) and queues the email by reference: the note
--    and the address are read when it is sent (admin.notification_outbox_requester).
--
-- Rollback (by hand, as the migration owner, in one transaction, after the Admin has been deployed back to 0086's
-- version; then NOTIFY pgrst). Rows only this file's worker reads are cancelled first:
--   UPDATE admin.notification_outbox SET done_at = now(), outcome = 'cancelled', event = NULL, claimed_until = NULL
--    WHERE done_at IS NULL AND (kind IN ('access_declined', 'batch_acquired') OR event ->> 'sync' = 'applied');
--   DROP TRIGGER IF EXISTS queue_dataset_released ON admin.dataset; DROP TRIGGER IF EXISTS queue_order_requested ON admin."order";
--   DROP TRIGGER IF EXISTS queue_request_answered ON admin."order"; DROP TRIGGER IF EXISTS queue_shipment_email ON admin.shipment;
--   DROP TRIGGER IF EXISTS queue_batch_acquired ON admin.batch;
--   DROP FUNCTION IF EXISTS admin.queue_dataset_released(), admin.queue_order_email(), admin.queue_shipment_email(), admin.queue_batch_acquired(),
--     admin.acquire_batch_notify(uuid), admin.sync_clinical_workbook_notify(uuid, jsonb, text, boolean, jsonb),
--     admin.queue_clinical_sync_applied(uuid, jsonb, uuid[], jsonb), admin.decline_access_request_notify(uuid, text, text),
--     admin.notification_outbox_person(uuid, uuid, jsonb, uuid, uuid), admin.notification_outbox_requester(uuid, uuid, jsonb),
--     admin.acknowledge_notification_outbox(uuid[]), admin.resolve_notification_outbox(uuid), admin.notification_outbox_mandatory(text),
--     admin.notification_outbox_identity(admin.notification_outbox), admin.notification_outbox_exhausted(admin.notification_outbox),
--     admin.notification_log_reference(text, uuid, text), admin.take_notification_outbox(uuid);
--   -- Then 0086's take_notification_outbox, close_notification_outbox, expire_notification_outbox, notification_outbox_event,
--   -- queue_clinical_sync_refused, submit_access_request_notify and notification_log_clean_text; 0077's
--   -- refuse_notification_log_change; 0069's sync_clinical_workbook; 0020's submit_access_request, access_request_reference,
--   -- erase_expired_access_requests and record_access_request_audit.
--   -- The new columns, the wider CHECKs, the index, the cleaned log references and the pinned search paths stay.

-- ---------------------------------------------------------------- the tables

ALTER TABLE admin.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_kind_check;
ALTER TABLE admin.notification_outbox ADD CONSTRAINT notification_outbox_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested', 'shipment_received', 'gate_failed',
                  'batch_acquired', 'results_missing', 'clinical_workbook_changed', 'dataset_withdrawn', 'files_shared', 'access_declined'));
-- ASTR19: a release or withdrawal email is retried past six attempts.
ALTER TABLE admin.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_attempts_check;
ALTER TABLE admin.notification_outbox ADD CONSTRAINT notification_outbox_attempts_check CHECK (attempts >= 0);
-- resolved: closed by hand (admin.resolve_notification_outbox).
ALTER TABLE admin.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_outcome_check;
ALTER TABLE admin.notification_outbox ADD CONSTRAINT notification_outbox_outcome_check
  CHECK (outcome IN ('done', 'gave_up', 'expired', 'cancelled', 'resolved'));
-- ASTR12: when the row was last reported to the timer's alert, and when someone acknowledged it.
ALTER TABLE admin.notification_outbox ADD COLUMN IF NOT EXISTS alert_reported_at timestamptz;
ALTER TABLE admin.notification_outbox ADD COLUMN IF NOT EXISTS alert_ack_at timestamptz;
CREATE INDEX IF NOT EXISTS notification_outbox_alert ON admin.notification_outbox (created_at, id)
  WHERE outcome IN ('gave_up', 'expired') AND alert_ack_at IS NULL;

-- The access declined email has no account: one sent or skipped row per outbox row.
CREATE UNIQUE INDEX IF NOT EXISTS notification_log_outbox_anonymous ON admin.notification_log (outbox_id)
  WHERE outbox_id IS NOT NULL AND user_id IS NULL AND status IN ('sent', 'skipped');

-- The lab's note to a declined requester (the email's only free text), erased with the request's personal data.
ALTER TABLE admin.access_request ADD COLUMN IF NOT EXISTS decline_note text CHECK (length(decline_note) <= 500);
ALTER TABLE admin.access_request DROP CONSTRAINT IF EXISTS access_request_decline_note_check1;
ALTER TABLE admin.access_request ADD CONSTRAINT access_request_decline_note_check1
  CHECK ((status = 'declined' AND erased_at IS NULL) OR decline_note IS NULL);

-- ---------------------------------------------------------------- what a row is (ASTR3, ASTR17, ASTR19)

-- The client's release and withdrawal emails: kept until delivered or resolved by hand.
CREATE OR REPLACE FUNCTION admin.notification_outbox_mandatory(p_kind text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT p_kind IN ('dataset_released', 'dataset_withdrawn') $$;

-- The row's logical identity: its key, a results reminder's order (one announcement per order), else the row.
CREATE OR REPLACE FUNCTION admin.notification_outbox_identity(p_row admin.notification_outbox) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(p_row.dedupe_key,
                  CASE WHEN p_row.kind = 'results_missing' AND p_row.order_id IS NOT NULL THEN 'results_missing:' || p_row.order_id::text END,
                  p_row.id::text) $$;

-- Past its last attempt, first taken more than 23 hours ago (Resend keeps a key 24 hours) or created more than 7 days
-- ago; never a release or withdrawal email, nor a results reminder waiting with no attempt.
CREATE OR REPLACE FUNCTION admin.notification_outbox_exhausted(p_row admin.notification_outbox) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT NOT admin.notification_outbox_mandatory(p_row.kind)
     AND NOT (p_row.kind = 'results_missing' AND p_row.attempts = 0)
     AND (p_row.attempts >= 6 OR coalesce(p_row.first_claimed_at <= now() - interval '23 hours', false)
          OR p_row.created_at <= now() - interval '7 days') $$;

-- ---------------------------------------------------------------- the old signatures queue too (ASTR1)

CREATE OR REPLACE FUNCTION admin.queue_dataset_released() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.enqueue_notification('dataset_released', 'dataset_released:' || NEW.id::text, NEW.order_id, jsonb_build_object('datasetId', NEW.id));
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER queue_dataset_released AFTER UPDATE OF status ON admin.dataset FOR EACH ROW
  WHEN (NEW.status = 'released' AND OLD.status IS DISTINCT FROM 'released') EXECUTE FUNCTION admin.queue_dataset_released();

CREATE OR REPLACE FUNCTION admin.queue_order_email() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM admin.enqueue_notification('order_requested', 'order_requested:' || NEW.id::text, NEW.id, '{}'::jsonb);
  ELSE
    PERFORM admin.enqueue_notification('request_answered', 'request_answered:' || NEW.id::text, NEW.id, '{}'::jsonb);
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER queue_order_requested AFTER INSERT ON admin."order" FOR EACH ROW
  WHEN (NEW.review = 'pending') EXECUTE FUNCTION admin.queue_order_email();
CREATE OR REPLACE TRIGGER queue_request_answered AFTER UPDATE OF review ON admin."order" FOR EACH ROW
  WHEN (OLD.review = 'pending' AND NEW.review IN ('accepted', 'declined')) EXECUTE FUNCTION admin.queue_order_email();

-- An arrival recorded by a lab writer (receive_shipment), and a receipt confirmed with tubes missing or not intact
-- (confirm_shipment_receipt: its counts; the lab's note is read when it is sent).
CREATE OR REPLACE FUNCTION admin.queue_shipment_email() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_expected integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM admin.enqueue_notification('shipment_received', 'shipment_received:' || NEW.id::text, NEW.order_id, jsonb_build_object('shipmentId', NEW.id));
    IF NEW.condition IS DISTINCT FROM 'ok' THEN
      PERFORM admin.enqueue_notification('gate_failed', 'gate_failed:' || NEW.id::text, NEW.order_id, jsonb_build_object('shipmentId', NEW.id));
    END IF;
  ELSE
    SELECT count(*) INTO v_expected FROM admin.shipment_manifest(NEW.id);
    PERFORM admin.enqueue_notification('shipment_received', 'shipment_receipt:' || NEW.id::text, NEW.order_id,
      jsonb_build_object('shipmentId', NEW.id, 'receipt', jsonb_build_object('expected', v_expected,
        'checkedIn', v_expected - coalesce(NEW.receipt_missing, 0), 'missing', coalesce(NEW.receipt_missing, 0), 'notIntact', coalesce(NEW.receipt_damaged, 0))));
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER queue_shipment_email AFTER INSERT ON admin.shipment FOR EACH ROW
  WHEN (NEW.order_id IS NOT NULL AND NEW.received_at IS NOT NULL AND NEW.received_by IS NOT NULL) EXECUTE FUNCTION admin.queue_shipment_email();
CREATE OR REPLACE TRIGGER queue_shipment_receipt AFTER UPDATE OF receipt_confirmed_at ON admin.shipment FOR EACH ROW
  WHEN (OLD.receipt_confirmed_at IS NULL AND NEW.receipt_confirmed_at IS NOT NULL AND NEW.order_id IS NOT NULL
        AND (coalesce(NEW.receipt_missing, 0) > 0 OR coalesce(NEW.receipt_damaged, 0) > 0))
  EXECUTE FUNCTION admin.queue_shipment_email();

-- A batch marked acquired (acquire_batch): the lab once per batch version, each live order with a live, not re-queued
-- injection in it once (the orders acquire_batch answers).
CREATE OR REPLACE FUNCTION admin.queue_batch_acquired() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.batch_version; v_orders uuid[];
BEGIN
  SELECT * INTO v FROM admin.batch_version WHERE batch_id = NEW.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(array_agg(DISTINCT o.id), '{}') INTO v_orders
    FROM admin.injection i
    JOIN admin.aliquot a ON a.id = i.aliquot_id
    JOIN admin.sample s ON s.id = a.sample_id
    JOIN admin."order" o ON o.id = s.order_id
   WHERE i.batch_version_id = v.id AND i.archived_at IS NULL AND i.requeued_at IS NULL AND o.archived_at IS NULL;
  PERFORM admin.enqueue_notification('batch_acquired', 'batch_acquired:' || v.id::text, NULL,
                                     jsonb_build_object('batchId', NEW.id, 'scope', 'lab', 'orderIds', to_jsonb(v_orders)));
  PERFORM admin.enqueue_notification('batch_acquired', 'batch_acquired:' || v.id::text || ':' || u.order_id::text, u.order_id,
                                     jsonb_build_object('batchId', NEW.id, 'scope', 'client'))
     FROM unnest(v_orders) AS u(order_id);
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER queue_batch_acquired AFTER UPDATE OF status ON admin.batch FOR EACH ROW
  WHEN (NEW.status = 'acquired' AND OLD.status IS DISTINCT FROM 'acquired') EXECUTE FUNCTION admin.queue_batch_acquired();

-- admin.acquire_batch (0074), with the outbox rows its trigger queued. {codes, outbox: [ids]}.
CREATE OR REPLACE FUNCTION admin.acquire_batch_notify(p_batch_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_codes text[]; v_version uuid;
BEGIN
  v_codes := admin.acquire_batch(p_batch_id);
  SELECT v.id INTO v_version FROM admin.batch_version v WHERE v.batch_id = p_batch_id AND v.archived_at IS NULL ORDER BY v.version DESC LIMIT 1;
  RETURN jsonb_build_object('codes', to_jsonb(v_codes), 'outbox',
    coalesce((SELECT jsonb_agg(x.id ORDER BY x.created_at, x.id) FROM admin.notification_outbox x
               WHERE x.dedupe_key = 'batch_acquired:' || v_version::text OR x.dedupe_key LIKE 'batch_acquired:' || v_version::text || ':%'), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------- an access request (ASTR18)

-- 0020's body, plus: from 10000 the number is written whole.
CREATE OR REPLACE FUNCTION admin.access_request_reference(p_number bigint) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
  AS $$ SELECT 'AR-' || CASE WHEN p_number < 10000 THEN lpad(p_number::text, 4, '0') ELSE p_number::text END $$;

-- 0020's admin.submit_access_request body, with the id and number from its own INSERT ... RETURNING, then the lab's
-- email with the request's id only. {reference, outbox}.
CREATE OR REPLACE FUNCTION admin.submit_access_request_notify(p_full_name text, p_email text, p_organisation text, p_kind text, p_message text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  v_name text := nullif(btrim(p_full_name), '');
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_org text := nullif(btrim(p_organisation), '');
  v_message text := nullif(btrim(p_message), '');
  max_pending constant int := 200;
  v_id uuid;
  v_number bigint;
BEGIN
  PERFORM admin.erase_expired_access_requests();
  IF v_name IS NULL OR length(v_name) > 200 THEN
    RAISE EXCEPTION 'Enter your full name (200 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'Enter a valid email address' USING ERRCODE = '22023';
  END IF;
  IF v_org IS NULL OR length(v_org) > 200 THEN
    RAISE EXCEPTION 'Enter your organisation or lab (200 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('pi_lab', 'internal_group', 'company') THEN
    RAISE EXCEPTION 'Choose a type: PI lab, internal group or company' USING ERRCODE = '22023';
  END IF;
  IF length(v_message) > 2000 THEN
    RAISE EXCEPTION 'The message is limited to 2000 characters' USING ERRCODE = '22023';
  END IF;
  -- Serialise submits so the total cap holds under concurrency.
  PERFORM pg_advisory_xact_lock(hashtext('admin.access_request'));
  IF EXISTS (SELECT 1 FROM admin.access_request WHERE email = v_email AND status = 'pending') THEN
    RAISE EXCEPTION 'A request for this email address is already waiting for the lab' USING ERRCODE = 'PT409';
  END IF;
  IF (SELECT count(*) FROM admin.access_request WHERE status = 'pending') >= max_pending THEN
    RAISE EXCEPTION 'The lab is not taking more access requests right now' USING ERRCODE = '54000';
  END IF;
  INSERT INTO admin.access_request (full_name, email, organisation, kind, message)
  VALUES (v_name, v_email, v_org, p_kind, v_message)
  RETURNING id, number INTO v_id, v_number;
  RETURN jsonb_build_object('reference', admin.access_request_reference(v_number),
                            'outbox', admin.enqueue_notification('access_requested', 'access_requested:' || v_id::text, NULL, jsonb_build_object('requestId', v_id)));
END $$;

-- The old signature (service role): the same request and email, answering the reference.
CREATE OR REPLACE FUNCTION admin.submit_access_request(p_full_name text, p_email text, p_organisation text, p_kind text, p_message text)
  RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  RETURN admin.submit_access_request_notify(p_full_name, p_email, p_organisation, p_kind, p_message) ->> 'reference';
END $$;

-- ---------------------------------------------------------------- an access request declined, by reference

-- 0020's body, plus decline_note.
CREATE OR REPLACE FUNCTION admin.erase_expired_access_requests() RETURNS int
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n int;
BEGIN
  UPDATE admin.access_request
     SET full_name = NULL, email = NULL, organisation = NULL, message = NULL, decline_reason = NULL, decline_note = NULL, erased_at = now()
   WHERE status = 'declined' AND erased_at IS NULL AND decided_at < now() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- 0020's body, plus decline_note among the personal data.
CREATE OR REPLACE FUNCTION admin.record_access_request_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE personal text[] := ARRAY['full_name', 'email', 'organisation', 'message', 'decline_reason', 'decline_note'];
BEGIN
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (auth.uid(), NEW.client_id, TG_TABLE_NAME, NEW.id, TG_OP,
          CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) - personal END, to_jsonb(NEW) - personal);
  RETURN NULL;
END $$;

-- admin.decline_access_request (0070), then the requester's email: the lab's optional note (one line, 500 characters at
-- most) is kept with the request and read, with the address, when the email is sent. Its answer, plus outbox.
CREATE OR REPLACE FUNCTION admin.decline_access_request_notify(p_request_id uuid, p_reason text, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v jsonb; v_note text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
BEGIN
  IF length(v_note) > 500 THEN RAISE EXCEPTION 'The note to the requester is limited to 500 characters' USING ERRCODE = '22023'; END IF;
  v := admin.decline_access_request(p_request_id, p_reason);
  UPDATE admin.access_request SET decline_note = v_note WHERE id = p_request_id AND v_note IS NOT NULL;
  RETURN v || jsonb_build_object('outbox', admin.enqueue_notification('access_declined', 'access_declined:' || p_request_id::text, NULL,
                                                                      jsonb_build_object('requestId', p_request_id)));
END $$;

-- ---------------------------------------------------------------- an applied clinical workbook (ASTR1, ASTR9)

-- The transaction's email of the client's applied workbook (one per transaction): created with the counts and the
-- patients made complete, or, when it exists, given the conflicts. Conflicts are {patient: code, fields: [names]}; each
-- is kept as the patient's id (the code is read when it is sent) with at most 12 field names; unknown codes and those
-- past the 50th are counted only. Internal.
CREATE OR REPLACE FUNCTION admin.queue_clinical_sync_applied(p_client_id uuid, p_counts jsonb, p_completed uuid[], p_conflicts jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  v_key text := 'clinical_sync_applied:' || p_client_id::text || ':' || txid_current()::text;
  v_id uuid; v_conflicts jsonb := '[]'::jsonb; v_more integer := 0;
BEGIN
  IF p_conflicts IS NOT NULL AND jsonb_typeof(p_conflicts) = 'array' THEN
    WITH items AS (
      SELECT lower(btrim(x.value ->> 'patient')) AS code, x.value -> 'fields' AS fields, x.n
        FROM jsonb_array_elements(p_conflicts) WITH ORDINALITY AS x(value, n)
       WHERE jsonb_typeof(x.value) = 'object'
    ), matched AS (
      SELECT DISTINCT ON (p.id) p.id, i.fields, i.n
        FROM items i JOIN admin.patient p ON p.client_id = p_client_id AND p.archived_at IS NULL AND lower(p.code) = i.code
       ORDER BY p.id, i.n
    ), ranked AS (
      SELECT m.id, m.fields, row_number() OVER (ORDER BY m.n, m.id) AS k FROM matched m
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('patientId', r.id, 'fields',
             coalesce((SELECT jsonb_agg(f.value ORDER BY f.k) FROM (
                         SELECT t.value, t.k FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(r.fields) = 'array' THEN r.fields ELSE '[]'::jsonb END)
                                                  WITH ORDINALITY AS t(value, k)
                          WHERE t.value ~ '^[A-Za-z][A-Za-z0-9 _()/.-]{0,39}$' ORDER BY t.k LIMIT 12) f), '[]'::jsonb))
             ORDER BY r.k) FILTER (WHERE r.k <= 50), '[]'::jsonb),
           count(*) FILTER (WHERE r.k > 50)
      INTO v_conflicts, v_more FROM ranked r;
    -- Unknown codes and those past the 50th: counted only.
    v_more := jsonb_array_length(p_conflicts) - jsonb_array_length(v_conflicts);
  END IF;
  SELECT x.id INTO v_id FROM admin.notification_outbox x WHERE x.dedupe_key = v_key FOR UPDATE;
  IF v_id IS NULL THEN
    RETURN admin.enqueue_notification('clinical_workbook_changed', v_key, NULL, jsonb_build_object(
      'clientId', p_client_id, 'sync', 'applied',
      'patients', coalesce((p_counts ->> 'patients_updated')::integer, 0), 'visits', coalesce((p_counts ->> 'visits_dated')::integer, 0),
      'times', coalesce((p_counts ->> 'times_set')::integer, 0),
      'completed', to_jsonb(coalesce(p_completed[1:200], '{}'::uuid[])), 'completedMore', greatest(coalesce(cardinality(p_completed), 0) - 200, 0),
      'conflicts', v_conflicts, 'conflictsMore', v_more));
  END IF;
  IF p_conflicts IS NOT NULL THEN
    UPDATE admin.notification_outbox x SET event = x.event || jsonb_build_object('conflicts', v_conflicts, 'conflictsMore', v_more)
     WHERE x.id = v_id AND x.done_at IS NULL;
  END IF;
  RETURN v_id;
END $$;

-- 0069's body, plus: an apply that changed or completed something queues its email in this transaction (by reference).
CREATE OR REPLACE FUNCTION admin.sync_clinical_workbook(p_client_id uuid, p_rows jsonb, p_sha256 text, p_force boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; result jsonb; open_ids uuid[]; completed jsonb; same boolean; v_completed uuid[];
BEGIN
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'The workbook hash is not a SHA-256' USING ERRCODE = '22023'; END IF;
  c := admin.sync_client(p_client_id);
  same := admin.last_clinical_sha(c.id) IS NOT DISTINCT FROM p_sha256;
  IF same AND NOT coalesce(p_force, false) THEN
    PERFORM admin.stamp_clinical_read(c.id);
    RETURN jsonb_build_object('unchanged', true);
  END IF;
  SELECT coalesce(array_agg(id), '{}') INTO open_ids FROM admin.patient WHERE client_id = c.id AND status <> 'complete' AND archived_at IS NULL;
  result := admin.apply_clinical_rows(c.id, p_rows);
  SELECT coalesce(jsonb_agg(code ORDER BY code), '[]') INTO completed FROM admin.patient WHERE id = ANY (open_ids) AND status = 'complete';
  -- The same workbook applied again that filled nothing: as if it had not been asked.
  IF same AND (result ->> 'patients_updated')::int = 0 AND (result ->> 'visits_dated')::int = 0 AND (result ->> 'times_set')::int = 0
     AND jsonb_array_length(completed) = 0 THEN
    PERFORM admin.stamp_clinical_read(c.id);
    RETURN jsonb_build_object('unchanged', true);
  END IF;
  INSERT INTO admin.clinical_workbook AS w (client_id, sha256, applied_at, applied_by) VALUES (c.id, p_sha256, now(), NULL)
  ON CONFLICT (client_id, sha256) WHERE study_id IS NULL DO UPDATE SET applied_at = now(), applied_by = NULL;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, before, after)
  VALUES (NULL, c.id, 'workbook_sync', c.id, 'INSERT', NULL, jsonb_build_object('by', 'workbook-sync', 'sha256', p_sha256) || result);
  PERFORM admin.stamp_clinical_read(c.id); -- now(): the same instant as applied_at, so the page says "changes applied"
  IF (result ->> 'patients_updated')::int + (result ->> 'visits_dated')::int + (result ->> 'times_set')::int > 0 OR jsonb_array_length(completed) > 0 THEN
    SELECT coalesce(array_agg(id ORDER BY code, id), '{}') INTO v_completed FROM admin.patient WHERE id = ANY (open_ids) AND status = 'complete';
    PERFORM admin.queue_clinical_sync_applied(c.id, result, v_completed, NULL);
  END IF;
  RETURN jsonb_build_object('unchanged', false, 'completed', completed) || result;
END $$;

-- admin.sync_clinical_workbook, plus the conflicts (pseudonyms and field names, from the app's parser): added to the
-- transaction's email, or an email of their own when the workbook changed. Its answer, plus outbox (or null).
CREATE OR REPLACE FUNCTION admin.sync_clinical_workbook_notify(p_client_id uuid, p_rows jsonb, p_sha256 text, p_force boolean, p_conflicts jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v jsonb; v_changed boolean; v_id uuid;
BEGIN
  v_changed := admin.last_clinical_sha(p_client_id) IS DISTINCT FROM p_sha256;
  v := admin.sync_clinical_workbook(p_client_id, p_rows, p_sha256, p_force);
  IF coalesce((v ->> 'unchanged')::boolean, false) THEN RETURN v || jsonb_build_object('outbox', NULL); END IF;
  SELECT x.id INTO v_id FROM admin.notification_outbox x
   WHERE x.dedupe_key = 'clinical_sync_applied:' || p_client_id::text || ':' || txid_current()::text;
  IF v_id IS NOT NULL OR (v_changed AND jsonb_typeof(p_conflicts) = 'array' AND jsonb_array_length(p_conflicts) > 0) THEN
    v_id := admin.queue_clinical_sync_applied(p_client_id, v, '{}', coalesce(p_conflicts, '[]'::jsonb));
  END IF;
  RETURN v || jsonb_build_object('outbox', v_id);
END $$;

-- ---------------------------------------------------------------- a refused clinical session, by episode (ASTR21)

-- 0086's body; the email keeps the episode (refused_since) and is sent only while it is the active one.
CREATE OR REPLACE FUNCTION admin.queue_clinical_sync_refused(p_client_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; announced boolean; v_since timestamptz;
BEGIN
  c := admin.sync_client(p_client_id);
  SELECT refused_since IS NOT NULL INTO announced FROM admin.client_clinical_sync WHERE client_id = c.id;
  IF coalesce(announced, false) THEN RETURN NULL; END IF;
  INSERT INTO admin.client_clinical_sync AS x (client_id, refused_since) VALUES (c.id, now())
  ON CONFLICT (client_id) DO UPDATE SET refused_since = now()
  RETURNING x.refused_since INTO v_since;
  RETURN admin.enqueue_notification('clinical_workbook_changed', 'clinical_refused:' || c.id::text || ':' || extract(epoch FROM v_since)::text, NULL,
                                    jsonb_build_object('clientId', c.id, 'sync', 'session_refused', 'refusedSince', v_since));
END $$;

-- ---------------------------------------------------------------- the event, built when taken and before each email

-- 0086's body, plus: a share row holding titles is cancelled (ASTR6); a batch acquired, an applied clinical workbook
-- (ASTR9), a refused session while its episode is active (ASTR21) and an access request declined, by reference.
CREATE OR REPLACE FUNCTION admin.notification_outbox_event(p_row admin.notification_outbox) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  e jsonb := p_row.event;
  o admin."order"; c admin.client; d admin.dataset; s admin.shipment; r admin.access_request; b admin.batch;
  v_days integer; v_acquired timestamptz; v_files jsonb; v_count integer; v_label text; v_base jsonb;
BEGIN
  IF e IS NULL THEN RETURN NULL; END IF;
  IF p_row.kind = 'results_missing' THEN
    SELECT q.days, q.acquired_at INTO v_days, v_acquired FROM admin.results_missing_due(coalesce(p_row.order_id, (e ->> 'orderId')::uuid)) q;
    IF v_days IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO o FROM admin."order" WHERE id = coalesce(p_row.order_id, (e ->> 'orderId')::uuid);
    SELECT * INTO c FROM admin.client WHERE id = o.client_id;
    RETURN jsonb_build_object('kind', 'results_missing', 'orderId', o.id, 'code', o.code, 'title', o.title, 'clientId', o.client_id,
                              'clientName', c.name, 'requestedBy', o.requested_by, 'days', v_days, 'acquiredAt', v_acquired);
  END IF;
  -- ASTR6: a share email is only ever sent from file ids, read again.
  IF p_row.kind = 'files_shared' AND NOT p_row.by_reference THEN RETURN NULL; END IF;
  IF NOT p_row.by_reference THEN RETURN e; END IF;

  IF p_row.kind IN ('dataset_released', 'dataset_withdrawn') THEN
    SELECT * INTO d FROM admin.dataset WHERE id = (e ->> 'datasetId')::uuid;
    v_label := CASE p_row.kind WHEN 'dataset_released' THEN 'released' ELSE 'withdrawn' END;
    IF NOT FOUND OR d.status <> v_label THEN RETURN NULL; END IF;
    SELECT * INTO o FROM admin."order" WHERE id = d.order_id;
    SELECT * INTO c FROM admin.client WHERE id = d.client_id;
    v_base := jsonb_build_object('kind', p_row.kind, 'datasetId', d.id, 'orderId', o.id, 'code', o.code, 'clientId', d.client_id,
                                 'clientName', c.name, 'requestedBy', o.requested_by, 'version', d.version);
    IF p_row.kind = 'dataset_withdrawn' THEN
      v_base := v_base || jsonb_build_object('reason', left(coalesce(d.archived_reason, ''), 2000), 'filesHidden', coalesce((e ->> 'filesHidden')::boolean, false));
      -- ASTR7: the client's people read only a pseudonymised version (0058's read policy), so only such a one is theirs.
      IF NOT admin.is_pseudonymised_version(d.id) THEN v_base := v_base || jsonb_build_object('scope', 'lab'); END IF;
    END IF;
    RETURN v_base;
  END IF;

  IF p_row.kind = 'files_shared' THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_row.order_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM admin.client WHERE id = o.client_id;
    SELECT coalesce(jsonb_agg(t.title ORDER BY t.n) FILTER (WHERE t.n <= 20), '[]'::jsonb), count(*) INTO v_files, v_count
      FROM (SELECT f.title, row_number() OVER (ORDER BY f.created_at, f.id) AS n
              FROM admin.deliverable f
             WHERE f.order_id = p_row.order_id
               AND f.id IN (SELECT (x.value)::uuid FROM jsonb_array_elements_text(coalesce(e -> 'fileIds', '[]'::jsonb)) x)
               AND admin.deliverable_client_visible(f)) t;
    IF v_count = 0 THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'files_shared', 'orderId', o.id, 'code', o.code, 'title', o.title, 'clientId', o.client_id,
                              'clientName', c.name, 'requestedBy', o.requested_by, 'files', v_files, 'count', v_count);
  END IF;

  IF p_row.kind = 'access_requested' THEN
    SELECT * INTO r FROM admin.access_request WHERE id = (e ->> 'requestId')::uuid AND erased_at IS NULL AND status = 'pending';
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'access_requested', 'reference', admin.access_request_reference(r.number),
                              'fullName', r.full_name, 'organisation', r.organisation);
  END IF;

  IF p_row.kind = 'access_declined' THEN
    SELECT * INTO r FROM admin.access_request WHERE id = (e ->> 'requestId')::uuid AND erased_at IS NULL AND status = 'declined' AND email IS NOT NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'access_declined', 'requestId', r.id, 'reference', admin.access_request_reference(r.number), 'note', r.decline_note);
  END IF;

  IF p_row.kind IN ('order_requested', 'request_answered') THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_row.order_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM admin.client WHERE id = o.client_id;
    IF p_row.kind = 'order_requested' THEN
      RETURN jsonb_build_object('kind', 'order_requested', 'orderId', o.id, 'code', o.code, 'title', o.title, 'clientId', o.client_id, 'clientName', c.name);
    END IF;
    IF o.review IS NULL OR o.review NOT IN ('accepted', 'declined') THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'request_answered', 'orderId', o.id, 'code', o.code, 'title', o.title, 'clientId', o.client_id,
                              'clientName', c.name, 'requestedBy', o.requested_by, 'accepted', o.review = 'accepted',
                              'reason', CASE WHEN o.review = 'declined' THEN o.archived_reason END);
  END IF;

  IF p_row.kind IN ('shipment_received', 'gate_failed') THEN
    SELECT * INTO s FROM admin.shipment WHERE id = (e ->> 'shipmentId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO o FROM admin."order" WHERE id = s.order_id;
    SELECT * INTO c FROM admin.client WHERE id = o.client_id;
    -- src/lib/samples.ts conditionLabels, lower case.
    v_label := lower(CASE s.condition WHEN 'ok' THEN 'Intact and cold' WHEN 'thawed' THEN 'Thawed' WHEN 'damaged' THEN 'Damaged'
                                      WHEN 'partial' THEN 'Partial · items missing' ELSE s.condition END);
    v_base := jsonb_build_object('orderId', o.id, 'code', o.code, 'clientId', o.client_id, 'clientName', c.name, 'requestedBy', o.requested_by);
    IF p_row.kind = 'gate_failed' THEN
      RETURN v_base || jsonb_build_object('kind', 'gate_failed', 'gate', 'arrived ' || coalesce(v_label, 'unknown') || ', condition review', 'stepOwner', s.received_by);
    END IF;
    IF e ? 'receipt' THEN
      RETURN v_base || jsonb_build_object('kind', 'shipment_received', 'title', o.title, 'boxes', NULL, 'condition', NULL,
        'checkin', (e -> 'receipt') || jsonb_build_object('note', s.receipt_note));
    END IF;
    RETURN v_base || jsonb_build_object('kind', 'shipment_received', 'title', o.title, 'boxes', s.box_count, 'condition', v_label);
  END IF;

  IF p_row.kind = 'batch_acquired' THEN
    SELECT * INTO b FROM admin.batch WHERE id = (e ->> 'batchId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF e ->> 'scope' = 'lab' THEN
      RETURN jsonb_build_object('kind', 'batch_acquired', 'scope', 'lab', 'batch', b.name, 'orderId', NULL, 'code', b.name, 'clientId', NULL, 'clientName', NULL,
        'orders', coalesce((SELECT jsonb_agg(q.code ORDER BY q.code) FROM admin."order" q
                             WHERE q.id IN (SELECT (x.value)::uuid FROM jsonb_array_elements_text(coalesce(e -> 'orderIds', '[]'::jsonb)) x)), '[]'::jsonb));
    END IF;
    SELECT * INTO o FROM admin."order" WHERE id = p_row.order_id AND archived_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM admin.client WHERE id = o.client_id;
    RETURN jsonb_build_object('kind', 'batch_acquired', 'scope', 'client', 'batch', b.name, 'orderId', o.id, 'code', o.code, 'title', o.title,
                              'clientId', o.client_id, 'clientName', c.name, 'requestedBy', o.requested_by);
  END IF;

  IF p_row.kind = 'clinical_workbook_changed' THEN
    SELECT * INTO c FROM admin.client WHERE id = (e ->> 'clientId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF e ->> 'sync' = 'applied' THEN
      RETURN jsonb_build_object('kind', 'clinical_workbook_changed', 'orderId', NULL, 'code', c.id::text, 'clientId', c.id, 'clientName', c.name,
        'sync', 'applied', 'patients', coalesce((e ->> 'patients')::integer, 0), 'visits', coalesce((e ->> 'visits')::integer, 0),
        'times', coalesce((e ->> 'times')::integer, 0),
        'completed', coalesce((SELECT jsonb_agg(p.code ORDER BY p.code) FROM admin.patient p
                                WHERE p.client_id = c.id AND p.id IN (SELECT (x.value)::uuid FROM jsonb_array_elements_text(coalesce(e -> 'completed', '[]'::jsonb)) x)), '[]'::jsonb),
        'completedMore', coalesce((e ->> 'completedMore')::integer, 0),
        'conflicts', coalesce((SELECT jsonb_agg(jsonb_build_object('patient', p.code, 'fields', x.value -> 'fields') ORDER BY p.code)
                                 FROM jsonb_array_elements(coalesce(e -> 'conflicts', '[]'::jsonb)) x
                                 JOIN admin.patient p ON p.client_id = c.id AND p.id = (x.value ->> 'patientId')::uuid), '[]'::jsonb),
        'conflictsMore', coalesce((e ->> 'conflictsMore')::integer, 0));
    END IF;
    -- A refused session: only while that episode is the client's active one.
    IF NOT EXISTS (SELECT 1 FROM admin.client_clinical_sync z
                    WHERE z.client_id = c.id AND z.refused_since IS NOT NULL
                      AND (NOT e ? 'refusedSince' OR z.refused_since = (e ->> 'refusedSince')::timestamptz)) THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('kind', 'clinical_workbook_changed', 'orderId', NULL, 'code', c.id::text, 'clientId', c.id,
                              'clientName', c.name, 'sync', 'session_refused');
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- taking, closing, expiring and alerting

-- 0086's body (no longer OR REPLACE: it answers idem_key, the row's logical identity), plus: an exhausted row is
-- admin.notification_outbox_exhausted's (ASTR3, ASTR19); a share email waits an hour after the order's last one
-- delivered (ASTR10); done_users are the people already sent or skipped for this row, and already sent for an earlier
-- row of the same results reminder (ASTR17).
DROP FUNCTION IF EXISTS admin.take_notification_outbox(uuid);
CREATE FUNCTION admin.take_notification_outbox(p_id uuid DEFAULT NULL)
  RETURNS TABLE (id uuid, kind text, event jsonb, attempts integer, claim_token uuid, claimed_until timestamptz, done_users uuid[], idem_key text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
DECLARE r admin.notification_outbox; v_event jsonb; v_last timestamptz; v_key text;
BEGIN
  FOR i IN 1..50 LOOP
    SELECT x.* INTO r FROM admin.notification_outbox x
     WHERE x.done_at IS NULL AND x.due_at <= now() AND (x.claimed_until IS NULL OR x.claimed_until <= now())
       AND NOT admin.notification_outbox_exhausted(x)
       AND (p_id IS NULL OR x.id = p_id)
     ORDER BY x.due_at, x.created_at, x.id
     LIMIT 1
     FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    IF r.kind = 'files_shared' AND r.attempts = 0 THEN
      IF EXISTS (SELECT 1 FROM admin.notification_outbox y
                  WHERE y.kind = 'files_shared' AND y.order_id = r.order_id AND y.id <> r.id AND y.done_at IS NULL
                    AND (y.created_at, y.id) < (r.created_at, r.id)) THEN
        UPDATE admin.notification_outbox x SET due_at = now() + interval '5 minutes' WHERE x.id = r.id;
        CONTINUE;
      END IF;
      SELECT max(l.created_at) INTO v_last
        FROM admin.notification_log l JOIN admin.notification_outbox y ON y.id = l.outbox_id
       WHERE y.kind = 'files_shared' AND y.order_id = r.order_id AND y.id <> r.id AND l.status = 'sent';
      IF v_last > now() - interval '1 hour' THEN
        UPDATE admin.notification_outbox x SET due_at = v_last + interval '1 hour' WHERE x.id = r.id;
        CONTINUE;
      END IF;
    END IF;
    v_event := admin.notification_outbox_event(r);
    IF v_event IS NULL THEN
      UPDATE admin.notification_outbox x SET done_at = now(), outcome = 'cancelled', event = NULL, claimed_until = NULL WHERE x.id = r.id;
      CONTINUE;
    END IF;
    v_key := admin.notification_outbox_identity(r);
    RETURN QUERY
    UPDATE admin.notification_outbox x
       SET attempts = x.attempts + 1, claimed_until = now() + interval '15 minutes', claim_token = gen_random_uuid(),
           first_claimed_at = coalesce(x.first_claimed_at, now())
     WHERE x.id = r.id
    RETURNING x.id, x.kind, v_event, x.attempts, x.claim_token, x.claimed_until,
              ARRAY(SELECT DISTINCT l.user_id FROM admin.notification_log l JOIN admin.notification_outbox y ON y.id = l.outbox_id
                     WHERE l.user_id IS NOT NULL
                       AND ((y.id = x.id AND l.status IN ('sent', 'skipped'))
                            OR (x.kind = 'results_missing' AND y.kind = 'results_missing' AND y.order_id = x.order_id AND y.id <> x.id AND l.status = 'sent'))
                     ORDER BY 1),
              v_key;
    RETURN;
  END LOOP;
END $$;

-- 0086's body, plus: a results reminder done with nobody reached stays pending (postponed an hour, the attempt given
-- back, ASTR3); a release or withdrawal email is never given up (retried at most hourly, ASTR19); release gives the
-- attempt back (ASTR15).
CREATE OR REPLACE FUNCTION admin.close_notification_outbox(p_id uuid, p_token uuid, p_result text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r admin.notification_outbox; v_back integer;
BEGIN
  IF p_result IS NULL OR p_result NOT IN ('done', 'retry', 'postpone', 'release') THEN
    RAISE EXCEPTION 'Say done, retry, postpone or release' USING ERRCODE = '22023';
  END IF;
  SELECT x.* INTO r FROM admin.notification_outbox x WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lost'; END IF;
  v_back := greatest(r.attempts - 1, 0);
  IF p_result = 'done' AND r.kind = 'results_missing'
     AND NOT EXISTS (SELECT 1 FROM admin.notification_log l JOIN admin.notification_outbox y ON y.id = l.outbox_id
                      WHERE y.kind = 'results_missing' AND y.order_id = r.order_id AND l.status = 'sent') THEN
    UPDATE admin.notification_outbox x
       SET attempts = v_back, first_claimed_at = CASE WHEN v_back = 0 THEN NULL ELSE r.first_claimed_at END,
           claimed_until = NULL, due_at = now() + interval '1 hour'
     WHERE x.id = r.id;
    RETURN 'postponed';
  END IF;
  IF p_result = 'done' OR (p_result = 'retry' AND r.attempts >= 6 AND NOT admin.notification_outbox_mandatory(r.kind)) THEN
    UPDATE admin.notification_outbox x SET done_at = now(), outcome = CASE WHEN p_result = 'done' THEN 'done' ELSE 'gave_up' END,
           event = NULL, claimed_until = NULL
     WHERE x.id = r.id;
    RETURN CASE WHEN p_result = 'done' THEN 'done' ELSE 'gave_up' END;
  ELSIF p_result = 'retry' THEN
    UPDATE admin.notification_outbox x SET claimed_until = now() + least(r.attempts, 4) * interval '15 minutes' WHERE x.id = r.id;
    RETURN 'retry';
  ELSIF p_result = 'postpone' THEN
    UPDATE admin.notification_outbox x
       SET attempts = v_back, first_claimed_at = CASE WHEN v_back = 0 THEN NULL ELSE r.first_claimed_at END,
           claimed_until = NULL, due_at = now() + interval '15 minutes'
     WHERE x.id = r.id;
    RETURN 'postponed';
  END IF;
  UPDATE admin.notification_outbox x
     SET attempts = v_back, first_claimed_at = CASE WHEN v_back = 0 THEN NULL ELSE r.first_claimed_at END, claimed_until = now()
   WHERE x.id = r.id;
  RETURN 'released';
END $$;

-- 0086's body, plus: the rows reported are every given-up or expired row not yet acknowledged and every release or
-- withdrawal email from its sixth attempt or one day old (overdue), each at most once an hour (ASTR12, ASTR19).
CREATE OR REPLACE FUNCTION admin.expire_notification_outbox(p_limit integer DEFAULT 100)
  RETURNS TABLE (id uuid, kind text, outcome text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN RAISE EXCEPTION 'Expire 1 to 1000 rows at a time' USING ERRCODE = '22023'; END IF;
  WITH due AS (
    SELECT x.id FROM admin.notification_outbox x
     WHERE x.done_at IS NULL AND (x.claimed_until IS NULL OR x.claimed_until <= now()) AND admin.notification_outbox_exhausted(x)
     ORDER BY x.created_at, x.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE admin.notification_outbox x
     SET done_at = now(), outcome = CASE WHEN x.attempts >= 6 THEN 'gave_up' ELSE 'expired' END, event = NULL, claimed_until = NULL
    FROM due
   WHERE x.id = due.id;
  RETURN QUERY
  WITH due AS (
    SELECT x.id FROM admin.notification_outbox x
     WHERE ((x.outcome IN ('gave_up', 'expired') AND x.alert_ack_at IS NULL)
            OR (x.done_at IS NULL AND admin.notification_outbox_mandatory(x.kind)
                AND (x.attempts >= 6 OR x.created_at <= now() - interval '1 day')))
       AND (x.alert_reported_at IS NULL OR x.alert_reported_at <= now() - interval '1 hour')
     ORDER BY x.created_at, x.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE admin.notification_outbox x SET alert_reported_at = now()
    FROM due
   WHERE x.id = due.id
  RETURNING x.id, x.kind, coalesce(x.outcome, 'overdue');
END $$;

-- The alert of given-up or expired rows read: they are no longer reported. The number acknowledged.
CREATE OR REPLACE FUNCTION admin.acknowledge_notification_outbox(p_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE admin.notification_outbox x SET alert_ack_at = now()
   WHERE x.id = ANY (p_ids) AND x.outcome IN ('gave_up', 'expired') AND x.alert_ack_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- A pending email closed by hand (the client was told another way): resolved, no longer sent nor reported. True when
-- closed; false when the row is finished or a worker holds it now.
CREATE OR REPLACE FUNCTION admin.resolve_notification_outbox(p_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  UPDATE admin.notification_outbox x
     SET done_at = now(), outcome = 'resolved', event = NULL, claimed_until = NULL, alert_ack_at = now()
   WHERE x.id = p_id AND x.done_at IS NULL AND (x.claimed_until IS NULL OR x.claimed_until <= now());
  RETURN FOUND;
END $$;

-- ---------------------------------------------------------------- right before each email (ASTR5, ASTR6, ASTR15, ASTR21)

-- held false when p_token does not hold the row for at least one more minute; fresh false when the row's event, built
-- now, is no longer p_event (or nothing is left to send). Otherwise the matrix row in force (rule, NULL: the default)
-- and the person as the audience has them now (no person: user_id NULL).
CREATE OR REPLACE FUNCTION admin.notification_outbox_person(p_id uuid, p_token uuid, p_event jsonb, p_client_id uuid, p_user_id uuid)
  RETURNS TABLE (held boolean, fresh boolean, rule jsonb, user_id uuid, email text, lab_role text, client_role text, off text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
DECLARE r admin.notification_outbox; v_rule jsonb;
BEGIN
  SELECT x.* INTO r FROM admin.notification_outbox x
   WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL AND x.claimed_until > now() + interval '1 minute';
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::boolean, NULL::jsonb, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text[];
    RETURN;
  END IF;
  IF admin.notification_outbox_event(r) IS DISTINCT FROM p_event THEN
    RETURN QUERY SELECT true, false, NULL::jsonb, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text[];
    RETURN;
  END IF;
  SELECT jsonb_build_object('kind', n.kind, 'lab_roles', n.lab_roles, 'step_owner', n.step_owner, 'client_admin', n.client_admin,
                            'requester', n.requester, 'client_members', n.client_members, 'days', n.days)
    INTO v_rule FROM admin.notification_rule n WHERE n.kind = r.kind;
  RETURN QUERY SELECT true, true, v_rule, a.user_id, a.email, a.lab_role, a.client_role, a.off
                 FROM admin.notification_audience_rows(p_client_id, NULL, 1, p_user_id) a;
  IF NOT FOUND THEN
    RETURN QUERY SELECT true, true, v_rule, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text[];
  END IF;
END $$;

-- The access declined email's recipient, right before it: held and fresh as above; done when it was already sent or
-- skipped; the request's address while the request is declined and not erased.
CREATE OR REPLACE FUNCTION admin.notification_outbox_requester(p_id uuid, p_token uuid, p_event jsonb)
  RETURNS TABLE (held boolean, fresh boolean, done boolean, email text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
DECLARE r admin.notification_outbox;
BEGIN
  SELECT x.* INTO r FROM admin.notification_outbox x
   WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL AND x.claimed_until > now() + interval '1 minute'
     AND x.kind = 'access_declined';
  IF NOT FOUND THEN RETURN QUERY SELECT false, NULL::boolean, NULL::boolean, NULL::text; RETURN; END IF;
  IF admin.notification_outbox_event(r) IS DISTINCT FROM p_event THEN RETURN QUERY SELECT true, false, NULL::boolean, NULL::text; RETURN; END IF;
  RETURN QUERY
  SELECT true, true,
         EXISTS (SELECT 1 FROM admin.notification_log l WHERE l.outbox_id = r.id AND l.status IN ('sent', 'skipped')),
         (SELECT q.email FROM admin.access_request q WHERE q.id = (r.event ->> 'requestId')::uuid AND q.status = 'declined' AND q.erased_at IS NULL);
END $$;

-- ---------------------------------------------------------------- the log's reference (ASTR13)

-- What a log row's reference keeps: a clinical row's client id (NULL without one), else the text without addresses.
CREATE OR REPLACE FUNCTION admin.notification_log_reference(p_kind text, p_client_id uuid, p_reference text) RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE WHEN p_kind = 'clinical_workbook_changed' THEN p_client_id::text ELSE admin.notification_text_clean(p_reference, 40) END $$;

-- 0086's body, with the reference from admin.notification_log_reference.
CREATE OR REPLACE FUNCTION admin.notification_log_clean_text() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  NEW.subject := admin.notification_text_clean(NEW.subject, 300);
  NEW.error := admin.notification_text_clean(NEW.error, 1000);
  NEW.reference := admin.notification_log_reference(NEW.kind, NEW.client_id, NEW.reference);
  RETURN NEW;
END $$;

-- 0077's body, plus: an update that only cleans the reference (admin.notification_log_reference of the row) passes.
CREATE OR REPLACE FUNCTION admin.refuse_notification_log_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_user = 'admin_notification_pseudonymiser'
     AND (to_jsonb(OLD) - 'email' - 'error' - 'subject') = (to_jsonb(NEW) - 'email' - 'error' - 'subject')
     AND OLD.created_at < now() - '12 months'::pg_catalog.interval
     AND (NEW.email = OLD.email
          OR (OLD.email !~ '^pseudonym:[0-9a-f]{16}$' AND NEW.email ~ '^pseudonym:[0-9a-f]{16}$'))
     AND (NEW.error IS NOT DISTINCT FROM OLD.error OR NEW.error = admin.notification_text_clean(OLD.error, 1000))
     AND (NEW.subject = OLD.subject OR NEW.subject = admin.notification_text_clean(OLD.subject, 300))
     AND (NEW.email, NEW.error, NEW.subject) IS DISTINCT FROM (OLD.email, OLD.error, OLD.subject) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(OLD) - 'reference') = (to_jsonb(NEW) - 'reference')
     AND NEW.reference IS DISTINCT FROM OLD.reference
     AND NEW.reference IS NOT DISTINCT FROM admin.notification_log_reference(OLD.kind, OLD.client_id, OLD.reference) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin.notification_log is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

-- The rows already logged, by batches of 500 (no trigger disabled: the guard lets this cleaning through).
DO $do$
DECLARE n integer;
BEGIN
  LOOP
    UPDATE admin.notification_log l SET reference = admin.notification_log_reference(l.kind, l.client_id, l.reference)
     WHERE l.id IN (SELECT y.id FROM admin.notification_log y
                     WHERE y.reference IS DISTINCT FROM admin.notification_log_reference(y.kind, y.client_id, y.reference)
                     ORDER BY y.id LIMIT 500);
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
  END LOOP;
END $do$;

-- ---------------------------------------------------------------- pg_temp last everywhere (ASTR16)

-- Every admin function whose own search_path does not name pg_temp (pg_catalog, admin: the functions the *_notify
-- functions delegate to, their helpers such as the order code's pad3, the rest) searches the caller's temporary schema
-- last: the same path, then pg_temp. A function this owner does not own is left as it is.
DO $do$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS fn, substr(c.setting, length('search_path=') + 1) AS path
             FROM pg_proc p CROSS JOIN LATERAL unnest(p.proconfig) AS c(setting)
            WHERE p.pronamespace = 'admin'::regnamespace AND c.setting LIKE 'search_path=%' AND c.setting !~ 'pg_temp'
            ORDER BY p.oid LOOP
    BEGIN
      EXECUTE format('ALTER FUNCTION %s SET search_path = %s, pg_temp', f.fn, f.path);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'search_path of % left as it is (another owner)', f.fn;
    END;
  END LOOP;
END $do$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.notification_outbox_mandatory(text), admin.notification_outbox_identity(admin.notification_outbox),
  admin.notification_outbox_exhausted(admin.notification_outbox), admin.queue_dataset_released(), admin.queue_order_email(),
  admin.queue_shipment_email(), admin.queue_batch_acquired(), admin.acquire_batch_notify(uuid), admin.submit_access_request_notify(text, text, text, text, text),
  admin.decline_access_request_notify(uuid, text, text), admin.queue_clinical_sync_applied(uuid, jsonb, uuid[], jsonb),
  admin.sync_clinical_workbook_notify(uuid, jsonb, text, boolean, jsonb), admin.take_notification_outbox(uuid),
  admin.acknowledge_notification_outbox(uuid[]), admin.resolve_notification_outbox(uuid),
  admin.notification_outbox_person(uuid, uuid, jsonb, uuid, uuid), admin.notification_outbox_requester(uuid, uuid, jsonb),
  admin.notification_log_reference(text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.take_notification_outbox(uuid), admin.acknowledge_notification_outbox(uuid[]), admin.resolve_notification_outbox(uuid),
  admin.notification_outbox_person(uuid, uuid, jsonb, uuid, uuid), admin.notification_outbox_requester(uuid, uuid, jsonb),
  admin.submit_access_request_notify(text, text, text, text, text), admin.sync_clinical_workbook_notify(uuid, jsonb, text, boolean, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION admin.acquire_batch_notify(uuid), admin.decline_access_request_notify(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
