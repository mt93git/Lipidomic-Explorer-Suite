-- The outbox's review, round 2, completed (campaign "sample sync risks", batch W4a, 2026-12-09). 0087 was committed when
-- an earlier run of this round was cut, and an existing migration is never edited, so what that run left unfinished is
-- here; 0087 and this file are one change (the coordinator renumbers at merge, and the deploy applies 0085-0088
-- together, in one transaction). Recreated from 0087's bodies, with SECURITY DEFINER, grants and search_path
-- pg_catalog, admin, pg_temp. Every UPDATE has a WHERE clause (0052). No role, membership, CURRENT_USER, SESSION_USER or
-- SET ROLE is touched.
--
-- 1. ASTR17. 0087's admin.take_notification_outbox answered the row's logical identity (idem_key) by changing 0086's
--    return type, so 0086 could no longer be applied again after it. The row with its identity is
--    admin.take_notification_outbox_row (0087's body); admin.take_notification_outbox has 0086's columns again, for a
--    0086 Admin running during the deploy.
-- 2. ASTR19. admin.close_notification_outbox (0087's body): only a release or withdrawal email (never given up) waits
--    at most an hour between attempts; every other row keeps 0086's wait (15 minutes times the attempts).
-- 3. ASTR16. 0087 put pg_temp last in every admin function's path. The digest of the code the Atlas reads (0077,
--    ASTR14, admin.atlas_export_definition) included each path, so applying a migration again after 0087 moved the
--    Atlas revision. The digest ignores pg_temp at the end of a path (it never changes what a function reads); the
--    digest kept with the revision is refreshed, the revision does not move.
--
-- Rollback (by hand, as the migration owner, in one transaction, after the Admin has been deployed back to 0087's
-- version; then NOTIFY pgrst):
--   DROP FUNCTION IF EXISTS admin.take_notification_outbox(uuid), admin.take_notification_outbox_row(uuid);
--   -- Then 0087's take_notification_outbox and close_notification_outbox (and its grants), and 0077's
--   -- atlas_export_definition (then UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton).

-- ---------------------------------------------------------------- taking a row (ASTR17)

-- 0087's admin.take_notification_outbox body, under its own name: plus idem_key, the row's logical identity. An
-- exhausted row is admin.notification_outbox_exhausted's (ASTR3, ASTR19); a share email waits an hour after the order's
-- last one delivered (ASTR10); done_users are the people already sent or skipped for this row, and already sent for an
-- earlier row of the same results reminder (ASTR17).
CREATE OR REPLACE FUNCTION admin.take_notification_outbox_row(p_id uuid DEFAULT NULL)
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

-- 0086's signature and columns, for a 0086 Admin still running during the deploy: the same row, without its identity.
DROP FUNCTION IF EXISTS admin.take_notification_outbox(uuid);
CREATE FUNCTION admin.take_notification_outbox(p_id uuid DEFAULT NULL)
  RETURNS TABLE (id uuid, kind text, event jsonb, attempts integer, claim_token uuid, claimed_until timestamptz, done_users uuid[])
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT t.id, t.kind, t.event, t.attempts, t.claim_token, t.claimed_until, t.done_users FROM admin.take_notification_outbox_row(p_id) t $$;

-- ---------------------------------------------------------------- closing a row (ASTR19)

-- 0087's body, plus: the wait between attempts is capped at an hour for a release or withdrawal email only.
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
    UPDATE admin.notification_outbox x SET claimed_until = now() + CASE WHEN admin.notification_outbox_mandatory(r.kind) THEN least(r.attempts, 4) ELSE r.attempts END * interval '15 minutes'
     WHERE x.id = r.id;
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

-- ---------------------------------------------------------------- the Atlas digest (ASTR16, 0077's ASTR14)

-- 0077's body, with pg_temp at the end of a path left out of the digest.
CREATE OR REPLACE FUNCTION admin.atlas_export_definition() RETURNS text
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH RECURSIVE used(fn) AS (
    SELECT 'admin.atlas_expectations()'::regprocedure::oid
    UNION
    SELECT p.oid
      FROM used u
      JOIN pg_proc q ON q.oid = u.fn
      CROSS JOIN LATERAL regexp_matches(q.prosrc, '([a-z_][a-z_0-9]*)\s*\(', 'g') AS m(name)
      JOIN pg_proc p ON p.pronamespace = 'admin'::regnamespace AND p.proname = m.name[1]
  )
  SELECT md5(string_agg(p.oid::regprocedure::text || E'\n' || p.prosrc || E'\n' || replace(coalesce(array_to_string(p.proconfig, ','), ''), ', pg_temp', ''),
                        E'\n--\n' ORDER BY p.oid::regprocedure::text))
    FROM used JOIN pg_proc p ON p.oid = used.fn $$;
REVOKE EXECUTE ON FUNCTION admin.atlas_export_definition() FROM PUBLIC, anon, authenticated, service_role;
UPDATE admin.atlas_registry_revision SET export_definition = export_definition WHERE singleton;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.take_notification_outbox(uuid), admin.take_notification_outbox_row(uuid), admin.close_notification_outbox(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.take_notification_outbox(uuid), admin.take_notification_outbox_row(uuid), admin.close_notification_outbox(uuid, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
