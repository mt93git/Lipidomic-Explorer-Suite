-- The outbox's review, round 1 (campaign "sample sync risks", batch W4a fixes, 2026-12-09). On top of 0085; 0001-0085 are
-- never edited. Every function replaced here is recreated from its latest body (named in its section) with its
-- SECURITY DEFINER, its grants and search_path pg_catalog, admin, pg_temp (ASTR16: a temporary object of the caller is
-- never resolved before the built-ins). Every UPDATE has a WHERE clause (0052). Running it again is harmless (IF NOT
-- EXISTS, OR REPLACE, the constraints dropped and added again, the log cleaning idempotent). No role, membership or SET
-- ROLE is touched (the migration owner is not a superuser on staging and production).
--
-- 1. ASTR1. Every email of an event the database writes is queued in the event's own transaction, with a stable key
--    (admin.notification_outbox.dedupe_key, unique: the same event never queues two rows). The app calls new functions,
--    each the old function plus its email in the same transaction: release_dataset_notify, request_order_notify,
--    accept_order_notify, decline_order_notify, submit_access_request_notify, receive_shipment_notify (arrival and a
--    failed arrival gate) and confirm_shipment_receipt_notify (a receipt with a discrepancy). The old functions are
--    unchanged, so an older Admin still running during a deploy (migration first) sends its own email as before and
--    never a second one. Account emails stay out of the outbox: frontends/admin/src/lib/data/activation.ts sends them
--    while the person waits and shows the outcome (and the invitation's link) on the page; the invitation and activation
--    links are bearer secrets that must not be copied into another table.
-- 2. ASTR9. A row the database queues (by_reference) keeps references only: ids, the hide-files choice, a receipt's
--    counts. admin.notification_outbox_event builds the email's event when a worker takes the row, from the rows as they
--    are then (a withdrawal's reason from the dataset, an access requester's name from the request, files by id), and
--    the row is cancelled (outcome cancelled, nothing sent) when there is nothing left to say: an access request erased
--    or already answered, a dataset no longer in that state, no file still visible (ASTR6), a reminder no longer due
--    (ASTR4). Nothing personal is copied, so nothing outlives its source, and a long reason can no longer fail a
--    withdrawal on the outbox's size cap. A pending row is expired 7 days after it was created (retention from creation).
-- 3. ASTR3, ASTR4. The results reminder: queueing marks the order claimed, never sent (notification_event.sent_at stays
--    NULL); sent_at is set by the first email the provider accepted (a trigger on notification_log). While a reminder is
--    pending, or once one was done, the order is not queued again (also not by an older Admin's claim_results_missing);
--    one cancelled, expired or given up is queued again while it is still due. The worker postpones a reminder while
--    sending is off on the server (admin.close_notification_outbox 'postpone': the attempt is given back, nothing is
--    logged). A reminder is taken only while the order is still due under the current rule (admin.results_missing_due).
-- 4. ASTR5, ASTR15. admin.notification_audience_page walks the audience by user id, a page at a time;
--    admin.notification_outbox_recipient reads one person again right before their email (still in the audience, their
--    address, their switch) and only while the worker's reservation holds for at least one more minute, else held =
--    false and the worker stops and gives the row back.
-- 5. ASTR6, ASTR10, ASTR17. A share email keeps the ids of the files (distinct, 1000 at most per email; more starts
--    another). The group closes five minutes after its first file; the next email of the order is taken only an hour
--    after the previous one was effectively sent (first taken), and never before an earlier one of the order.
-- 6. ASTR7. A withdrawn version that is not pseudonymised (admin.is_pseudonymised_version) is announced to the lab only
--    (scope lab); the client's people never read its version or reason.
-- 7. ASTR11. note_clinical_sync_refused(uuid) (the signature an older Admin calls) queues the email and answers false,
--    so that Admin never sends it itself; this Admin calls queue_clinical_sync_refused(uuid), which answers the outbox
--    row of the first refusal (NULL after). ASTR13: the email's code and the log's reference are the client id.
--    admin.notification_log_clean_text (0077's body) also cleans the reference (0077's notification_text_clean, and a
--    clinical row's reference is its client id), and the rows already logged are cleaned the same way, once.
-- 8. ASTR12, ASTR14. admin.take_notification_outbox (the claim) never touches an exhausted row and never waits on one:
--    rows past their last attempt, first taken more than 23 hours ago or created more than 7 days ago are left out, and
--    admin.expire_notification_outbox (the timer's run only) closes them in batches (FOR UPDATE SKIP LOCKED) and returns
--    their id, kind and outcome for the alert. admin.close_notification_outbox answers the state SQL left: done, retry,
--    gave_up, postponed, released or lost (another worker holds the row). claim_notification_outbox and
--    finish_notification_outbox (0085) stay as thin wrappers for a W4a Admin running during the deploy.
--
-- Rollback (by hand, as the migration owner, in one transaction, after the Admin has been deployed back to W4a). Then
-- NOTIFY pgrst. Rows queued by reference are cancelled first, since 0085's worker would send them without their text:
--   UPDATE admin.notification_outbox SET done_at = now(), outcome = 'cancelled', event = NULL, claimed_until = NULL
--    WHERE done_at IS NULL AND by_reference;
--   DROP TRIGGER IF EXISTS results_missing_sent ON admin.notification_log;
--   DROP FUNCTION IF EXISTS admin.release_dataset_notify(uuid, text), admin.request_order_notify(uuid, uuid, text, text, integer, text, text),
--     admin.accept_order_notify(uuid, uuid), admin.decline_order_notify(uuid, text), admin.submit_access_request_notify(text, text, text, text, text),
--     admin.receive_shipment_notify(uuid, text, text, text, integer, text), admin.confirm_shipment_receipt_notify(uuid, text, text),
--     admin.take_notification_outbox(uuid), admin.close_notification_outbox(uuid, uuid, text), admin.expire_notification_outbox(integer),
--     admin.notification_audience_page(uuid, uuid, integer), admin.notification_outbox_recipient(uuid, uuid, uuid, uuid),
--     admin.notification_audience_rows(uuid, uuid, integer, uuid), admin.queue_clinical_sync_refused(uuid), admin.note_results_missing_sent(),
--     admin.notification_outbox_event(admin.notification_outbox), admin.enqueue_notification(text, text, uuid, jsonb, timestamptz),
--     admin.results_missing_due(uuid), admin.queue_files_shared(uuid, uuid);
--   -- Then apply 0085 again (its functions and trigger come back with 0085's bodies), and 0077's notification_log_clean_text.
--   -- The columns dedupe_key and by_reference, the index and the wider outcome CHECK stay (nothing reads them after it).
--   -- Log references already cleaned stay so (one way).

-- ---------------------------------------------------------------- the table

ALTER TABLE admin.notification_outbox ADD COLUMN IF NOT EXISTS dedupe_key text CHECK (length(dedupe_key) <= 200);
-- The event holds references only (ids and counts), built into the email's event when a worker takes the row.
ALTER TABLE admin.notification_outbox ADD COLUMN IF NOT EXISTS by_reference boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS notification_outbox_key ON admin.notification_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL;
-- cancelled: nothing left to send when a worker took it (ASTR4, ASTR6, ASTR9).
ALTER TABLE admin.notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_outcome_check;
ALTER TABLE admin.notification_outbox ADD CONSTRAINT notification_outbox_outcome_check CHECK (outcome IN ('done', 'gave_up', 'expired', 'cancelled'));

-- A row the database queues: one per key (the same event again answers the row it already has). Internal.
CREATE OR REPLACE FUNCTION admin.enqueue_notification(p_kind text, p_key text, p_order_id uuid, p_refs jsonb, p_due timestamptz DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO admin.notification_outbox AS x (kind, dedupe_key, order_id, by_reference, due_at, event)
  VALUES (p_kind, p_key, p_order_id, true, coalesce(p_due, now()), jsonb_build_object('kind', p_kind) || coalesce(p_refs, '{}'::jsonb))
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
  RETURNING x.id INTO v_id;
  IF v_id IS NULL THEN SELECT x.id INTO v_id FROM admin.notification_outbox x WHERE x.dedupe_key = p_key; END IF;
  RETURN v_id;
END $$;

-- 0085's body (an event the app queues itself: a batch, a run's failed gate, an applied clinical workbook).
CREATE OR REPLACE FUNCTION admin.queue_notification(p_event jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF p_event IS NULL OR jsonb_typeof(p_event) <> 'object' OR octet_length(p_event::text) > 65536 THEN
    RAISE EXCEPTION 'An email event is a JSON object of 64 kB at most' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.notification_outbox (kind, event) VALUES (p_event ->> 'kind', p_event) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------- the results reminder's predicate (ASTR4)

-- The order's rule days and acquisition time while it is due under the current rule (0040's predicate); no row otherwise.
CREATE OR REPLACE FUNCTION admin.results_missing_due(p_order_id uuid) RETURNS TABLE (days integer, acquired_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH rule AS (
    SELECT r.days FROM admin.notification_rule r
     WHERE r.kind = 'results_missing' AND (cardinality(r.lab_roles) > 0 OR r.client_admin OR r.requester OR r.client_members)
  ), live AS (
    SELECT (SELECT min(a.created_at) FROM admin.audit_event a
             WHERE a.entity = 'order' AND a.entity_id = o.id AND a.after ->> 'stage' = 'acquired') AS acquired_at
      FROM admin."order" o
      JOIN admin.client c ON c.id = o.client_id
     WHERE o.id = p_order_id AND o.stage = 'acquired' AND o.archived_at IS NULL AND c.archived_at IS NULL
  )
  SELECT rule.days, q.acquired_at FROM live q, rule WHERE q.acquired_at <= now() - make_interval(days => rule.days) $$;

-- ---------------------------------------------------------------- the event, built when a worker takes the row

-- The email's event (src/lib/notifications.ts NotificationEvent) from the row's references, as the rows are now; NULL
-- when there is nothing left to send. A row the app queued is its own event; a results reminder is checked again
-- under the current rule whoever queued it.
CREATE OR REPLACE FUNCTION admin.notification_outbox_event(p_row admin.notification_outbox) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  e jsonb := p_row.event;
  o admin."order"; c admin.client; d admin.dataset; s admin.shipment; r admin.access_request;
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

  IF p_row.kind = 'clinical_workbook_changed' THEN
    SELECT * INTO c FROM admin.client WHERE id = (e ->> 'clientId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'clinical_workbook_changed', 'orderId', NULL, 'code', c.id::text, 'clientId', c.id,
                              'clientName', c.name, 'sync', 'session_refused');
  END IF;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- taking, closing and expiring a row (ASTR12, ASTR14)

-- One due row, reserved for 15 minutes (p_id: that row only), with its event built now and the recipients already
-- logged sent or skipped. Exhausted rows (six attempts, first taken more than 23 hours ago, created more than 7 days
-- ago) are never taken nor touched here (admin.expire_notification_outbox closes them). A row with nothing left to send
-- is cancelled and the next one is taken. A share email waits for an earlier one of its order, and for an hour after
-- the order's previous one was taken (ASTR10).
CREATE OR REPLACE FUNCTION admin.take_notification_outbox(p_id uuid DEFAULT NULL)
  RETURNS TABLE (id uuid, kind text, event jsonb, attempts integer, claim_token uuid, claimed_until timestamptz, done_users uuid[])
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
DECLARE r admin.notification_outbox; v_event jsonb; v_last timestamptz;
BEGIN
  FOR i IN 1..50 LOOP
    SELECT x.* INTO r FROM admin.notification_outbox x
     WHERE x.done_at IS NULL AND x.due_at <= now() AND (x.claimed_until IS NULL OR x.claimed_until <= now())
       AND x.attempts < 6 AND (x.first_claimed_at IS NULL OR x.first_claimed_at > now() - interval '23 hours')
       AND x.created_at > now() - interval '7 days'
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
      SELECT max(y.first_claimed_at) INTO v_last FROM admin.notification_outbox y
       WHERE y.kind = 'files_shared' AND y.order_id = r.order_id AND y.id <> r.id;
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
    RETURN QUERY
    UPDATE admin.notification_outbox x
       SET attempts = x.attempts + 1, claimed_until = now() + interval '15 minutes', claim_token = gen_random_uuid(),
           first_claimed_at = coalesce(x.first_claimed_at, now())
     WHERE x.id = r.id
    RETURNING x.id, x.kind, v_event, x.attempts, x.claim_token, x.claimed_until,
              ARRAY(SELECT l.user_id FROM admin.notification_log l
                     WHERE l.outbox_id = x.id AND l.status IN ('sent', 'skipped') AND l.user_id IS NOT NULL ORDER BY l.user_id);
    RETURN;
  END LOOP;
END $$;

-- The holder's result: done (every recipient sent or skipped, or nobody to email), retry (a send or a log row failed:
-- 15 minutes times the attempts; given up after the sixth), postpone (sending is off on the server: the attempt is
-- given back, due again in 15 minutes), release (the worker ran out of time: free at once). Answers the state SQL left:
-- done, retry, gave_up, postponed, released, or lost when p_token no longer holds the row.
CREATE OR REPLACE FUNCTION admin.close_notification_outbox(p_id uuid, p_token uuid, p_result text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r admin.notification_outbox;
BEGIN
  IF p_result IS NULL OR p_result NOT IN ('done', 'retry', 'postpone', 'release') THEN
    RAISE EXCEPTION 'Say done, retry, postpone or release' USING ERRCODE = '22023';
  END IF;
  SELECT x.* INTO r FROM admin.notification_outbox x WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lost'; END IF;
  IF p_result = 'done' OR (p_result = 'retry' AND r.attempts >= 6) THEN
    UPDATE admin.notification_outbox x SET done_at = now(), outcome = CASE WHEN p_result = 'done' THEN 'done' ELSE 'gave_up' END,
           event = NULL, claimed_until = NULL
     WHERE x.id = r.id;
    RETURN CASE WHEN p_result = 'done' THEN 'done' ELSE 'gave_up' END;
  ELSIF p_result = 'retry' THEN
    UPDATE admin.notification_outbox x SET claimed_until = now() + r.attempts * interval '15 minutes' WHERE x.id = r.id;
    RETURN 'retry';
  ELSIF p_result = 'postpone' THEN
    UPDATE admin.notification_outbox x
       SET attempts = r.attempts - 1, first_claimed_at = CASE WHEN r.attempts - 1 = 0 THEN NULL ELSE r.first_claimed_at END,
           claimed_until = NULL, due_at = now() + interval '15 minutes'
     WHERE x.id = r.id;
    RETURN 'postponed';
  END IF;
  UPDATE admin.notification_outbox x SET claimed_until = now() WHERE x.id = r.id;
  RETURN 'released';
END $$;

-- The timer's run: closes up to p_limit exhausted rows (gave_up after six attempts, else expired), never one another
-- worker holds or locks, and returns them for the alert (id and kind: no personal data).
CREATE OR REPLACE FUNCTION admin.expire_notification_outbox(p_limit integer DEFAULT 100)
  RETURNS TABLE (id uuid, kind text, outcome text)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN RAISE EXCEPTION 'Expire 1 to 1000 rows at a time' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  WITH due AS (
    SELECT x.id FROM admin.notification_outbox x
     WHERE x.done_at IS NULL AND (x.claimed_until IS NULL OR x.claimed_until <= now())
       AND (x.attempts >= 6 OR x.first_claimed_at <= now() - interval '23 hours' OR x.created_at <= now() - interval '7 days')
     ORDER BY x.created_at, x.id
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  )
  UPDATE admin.notification_outbox x
     SET done_at = now(), outcome = CASE WHEN x.attempts >= 6 THEN 'gave_up' ELSE 'expired' END, event = NULL, claimed_until = NULL
    FROM due
   WHERE x.id = due.id
  RETURNING x.id, x.kind, x.outcome;
END $$;

-- 0085's two functions, for a W4a Admin still running during the deploy: the same answers, through the new ones.
CREATE OR REPLACE FUNCTION admin.claim_notification_outbox(p_id uuid DEFAULT NULL)
  RETURNS TABLE (id uuid, kind text, event jsonb, attempts int, claim_token uuid, done_users uuid[])
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT t.id, t.kind, t.event, t.attempts, t.claim_token, t.done_users FROM admin.take_notification_outbox(p_id) t $$;
CREATE OR REPLACE FUNCTION admin.finish_notification_outbox(p_id uuid, p_token uuid, p_done boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF p_done IS NULL THEN RAISE EXCEPTION 'Say whether the row is done' USING ERRCODE = '22023'; END IF;
  RETURN admin.close_notification_outbox(p_id, p_token, CASE WHEN p_done THEN 'done' ELSE 'retry' END) <> 'lost';
END $$;

-- ---------------------------------------------------------------- the audience, a page and a person at a time (ASTR5, ASTR15)

-- 0028's admin.notification_audience rows, by user id: the users after p_after (p_limit of them, every row of each),
-- or one user (p_only). Internal.
CREATE OR REPLACE FUNCTION admin.notification_audience_rows(p_client_id uuid, p_after uuid, p_limit integer, p_only uuid)
  RETURNS TABLE (user_id uuid, email text, lab_role text, client_role text, off text[])
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH people AS (
    SELECT s.user_id, s.role AS lab_role, NULL::text AS client_role
      FROM admin.lab_staff s
     WHERE s.archived_at IS NULL AND (p_only IS NULL OR s.user_id = p_only)
    UNION ALL
    SELECT m.user_id, NULL::text, m.role
      FROM admin.client_member m
      JOIN admin.client c ON c.id = m.client_id
     WHERE m.client_id = p_client_id AND m.archived_at IS NULL AND c.archived_at IS NULL AND (p_only IS NULL OR m.user_id = p_only)
  ), live AS (
    SELECT p.user_id, u.email, p.lab_role, p.client_role
      FROM people p JOIN auth.users u ON u.id = p.user_id
     WHERE nullif(btrim(u.email), '') IS NOT NULL
  ), page AS (
    SELECT DISTINCT l.user_id FROM live l WHERE p_after IS NULL OR l.user_id > p_after ORDER BY 1 LIMIT p_limit
  )
  SELECT l.user_id, l.email, l.lab_role, l.client_role,
         coalesce((SELECT array_agg(f.kind ORDER BY f.kind) FROM admin.notification_pref f WHERE f.user_id = l.user_id AND NOT f.enabled), '{}')
    FROM live l JOIN page ON page.user_id = l.user_id
   ORDER BY l.user_id, l.lab_role NULLS LAST $$;

CREATE OR REPLACE FUNCTION admin.notification_audience_page(p_client_id uuid, p_after uuid DEFAULT NULL, p_limit integer DEFAULT 200)
  RETURNS TABLE (user_id uuid, email text, lab_role text, client_role text, off text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN RAISE EXCEPTION 'A page is 1 to 1000 people' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT * FROM admin.notification_audience_rows(p_client_id, p_after, p_limit, NULL);
END $$;

-- One person, right before their email: held = false (no other row) when p_token does not hold the row for at least
-- one more minute; otherwise the person's rows as the audience has them now (none: no longer in it).
CREATE OR REPLACE FUNCTION admin.notification_outbox_recipient(p_id uuid, p_token uuid, p_client_id uuid, p_user_id uuid)
  RETURNS TABLE (held boolean, user_id uuid, email text, lab_role text, client_role text, off text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM admin.notification_outbox x
                  WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL AND x.claimed_until > now() + interval '1 minute') THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text[];
    RETURN;
  END IF;
  RETURN QUERY SELECT true, a.user_id, a.email, a.lab_role, a.client_role, a.off
                 FROM admin.notification_audience_rows(p_client_id, NULL, 1, p_user_id) a;
END $$;

-- ---------------------------------------------------------------- the results reminder (ASTR3, ASTR4)

-- 0085's body: each due order (new, or announced by nothing yet and not pending) is marked claimed and gets one row by
-- reference, in one statement. Never marked sent here (ASTR3).
CREATE OR REPLACE FUNCTION admin.queue_results_missing() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE n integer;
BEGIN
  WITH due AS (
    SELECT o.id, o.client_id, o.code FROM admin."order" o
     WHERE o.stage = 'acquired' AND o.archived_at IS NULL AND EXISTS (SELECT 1 FROM admin.results_missing_due(o.id))
  ), fresh AS (
    INSERT INTO admin.notification_event (kind, order_id, client_id, reference, claimed_at, sent_at)
    SELECT 'results_missing', d.id, d.client_id, d.code, now(), NULL FROM due d
     WHERE NOT EXISTS (SELECT 1 FROM admin.notification_event e WHERE e.kind = 'results_missing' AND e.order_id = d.id)
    ON CONFLICT (kind, order_id) DO NOTHING
    RETURNING notification_event.order_id
  ), again AS (
    UPDATE admin.notification_event e SET claimed_at = now()
     WHERE e.kind = 'results_missing' AND e.sent_at IS NULL AND e.claimed_at <= now() - interval '15 minutes'
       AND e.order_id IN (SELECT d.id FROM due d)
       AND NOT EXISTS (SELECT 1 FROM admin.notification_outbox x
                        WHERE x.kind = 'results_missing' AND x.order_id = e.order_id AND (x.done_at IS NULL OR x.outcome = 'done'))
    RETURNING e.order_id
  ), queued AS (
    INSERT INTO admin.notification_outbox (kind, order_id, by_reference, event)
    SELECT 'results_missing', d.id, true, jsonb_build_object('kind', 'results_missing', 'orderId', d.id)
      FROM due d
     WHERE d.id IN (SELECT f.order_id FROM fresh f UNION ALL SELECT a.order_id FROM again a)
    RETURNING 1
  )
  SELECT count(*) INTO n FROM queued;
  RETURN n;
END $$;

-- 0085's body (an older Admin's results check), plus: an order whose reminder is pending in the outbox, or was done
-- there, is never claimed again.
CREATE OR REPLACE FUNCTION admin.claim_results_missing()
  RETURNS TABLE (order_id uuid, code text, title text, client_id uuid, client_name text, requested_by uuid, acquired_at timestamptz, days int)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH rule AS (
    SELECT r.days FROM admin.notification_rule r
     WHERE r.kind = 'results_missing' AND (cardinality(r.lab_roles) > 0 OR r.client_admin OR r.requester OR r.client_members)
  ), live AS (
    SELECT o.id, o.code, o.title, o.client_id, c.name AS client_name, o.requested_by,
           (SELECT min(a.created_at) FROM admin.audit_event a
             WHERE a.entity = 'order' AND a.entity_id = o.id AND a.after ->> 'stage' = 'acquired') AS acquired_at
      FROM admin."order" o
      JOIN admin.client c ON c.id = o.client_id
     WHERE o.stage = 'acquired' AND o.archived_at IS NULL AND c.archived_at IS NULL
  ), due AS (
    SELECT q.*, rule.days FROM live q, rule
     WHERE q.acquired_at <= now() - make_interval(days => rule.days)
       AND NOT EXISTS (SELECT 1 FROM admin.notification_event e WHERE e.kind = 'results_missing' AND e.order_id = q.id)
  ), claimed AS (
    INSERT INTO admin.notification_event (kind, order_id, client_id, reference)
    SELECT 'results_missing', d.id, d.client_id, d.code FROM due d
    ON CONFLICT (kind, order_id) DO NOTHING
    RETURNING notification_event.order_id
  ), reclaimed AS (
    UPDATE admin.notification_event e SET claimed_at = now()
     WHERE e.kind = 'results_missing' AND e.sent_at IS NULL AND e.claimed_at <= now() - interval '15 minutes'
       AND e.order_id IN (SELECT q.id FROM live q, rule WHERE q.acquired_at <= now() - make_interval(days => rule.days))
       AND NOT EXISTS (SELECT 1 FROM admin.notification_outbox x
                        WHERE x.kind = 'results_missing' AND x.order_id = e.order_id AND (x.done_at IS NULL OR x.outcome = 'done'))
    RETURNING e.order_id
  )
  SELECT d.id, d.code, d.title, d.client_id, d.client_name, d.requested_by, d.acquired_at, d.days
    FROM due d JOIN claimed k ON k.order_id = d.id
  UNION ALL
  SELECT q.id, q.code, q.title, q.client_id, q.client_name, q.requested_by, q.acquired_at, rule.days
    FROM live q JOIN reclaimed k ON k.order_id = q.id CROSS JOIN rule
   ORDER BY 2 $$;

-- The first reminder the provider accepted marks the order announced (ASTR3).
CREATE OR REPLACE FUNCTION admin.note_results_missing_sent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  UPDATE admin.notification_event e SET sent_at = now()
   WHERE e.kind = 'results_missing' AND e.order_id = NEW.order_id AND e.sent_at IS NULL;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER results_missing_sent AFTER INSERT ON admin.notification_log FOR EACH ROW
  WHEN (NEW.kind = 'results_missing' AND NEW.status = 'sent' AND NEW.outbox_id IS NOT NULL AND NEW.order_id IS NOT NULL)
  EXECUTE FUNCTION admin.note_results_missing_sent();

-- ---------------------------------------------------------------- a withdrawn dataset (ASTR7, ASTR9, ASTR16)

-- 0085's body; the email is queued by reference (the reason is read from the dataset when it is sent).
CREATE OR REPLACE FUNCTION admin.withdraw_dataset(p_dataset_id uuid, p_reason text, p_hide_order_files boolean) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  d admin.dataset;
  v_hidden integer := 0;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'withdrawing a dataset needs a reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_hide_order_files IS NULL THEN
    RAISE EXCEPTION 'Say whether the order''s own files are hidden from the client too' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO d FROM admin.dataset WHERE id = p_dataset_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'dataset % not found', p_dataset_id USING ERRCODE = 'no_data_found';
  END IF;
  IF d.status <> 'released' THEN
    RAISE EXCEPTION 'dataset % is %; only a released dataset can be withdrawn', d.id, d.status
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE admin.dataset SET status = 'withdrawn', archived_at = now(), archived_reason = btrim(p_reason) WHERE id = d.id;
  IF p_hide_order_files THEN
    UPDATE admin.deliverable SET visible_to_client = false
     WHERE order_id = d.order_id AND dataset_id IS NULL AND archived_at IS NULL AND visible_to_client;
    GET DIAGNOSTICS v_hidden = ROW_COUNT;
  END IF;
  RETURN admin.enqueue_notification('dataset_withdrawn', 'dataset_withdrawn:' || d.id::text, d.order_id,
                                    jsonb_build_object('datasetId', d.id, 'filesHidden', v_hidden > 0));
END $$;

-- 0085's body.
CREATE OR REPLACE FUNCTION admin.withdraw_dataset(p_dataset_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.withdraw_dataset(p_dataset_id, p_reason, false);
END $$;

-- ---------------------------------------------------------------- a file shown to the client (ASTR6, ASTR10)

-- The order's open share email takes the file (no worker took it, created less than five minutes ago, fewer than 1000
-- files); otherwise a new one, due in five minutes (admin.take_notification_outbox keeps the hour). One caller at a time
-- per order.
CREATE OR REPLACE FUNCTION admin.queue_files_shared(p_order_id uuid, p_file_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('admin.files_shared:' || p_order_id::text, 0));
  SELECT x.id INTO v_id FROM admin.notification_outbox x
   WHERE x.kind = 'files_shared' AND x.order_id = p_order_id AND x.done_at IS NULL AND x.attempts = 0 AND x.by_reference
     AND x.created_at > now() - interval '5 minutes' AND jsonb_array_length(x.event -> 'fileIds') < 1000
   ORDER BY x.created_at DESC LIMIT 1
   FOR UPDATE;
  IF v_id IS NOT NULL THEN
    UPDATE admin.notification_outbox x SET event = jsonb_set(x.event, '{fileIds}', (x.event -> 'fileIds') || to_jsonb(p_file_id::text))
     WHERE x.id = v_id AND NOT ((x.event -> 'fileIds') ? p_file_id::text);
    RETURN v_id;
  END IF;
  INSERT INTO admin.notification_outbox (kind, order_id, by_reference, due_at, event)
  VALUES ('files_shared', p_order_id, true, now() + interval '5 minutes', jsonb_build_object('kind', 'files_shared', 'fileIds', jsonb_build_array(p_file_id::text)))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION admin.queue_deliverable_shared() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF admin.deliverable_client_visible(NEW) AND (TG_OP = 'INSERT' OR NOT admin.deliverable_client_visible(OLD)) THEN
    PERFORM admin.queue_files_shared(NEW.order_id, NEW.id);
  END IF;
  RETURN NULL;
END $$;
DROP FUNCTION IF EXISTS admin.queue_files_shared(uuid, text);

-- 0085's body, pinned.
CREATE OR REPLACE FUNCTION admin.deliverable_client_visible(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL
                    OR (admin.is_pseudonymised_version(d.dataset_id) AND d.confirmed_at IS NOT NULL
                        AND EXISTS (SELECT 1 FROM admin.dataset v
                                     WHERE v.id = d.dataset_id AND v.status = 'released' AND v.archived_at IS NULL))) $$;

-- ---------------------------------------------------------------- a refused clinical workbook session (ASTR11)

-- The first refusal's mark and its email, in one transaction; the outbox row of the first refusal, NULL after.
CREATE OR REPLACE FUNCTION admin.queue_clinical_sync_refused(p_client_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; announced boolean; v_id uuid;
BEGIN
  c := admin.sync_client(p_client_id);
  SELECT refused_since IS NOT NULL INTO announced FROM admin.client_clinical_sync WHERE client_id = c.id;
  IF coalesce(announced, false) THEN RETURN NULL; END IF;
  INSERT INTO admin.client_clinical_sync AS x (client_id, refused_since) VALUES (c.id, now())
  ON CONFLICT (client_id) DO UPDATE SET refused_since = now();
  INSERT INTO admin.notification_outbox (kind, by_reference, event)
  VALUES ('clinical_workbook_changed', true, jsonb_build_object('kind', 'clinical_workbook_changed', 'clientId', c.id))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- 0085's signature, called by an older Admin, which sends the email itself when it reads true: the email is queued
-- here, and the answer is always false.
CREATE OR REPLACE FUNCTION admin.note_clinical_sync_refused(p_client_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.queue_clinical_sync_refused(p_client_id);
  RETURN false;
END $$;

-- ---------------------------------------------------------------- the events' own functions (ASTR1)

-- admin.release_dataset (0059), then its email.
CREATE OR REPLACE FUNCTION admin.release_dataset_notify(p_dataset_id uuid, p_companion_path text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE d admin.dataset;
BEGIN
  PERFORM admin.release_dataset(p_dataset_id, p_companion_path);
  SELECT * INTO STRICT d FROM admin.dataset WHERE id = p_dataset_id;
  RETURN admin.enqueue_notification('dataset_released', 'dataset_released:' || d.id::text, d.order_id, jsonb_build_object('datasetId', d.id));
END $$;

-- admin.request_order (0019), then the lab's email. {orderId, outbox}.
CREATE OR REPLACE FUNCTION admin.request_order_notify(p_client_id uuid, p_panel_id uuid, p_title text, p_matrix text, p_expected_samples integer,
                                                      p_billing_ref text, p_notes text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_order uuid;
BEGIN
  v_order := admin.request_order(p_client_id, p_panel_id, p_title, p_matrix, p_expected_samples, p_billing_ref, p_notes);
  RETURN jsonb_build_object('orderId', v_order,
                            'outbox', admin.enqueue_notification('order_requested', 'order_requested:' || v_order::text, v_order, '{}'::jsonb));
END $$;

-- admin.accept_order / admin.decline_order (0019), then the requester's email.
CREATE OR REPLACE FUNCTION admin.accept_order_notify(p_order_id uuid, p_panel_id uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.accept_order(p_order_id, p_panel_id);
  RETURN admin.enqueue_notification('request_answered', 'request_answered:' || p_order_id::text, p_order_id, '{}'::jsonb);
END $$;
CREATE OR REPLACE FUNCTION admin.decline_order_notify(p_order_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM admin.decline_order(p_order_id, p_reason);
  RETURN admin.enqueue_notification('request_answered', 'request_answered:' || p_order_id::text, p_order_id, '{}'::jsonb);
END $$;

-- admin.submit_access_request (0020), then the lab's email with the request's id only. {reference, outbox}.
CREATE OR REPLACE FUNCTION admin.submit_access_request_notify(p_full_name text, p_email text, p_organisation text, p_kind text, p_message text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_reference text; v_id uuid;
BEGIN
  v_reference := admin.submit_access_request(p_full_name, p_email, p_organisation, p_kind, p_message);
  SELECT r.id INTO STRICT v_id FROM admin.access_request r WHERE admin.access_request_reference(r.number) = v_reference;
  RETURN jsonb_build_object('reference', v_reference,
                            'outbox', admin.enqueue_notification('access_requested', 'access_requested:' || v_id::text, NULL, jsonb_build_object('requestId', v_id)));
END $$;

-- admin.receive_shipment (0019), then "Shipment received" and, when it did not arrive intact, "Gate failed" (the
-- recorder owns the step). {shipmentId, outbox: [ids]}.
CREATE OR REPLACE FUNCTION admin.receive_shipment_notify(p_order_id uuid, p_carrier text, p_tracking_number text, p_condition text,
                                                         p_box_count integer, p_notes text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE s admin.shipment; v_sid uuid; v_ids uuid[];
BEGIN
  v_sid := admin.receive_shipment(p_order_id, p_carrier, p_tracking_number, p_condition, p_box_count, p_notes);
  SELECT * INTO STRICT s FROM admin.shipment WHERE id = v_sid;
  v_ids := ARRAY[admin.enqueue_notification('shipment_received', 'shipment_received:' || s.id::text, s.order_id, jsonb_build_object('shipmentId', s.id))];
  IF s.condition IS DISTINCT FROM 'ok' THEN
    v_ids := v_ids || admin.enqueue_notification('gate_failed', 'gate_failed:' || s.id::text, s.order_id, jsonb_build_object('shipmentId', s.id));
  END IF;
  RETURN jsonb_build_object('shipmentId', s.id, 'outbox', to_jsonb(v_ids));
END $$;

-- admin.confirm_shipment_receipt (0032), then the client's email when tubes are missing or not intact (the counts; the
-- lab's note is read when it is sent). Its counts, plus outbox (or null).
CREATE OR REPLACE FUNCTION admin.confirm_shipment_receipt_notify(p_shipment_id uuid, p_note text, p_storage_temperature text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v jsonb; s admin.shipment; v_id uuid;
BEGIN
  v := admin.confirm_shipment_receipt(p_shipment_id, p_note, p_storage_temperature);
  IF (v ->> 'missing')::integer > 0 OR (v ->> 'damaged')::integer > 0 THEN
    SELECT * INTO STRICT s FROM admin.shipment WHERE id = p_shipment_id;
    v_id := admin.enqueue_notification('shipment_received', 'shipment_receipt:' || s.id::text, s.order_id,
      jsonb_build_object('shipmentId', s.id, 'receipt', jsonb_build_object('expected', (v ->> 'expected')::integer,
        'checkedIn', (v ->> 'checked_in')::integer, 'missing', (v ->> 'missing')::integer, 'notIntact', (v ->> 'damaged')::integer)));
  END IF;
  RETURN v || jsonb_build_object('outbox', v_id);
END $$;

-- ---------------------------------------------------------------- the log's reference (ASTR13)

-- 0077's body, plus: the reference without addresses, and a clinical row's reference is its client id.
CREATE OR REPLACE FUNCTION admin.notification_log_clean_text() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  NEW.subject := admin.notification_text_clean(NEW.subject, 300);
  NEW.error := admin.notification_text_clean(NEW.error, 1000);
  NEW.reference := CASE WHEN NEW.kind = 'clinical_workbook_changed' AND NEW.client_id IS NOT NULL THEN NEW.client_id::text
                        ELSE admin.notification_text_clean(NEW.reference, 40) END;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.notification_log_clean_text() FROM PUBLIC, anon, authenticated, service_role;

-- The rows already logged, the same way, once (the append-only guard is off for this statement only, in one DO block).
DO $do$
BEGIN
  ALTER TABLE admin.notification_log DISABLE TRIGGER refuse_change;
  UPDATE admin.notification_log l
     SET reference = CASE WHEN l.kind = 'clinical_workbook_changed' AND l.client_id IS NOT NULL THEN l.client_id::text
                          ELSE admin.notification_text_clean(l.reference, 40) END
   WHERE l.reference IS DISTINCT FROM CASE WHEN l.kind = 'clinical_workbook_changed' AND l.client_id IS NOT NULL THEN l.client_id::text
                                           ELSE admin.notification_text_clean(l.reference, 40) END;
  ALTER TABLE admin.notification_log ENABLE TRIGGER refuse_change;
END $do$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.enqueue_notification(text, text, uuid, jsonb, timestamptz), admin.results_missing_due(uuid),
  admin.notification_outbox_event(admin.notification_outbox), admin.take_notification_outbox(uuid), admin.close_notification_outbox(uuid, uuid, text),
  admin.expire_notification_outbox(integer), admin.notification_audience_rows(uuid, uuid, integer, uuid), admin.notification_audience_page(uuid, uuid, integer),
  admin.notification_outbox_recipient(uuid, uuid, uuid, uuid), admin.note_results_missing_sent(), admin.queue_files_shared(uuid, uuid),
  admin.queue_clinical_sync_refused(uuid), admin.release_dataset_notify(uuid, text), admin.request_order_notify(uuid, uuid, text, text, integer, text, text),
  admin.accept_order_notify(uuid, uuid), admin.decline_order_notify(uuid, text), admin.submit_access_request_notify(text, text, text, text, text),
  admin.receive_shipment_notify(uuid, text, text, text, integer, text), admin.confirm_shipment_receipt_notify(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.take_notification_outbox(uuid), admin.close_notification_outbox(uuid, uuid, text), admin.expire_notification_outbox(integer),
  admin.notification_audience_page(uuid, uuid, integer), admin.notification_outbox_recipient(uuid, uuid, uuid, uuid), admin.queue_clinical_sync_refused(uuid),
  admin.submit_access_request_notify(text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION admin.release_dataset_notify(uuid, text), admin.request_order_notify(uuid, uuid, text, text, integer, text, text),
  admin.accept_order_notify(uuid, uuid), admin.decline_order_notify(uuid, text), admin.receive_shipment_notify(uuid, text, text, text, integer, text),
  admin.confirm_shipment_receipt_notify(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
