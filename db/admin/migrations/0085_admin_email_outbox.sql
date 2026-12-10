-- The Admin's emails survive a restart (campaign "sample sync risks", batch W4a, 2026-12-09). On top of 0077; 0001-0077
-- are never edited. Every function replaced here is recreated from its latest body (named in its section); CREATE OR
-- REPLACE keeps its owner and grants, and the attributes are written again as they were (SECURITY DEFINER,
-- search_path). Every UPDATE has a WHERE clause (0052). Running it twice is harmless (IF NOT EXISTS, OR REPLACE). Existing admin.notification_log rows are history: none is
-- rewritten (the new column is added without a default).
--
-- 1. Risk 9, the outbox. Until now the app sent an event's emails with after() in the same process and wrote
--    notification_log at the end: a restart (every deploy) lost the email and its row. admin.notification_outbox holds
--    one pending row per event, written before anything is sent: in the same transaction as the event where this
--    migration owns the event's write (a withdrawn dataset, a file shown to the client, the results check, a refused
--    clinical workbook session), otherwise by the app right after the event's RPC (admin.queue_notification, service
--    role). A worker (the app: right after the request, and the server's timer through POST
--    /api/cron/notification-outbox) takes one row at a time with admin.claim_notification_outbox (a 15-minute
--    reservation, FOR UPDATE SKIP LOCKED: two workers never hold the same row), sends to each recipient with the
--    provider's idempotency key "<outbox id>:<user id>", writes each recipient's notification_log row (with outbox_id)
--    right after its send, and ends with admin.finish_notification_outbox: done, or retried later (backoff, at most 6
--    attempts) while a send failed. A row whose reservation expired (the worker stopped) is taken again; the recipients
--    already logged sent or skipped are not emailed again, and a provider success whose log row was not written is sent
--    again with the same key, which the provider answers without sending (it keeps a key 24 hours: a row first taken
--    more than 23 hours ago is given up, never resent). A unique index keeps one sent or skipped row per outbox row and
--    recipient. No address is stored in the outbox (recipients are user ids, read at send time); the event's own text
--    (a reason, file titles) is cleared once the row is done, given up or expired. notification_log keeps W3's rules
--    (0077's clean_text trigger, pseudonymised after 12 months).
-- 2. Review of W1-B, round 1. ASTR2: the results check queues one outbox row per due order (admin.queue_results_missing,
--    marking the order announced in the same statement), so each order is claimed right before its send, with its own
--    key per recipient. ASTR4: an expired 0040 claim is taken again only under the same acquired_at and rule.days
--    predicate as a new one (admin.claim_results_missing, 0040's body, for an Admin still running the old code, and
--    admin.queue_results_missing).
-- 3. Risk 24. admin.withdraw_dataset(p_dataset_id, p_reason, p_hide_order_files): 0007's body, plus the choice to hide
--    the order's own files (deliverables not joined to a dataset) and a "dataset_withdrawn" email with the reason, queued
--    in the same transaction. The two-argument function (an older Admin) calls it with false.
-- 4. F12. A file the client can now see (added visible, shown later, or a version file confirmed) queues a
--    "files_shared" email for its order (trigger on admin.deliverable, same transaction): files shown within 5 minutes of
--    the first go in one email, and an order gets at most one such email an hour (a later file waits for the hour).
-- 5. The kinds: dataset_withdrawn and files_shared in the kind CHECKs of notification_pref, notification_log,
--    notification_rule and the outbox, in set_my_notification_pref (0045's body), and two matrix rows copied from
--    dataset_released's row (the same audience as the release email; the lab can change them).
-- 6. The clinical sync's "session refused" email: admin.note_clinical_sync_refused (0047's body) queues it in the same
--    transaction as its "first" mark, so the mark counts only once the email is queued.
--
-- Rollback (by hand, as the migration owner, in one transaction, after the Admin has been deployed back to a version
-- without W4a). Pending outbox rows are not sent by the old code. Then NOTIFY pgrst.
--   DROP TRIGGER IF EXISTS queue_files_shared ON admin.deliverable;
--   DROP FUNCTION IF EXISTS admin.queue_deliverable_shared(), admin.queue_files_shared(uuid, text), admin.deliverable_client_visible(admin.deliverable),
--     admin.queue_notification(jsonb), admin.claim_notification_outbox(uuid), admin.finish_notification_outbox(uuid, uuid, boolean),
--     admin.queue_results_missing(), admin.withdraw_dataset(uuid, text, boolean);
--   -- withdraw_dataset(uuid, text): 0007's body; note_clinical_sync_refused(uuid): 0047's body; claim_results_missing(): 0040's body;
--   -- set_my_notification_pref(text, boolean): 0045's body (CREATE OR REPLACE each; grants are kept).
--   DROP INDEX IF EXISTS admin.notification_log_outbox_final;
--   ALTER TABLE admin.notification_log DROP COLUMN outbox_id;         -- only if no row has one: else keep it
--   -- Only once no row of the new kinds exists in notification_pref and notification_log (else keep the wider CHECKs):
--   DELETE FROM admin.notification_rule WHERE kind IN ('dataset_withdrawn', 'files_shared');  -- refuse_delete: disable it for this statement
--   -- the kind CHECKs of notification_pref, notification_log and notification_rule: 0045's and 0069's lists.
--   -- admin.notification_outbox stays (refuse_delete); nothing reads it after the rollback.

-- ---------------------------------------------------------------- 5. the kinds

ALTER TABLE admin.notification_pref DROP CONSTRAINT IF EXISTS notification_pref_kind_check;
ALTER TABLE admin.notification_pref ADD CONSTRAINT notification_pref_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed',
                  'dataset_withdrawn', 'files_shared'));
ALTER TABLE admin.notification_log DROP CONSTRAINT IF EXISTS notification_log_kind_check;
ALTER TABLE admin.notification_log ADD CONSTRAINT notification_log_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested', 'invitation', 'activation',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed', 'access_declined',
                  'dataset_withdrawn', 'files_shared'));
ALTER TABLE admin.notification_rule DROP CONSTRAINT IF EXISTS notification_rule_kind_check;
ALTER TABLE admin.notification_rule ADD CONSTRAINT notification_rule_kind_check
  CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                  'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed',
                  'dataset_withdrawn', 'files_shared'));

-- The release email's audience, as the lab set it, for the two new client-facing rows.
INSERT INTO admin.notification_rule (kind, lab_roles, step_owner, client_admin, requester, client_members, days)
SELECT k.kind, r.lab_roles, false, r.client_admin, r.requester, r.client_members, NULL
  FROM admin.notification_rule r CROSS JOIN (VALUES ('dataset_withdrawn'), ('files_shared')) AS k(kind)
 WHERE r.kind = 'dataset_released'
ON CONFLICT (kind) DO NOTHING;

-- 0045's body, with the two new kinds.
CREATE OR REPLACE FUNCTION admin.set_my_notification_pref(p_kind text, p_enabled boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to change your email notifications' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                                      'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing', 'clinical_workbook_changed',
                                      'dataset_withdrawn', 'files_shared') THEN
    RAISE EXCEPTION 'Unknown kind of email notification' USING ERRCODE = '22023';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'Say whether this email notification is on or off' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.notification_pref AS f (user_id, kind, enabled) VALUES (auth.uid(), p_kind, p_enabled)
  ON CONFLICT (user_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled WHERE f.enabled IS DISTINCT FROM EXCLUDED.enabled;
END $$;

-- ---------------------------------------------------------------- 1. the outbox (risk 9)

CREATE TABLE IF NOT EXISTS admin.notification_outbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  kind             text NOT NULL CHECK (kind IN ('request_answered', 'dataset_released', 'order_requested', 'access_requested',
                                                 'shipment_received', 'gate_failed', 'batch_acquired', 'results_missing',
                                                 'clinical_workbook_changed', 'dataset_withdrawn', 'files_shared')),
  -- The event as the app's email builder reads it (src/lib/notifications.ts NotificationEvent); NULL once finished.
  event            jsonb CHECK (event IS NULL OR (jsonb_typeof(event) = 'object' AND event ->> 'kind' = kind AND octet_length(event::text) <= 65536)),
  -- The order an email is about, for the rows this database writes (files_shared groups by it).
  order_id         uuid REFERENCES admin."order",
  due_at           timestamptz NOT NULL DEFAULT now(),
  attempts         int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  first_claimed_at timestamptz,
  claimed_until    timestamptz,
  claim_token      uuid,
  done_at          timestamptz,
  outcome          text CHECK (outcome IN ('done', 'gave_up', 'expired')),
  CHECK ((done_at IS NULL) = (outcome IS NULL)),
  CHECK ((done_at IS NULL) = (event IS NOT NULL)),
  CHECK ((attempts = 0) = (first_claimed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS notification_outbox_pending ON admin.notification_outbox (due_at, created_at, id) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS notification_outbox_order ON admin.notification_outbox (order_id, kind) WHERE order_id IS NOT NULL;

CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.notification_outbox FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.notification_outbox FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
-- No zz_audit: the audit trail would keep the event's text, which the outbox clears once the row is finished.

ALTER TABLE admin.notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.notification_outbox FROM PUBLIC, anon, authenticated, service_role;

-- Each recipient's row says which outbox row it was sent for; at most one sent or skipped row per outbox row and person.
ALTER TABLE admin.notification_log ADD COLUMN IF NOT EXISTS outbox_id uuid REFERENCES admin.notification_outbox;
CREATE UNIQUE INDEX IF NOT EXISTS notification_log_outbox_final ON admin.notification_log (outbox_id, user_id)
  WHERE outbox_id IS NOT NULL AND status IN ('sent', 'skipped');

-- An event the app queues itself, right after its RPC (service role).
CREATE OR REPLACE FUNCTION admin.queue_notification(p_event jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE v_id uuid;
BEGIN
  IF p_event IS NULL OR jsonb_typeof(p_event) <> 'object' OR octet_length(p_event::text) > 65536 THEN
    RAISE EXCEPTION 'An email event is a JSON object of 64 kB at most' USING ERRCODE = '22023';
  END IF;
  INSERT INTO admin.notification_outbox (kind, event) VALUES (p_event ->> 'kind', p_event) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- One pending row, reserved for 15 minutes (p_id: that row only, when it is due and free). Rows past their last
-- attempt, or first taken more than 23 hours ago (the provider keeps an idempotency key 24 hours), are given up first.
-- done_users: the recipients already logged sent or skipped for the row.
CREATE OR REPLACE FUNCTION admin.claim_notification_outbox(p_id uuid DEFAULT NULL)
  RETURNS TABLE (id uuid, kind text, event jsonb, attempts int, claim_token uuid, done_users uuid[])
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
#variable_conflict use_column
DECLARE v_id uuid;
BEGIN
  UPDATE admin.notification_outbox x
     SET done_at = now(), outcome = CASE WHEN x.attempts >= 6 THEN 'gave_up' ELSE 'expired' END, event = NULL, claimed_until = NULL
   WHERE x.done_at IS NULL AND x.claimed_until <= now()
     AND (x.attempts >= 6 OR x.first_claimed_at <= now() - interval '23 hours');
  SELECT x.id INTO v_id FROM admin.notification_outbox x
   WHERE x.done_at IS NULL AND x.due_at <= now() AND (x.claimed_until IS NULL OR x.claimed_until <= now())
     AND (p_id IS NULL OR x.id = p_id)
   ORDER BY x.due_at, x.created_at, x.id
   LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  UPDATE admin.notification_outbox x
     SET attempts = x.attempts + 1, claimed_until = now() + interval '15 minutes', claim_token = gen_random_uuid(),
         first_claimed_at = coalesce(x.first_claimed_at, now())
   WHERE x.id = v_id
  RETURNING x.id, x.kind, x.event, x.attempts, x.claim_token,
            ARRAY(SELECT l.user_id FROM admin.notification_log l
                   WHERE l.outbox_id = x.id AND l.status IN ('sent', 'skipped') AND l.user_id IS NOT NULL ORDER BY l.user_id);
END $$;

-- The worker is done with its reservation: done (every recipient sent or skipped, or nobody to email), or tried again
-- later (15 minutes times the attempts so far; after the sixth attempt it is given up). Only the holder of the
-- reservation (p_token) finishes it; false otherwise.
CREATE OR REPLACE FUNCTION admin.finish_notification_outbox(p_id uuid, p_token uuid, p_done boolean) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF p_done IS NULL THEN RAISE EXCEPTION 'Say whether the row is done' USING ERRCODE = '22023'; END IF;
  UPDATE admin.notification_outbox x
     SET done_at = CASE WHEN p_done OR x.attempts >= 6 THEN now() END,
         outcome = CASE WHEN p_done THEN 'done' WHEN x.attempts >= 6 THEN 'gave_up' END,
         event = CASE WHEN p_done OR x.attempts >= 6 THEN NULL ELSE x.event END,
         claimed_until = CASE WHEN p_done OR x.attempts >= 6 THEN NULL ELSE now() + x.attempts * interval '15 minutes' END
   WHERE x.id = p_id AND x.claim_token = p_token AND x.done_at IS NULL;
  RETURN FOUND;
END $$;

-- ---------------------------------------------------------------- 2. the results check (ASTR2, ASTR4)

-- 0040's body; ASTR4: an expired unsent claim is handed out again only while it is still due under the current rule
-- (acquired at least rule.days days ago), like a new one.
CREATE OR REPLACE FUNCTION admin.claim_results_missing()
  RETURNS TABLE (order_id uuid, code text, title text, client_id uuid, client_name text, requested_by uuid, acquired_at timestamptz, days int)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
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
    RETURNING e.order_id
  )
  SELECT d.id, d.code, d.title, d.client_id, d.client_name, d.requested_by, d.acquired_at, d.days
    FROM due d JOIN claimed k ON k.order_id = d.id
  UNION ALL
  SELECT q.id, q.code, q.title, q.client_id, q.client_name, q.requested_by, q.acquired_at, rule.days
    FROM live q JOIN reclaimed k ON k.order_id = q.id CROSS JOIN rule
   ORDER BY 2 $$;

-- The results check of this Admin: each due order (a new one, or a 0040 claim that an older Admin left unsent and whose
-- lease ran out, under the same predicate) is marked announced and gets one outbox row, in one statement; a concurrent
-- call queues each order at most once. Nothing while every audience of results_missing is off. Returns how many.
CREATE OR REPLACE FUNCTION admin.queue_results_missing() RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE n integer;
BEGIN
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
    SELECT q.*, rule.days FROM live q, rule WHERE q.acquired_at <= now() - make_interval(days => rule.days)
  ), fresh AS (
    INSERT INTO admin.notification_event (kind, order_id, client_id, reference, claimed_at, sent_at)
    SELECT 'results_missing', d.id, d.client_id, d.code, now(), now() FROM due d
     WHERE NOT EXISTS (SELECT 1 FROM admin.notification_event e WHERE e.kind = 'results_missing' AND e.order_id = d.id)
    ON CONFLICT (kind, order_id) DO NOTHING
    RETURNING notification_event.order_id
  ), legacy AS (
    UPDATE admin.notification_event e SET claimed_at = now(), sent_at = now()
     WHERE e.kind = 'results_missing' AND e.sent_at IS NULL AND e.claimed_at <= now() - interval '15 minutes'
       AND e.order_id IN (SELECT d.id FROM due d)
    RETURNING e.order_id
  ), queued AS (
    INSERT INTO admin.notification_outbox (kind, order_id, event)
    SELECT 'results_missing', d.id,
           jsonb_build_object('kind', 'results_missing', 'orderId', d.id, 'code', d.code, 'title', d.title, 'clientId', d.client_id,
                              'clientName', d.client_name, 'requestedBy', d.requested_by, 'days', d.days, 'acquiredAt', d.acquired_at)
      FROM due d
     WHERE d.id IN (SELECT f.order_id FROM fresh f UNION ALL SELECT l.order_id FROM legacy l)
    RETURNING 1
  )
  SELECT count(*) INTO n FROM queued;
  RETURN n;
END $$;

-- ---------------------------------------------------------------- 3. a withdrawn dataset (risk 24)

-- 0007's body, plus: p_hide_order_files hides the order's own visible files (those not joined to a dataset), and the
-- "dataset_withdrawn" email with the reason is queued. Returns the outbox row.
CREATE OR REPLACE FUNCTION admin.withdraw_dataset(p_dataset_id uuid, p_reason text, p_hide_order_files boolean) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  d admin.dataset;
  o admin."order";
  v_client text;
  v_hidden integer := 0;
  v_id uuid;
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
  SELECT * INTO o FROM admin."order" WHERE id = d.order_id;
  SELECT c.name INTO v_client FROM admin.client c WHERE c.id = d.client_id;
  INSERT INTO admin.notification_outbox (kind, order_id, event)
  VALUES ('dataset_withdrawn', d.order_id,
          jsonb_build_object('kind', 'dataset_withdrawn', 'datasetId', d.id, 'orderId', d.order_id, 'code', o.code, 'clientId', d.client_id,
                             'clientName', v_client, 'requestedBy', o.requested_by, 'version', d.version, 'reason', btrim(p_reason),
                             'filesHidden', v_hidden > 0))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- An Admin that does not know the choice keeps the order's files as they are (and its client gets the email).
CREATE OR REPLACE FUNCTION admin.withdraw_dataset(p_dataset_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  PERFORM admin.withdraw_dataset(p_dataset_id, p_reason, false);
END $$;

-- ---------------------------------------------------------------- 4. a file shown to the client (F12)

-- Whether the client's members can see the file: admin.client_sees_deliverable (0062) without the reader's membership.
CREATE OR REPLACE FUNCTION admin.deliverable_client_visible(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL
                    OR (admin.is_pseudonymised_version(d.dataset_id) AND d.confirmed_at IS NOT NULL
                        AND EXISTS (SELECT 1 FROM admin.dataset v
                                     WHERE v.id = d.dataset_id AND v.status = 'released' AND v.archived_at IS NULL))) $$;

-- The order's pending share email takes the file (while no worker took it yet); otherwise a new one, due 5 minutes from
-- now and at least an hour after the order's previous one. One caller at a time per order.
CREATE OR REPLACE FUNCTION admin.queue_files_shared(p_order_id uuid, p_title text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE v_id uuid; v_last timestamptz; o admin."order"; v_client text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('admin.files_shared:' || p_order_id::text, 0));
  SELECT x.id INTO v_id FROM admin.notification_outbox x
   WHERE x.kind = 'files_shared' AND x.order_id = p_order_id AND x.done_at IS NULL AND x.attempts = 0
   ORDER BY x.due_at DESC LIMIT 1
   FOR UPDATE;
  IF v_id IS NOT NULL THEN
    UPDATE admin.notification_outbox x
       SET event = x.event || jsonb_build_object('count', (x.event ->> 'count')::int + 1,
                                                 'files', CASE WHEN jsonb_array_length(x.event -> 'files') < 20
                                                               THEN (x.event -> 'files') || jsonb_build_array(p_title) ELSE x.event -> 'files' END)
     WHERE x.id = v_id;
    RETURN v_id;
  END IF;
  SELECT max(x.due_at) INTO v_last FROM admin.notification_outbox x WHERE x.kind = 'files_shared' AND x.order_id = p_order_id;
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
  SELECT c.name INTO v_client FROM admin.client c WHERE c.id = o.client_id;
  INSERT INTO admin.notification_outbox (kind, order_id, due_at, event)
  VALUES ('files_shared', o.id, greatest(now() + interval '5 minutes', v_last + interval '1 hour'),
          jsonb_build_object('kind', 'files_shared', 'orderId', o.id, 'code', o.code, 'title', o.title, 'clientId', o.client_id,
                             'clientName', v_client, 'requestedBy', o.requested_by, 'files', jsonb_build_array(p_title), 'count', 1))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION admin.queue_deliverable_shared() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF admin.deliverable_client_visible(NEW) AND (TG_OP = 'INSERT' OR NOT admin.deliverable_client_visible(OLD)) THEN
    PERFORM admin.queue_files_shared(NEW.order_id, NEW.title);
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER queue_files_shared AFTER INSERT OR UPDATE OF visible_to_client, confirmed_at ON admin.deliverable
  FOR EACH ROW EXECUTE FUNCTION admin.queue_deliverable_shared();

-- ---------------------------------------------------------------- 6. a refused clinical workbook session

-- 0047's body, plus: the first refusal queues the lab's email in the same transaction as its mark.
CREATE OR REPLACE FUNCTION admin.note_clinical_sync_refused(p_client_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE c admin.client; announced boolean;
BEGIN
  c := admin.sync_client(p_client_id);
  SELECT refused_since IS NOT NULL INTO announced FROM admin.client_clinical_sync WHERE client_id = c.id;
  IF coalesce(announced, false) THEN RETURN false; END IF;
  INSERT INTO admin.client_clinical_sync AS x (client_id, refused_since) VALUES (c.id, now())
  ON CONFLICT (client_id) DO UPDATE SET refused_since = now();
  INSERT INTO admin.notification_outbox (kind, event)
  VALUES ('clinical_workbook_changed', jsonb_build_object('kind', 'clinical_workbook_changed', 'orderId', NULL, 'code', c.name, 'clientId', c.id,
                                                          'clientName', c.name, 'sync', 'session_refused'));
  RETURN true;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.queue_notification(jsonb), admin.claim_notification_outbox(uuid), admin.finish_notification_outbox(uuid, uuid, boolean),
  admin.queue_results_missing(), admin.withdraw_dataset(uuid, text, boolean), admin.deliverable_client_visible(admin.deliverable),
  admin.queue_files_shared(uuid, text), admin.queue_deliverable_shared() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.queue_notification(jsonb), admin.claim_notification_outbox(uuid), admin.finish_notification_outbox(uuid, uuid, boolean),
  admin.queue_results_missing() TO service_role;
GRANT EXECUTE ON FUNCTION admin.withdraw_dataset(uuid, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
