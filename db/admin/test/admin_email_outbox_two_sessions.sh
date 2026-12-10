#!/usr/bin/env bash
# Two-session checks of 0085, 0086 and 0087 (the Admin's email outbox) against a temporary local PostgreSQL. PGlite has one session, so
# these cannot run in the vitest suite (admin_email_outbox.test.js covers the same rules one session at a time). Run by
# hand:
#
#   bash db/admin/test/admin_email_outbox_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 17 or later) on PATH. The cluster lives in a new temporary
# folder, listens only on a Unix socket inside it, holds synthetic data only and is removed at the end. Same pattern as
# lipids_path_two_sessions.sh. Exit status 1 if any scenario fails.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/outbox-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54332 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54332 PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
OP=00000000-0000-4000-8000-000000000003
CL=00000000-0000-4000-8000-000000000100
O1=00000000-0000-4000-8000-000000000301
O2=00000000-0000-4000-8000-000000000302
as_user() { echo "SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$1', false) IS NULL AS as_user;"; }
as_service() { echo "SET ROLE service_role; SELECT set_config('request.jwt.claim.sub', '', false) IS NULL AS as_service;"; }

sql -f "$here/auth_stub.sql" >/dev/null
sql -f "$here/pilot_stub.sql" >/dev/null
sql -f "$here/storage_stub.sql" >/dev/null
# 0087 (ASTR20, round 2): the migrations before the outbox's run one by one as the superuser; the data is loaded on that
# schema; then the outbox's migrations (0085 on, renumbered at merge) run as staging and production run them: together,
# in one transaction, inside frontends/deploy/lab-autodeploy/autodeploy.sh's pg_temp.lab_migrations wrapper, as a
# migration owner that is not a superuser and owns the admin schema (admin_owner here).
round=()
for f in "$migrations"/*.sql; do
  n=$(basename "$f"); n=${n%%_*}
  if [ "$n" -ge 78 ]; then round+=("$f"); else sql --single-transaction -f "$f" >/dev/null; fi
done
# One client with two accepted orders; O2 acquired four days ago (the results check's default waits three).
sql >/dev/null <<SQL
INSERT INTO auth.users(id, email) VALUES ('$OP', 'operator@example.test');
INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ('$OP', 'operator', 'Synthetic operator');
INSERT INTO admin.client(id, name, kind) VALUES ('$CL', 'Synthetic Lab Alpha', 'pi_lab');
INSERT INTO admin."order"(id, client_id, title, stage) VALUES ('$O1', '$CL', 'Synthetic one', 'registered'), ('$O2', '$CL', 'Synthetic two', 'acquired');
INSERT INTO admin.audit_event(created_at, actor, client_id, entity, entity_id, action, after)
  VALUES (now() - interval '4 days', '$OP', '$CL', 'order', '$O2', 'UPDATE', '{"stage": "acquired"}');
-- Test-only hooks (this temporary cluster only). test_wait_for(app): returns once the session named app waits on a lock,
-- fails ("no overlap") after 5 s. public.test_done: the marks a session commits when it is done (wait_done_sql below:
-- a worker that skips a locked row never waits on it, so its overlap is proved by its mark).
CREATE TABLE public.test_done(app text PRIMARY KEY);
GRANT INSERT, SELECT ON public.test_done TO PUBLIC;
CREATE FUNCTION public.test_wait_for(app text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS \$\$
DECLARE t0 timestamptz := clock_timestamp();
BEGIN
  LOOP
    PERFORM pg_stat_clear_snapshot();
    IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = app AND wait_event_type = 'Lock') THEN RETURN true; END IF;
    IF clock_timestamp() - t0 > interval '5 seconds' THEN RAISE EXCEPTION 'no overlap: session % never waited for a lock', app; END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
END \$\$;
-- Logged before the outbox's migrations: a clinical row with a free name and no client id, and an order row whose
-- reference holds an address (0086 and 0087 clean both).
INSERT INTO admin.notification_log(kind, user_id, email, subject, status, client_id, reference) VALUES
  ('clinical_workbook_changed', '$OP', 'operator@example.test', 'Clinical workbook synced', 'sent', NULL, 'Lab of Synthetic Person'),
  ('order_requested', '$OP', 'operator@example.test', 'New order request', 'sent', '$CL', 'ORD x@example.test');
SQL
# The migration owner: not a superuser, owner of the admin schema and everything in it.
sql >/dev/null <<'SQL'
CREATE ROLE admin_owner NOSUPERUSER NOLOGIN;
ALTER SCHEMA admin OWNER TO admin_owner;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS o, c.relkind FROM pg_class c
            WHERE c.relnamespace = 'admin'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO admin_owner', CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END, r.o);
  END LOOP;
  FOR r IN SELECT c.oid::regclass AS o FROM pg_class c WHERE c.relnamespace = 'admin'::regnamespace AND c.relkind = 'S'
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i'))
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO admin_owner', r.o);
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS f FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.prokind = 'f' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO admin_owner', r.f);
  END LOOP;
  FOR r IN SELECT t.oid::regtype AS t, t.typtype FROM pg_type t
            WHERE t.typnamespace = 'admin'::regnamespace AND t.typtype IN ('c', 'e', 'd')
              AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.reltype = t.oid AND c.relkind <> 'c')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO admin_owner', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.t);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA auth, storage TO admin_owner;
GRANT SELECT, REFERENCES ON ALL TABLES IN SCHEMA auth TO admin_owner;
GRANT SELECT ON ALL TABLES IN SCHEMA storage TO admin_owner;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO admin_owner;
SQL
[ "$(sql -c "SELECT rolsuper FROM pg_roles WHERE rolname = 'admin_owner'")" = f ] || { echo "admin_owner must not be a superuser" >&2; exit 1; }
tag=LABMIG$(printf '%014d' $$)
{ echo "SET ROLE admin_owner;"
  echo "CREATE FUNCTION pg_temp.lab_migrations(script text) RETURNS void LANGUAGE plpgsql AS \$f\$ BEGIN EXECUTE script; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'LAB_MIGRATIONS_FAILED_$tag %', SQLSTATE USING ERRCODE = SQLSTATE, DETAIL = SQLERRM; END \$f\$;"
  printf 'SELECT pg_temp.lab_migrations($%s$\n' "$tag"
  for m in "${round[@]}"; do cat "$m"; printf '\n'; done
  printf '$%s$);\n' "$tag"; } > "$work/round.sql"
sql -1 -f "$work/round.sql" >/dev/null || { echo "FAIL the outbox's migrations, together, as a migration owner that is not a superuser" >&2; exit 1; }
echo "PASS the outbox's migrations ($(for m in "${round[@]}"; do basename "$m" .sql | cut -c1-4; done | tr '\n' ' ')) apply together over existing data as a migration owner that is not a superuser"
[ "$(sql -c "SELECT string_agg(coalesce(reference, 'NULL'), ',' ORDER BY kind) FROM admin.notification_log")" = "NULL,ORD [address removed]" ] \
  || { echo "FAIL ASTR13: the references logged before the migrations were not cleaned: $(sql -c "SELECT string_agg(coalesce(reference, 'NULL'), ',' ORDER BY kind) FROM admin.notification_log")"; exit 1; }
echo "PASS ASTR13, ASTR20: rows logged before the migrations are cleaned by them (a clinical row without a client id keeps no reference)"

session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$3" > "$work/$1.sql"
  ( set +e; sleep "$2"; PGAPPNAME=$1 psql -X -q -At -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
}
# Statements for a session that keeps its transaction open until the named session committed its mark (each statement
# reads with a new snapshot); "no overlap" (a division by zero) after 5 s.
wait_done_sql() {
  local app=$1 i
  for i in $(seq 1 100); do echo "SELECT pg_sleep(0.05) WHERE NOT EXISTS (SELECT 1 FROM public.test_done WHERE app = '$app');"; done
  echo "SELECT 'overlap ' || 1 / count(*) FROM public.test_done WHERE app = '$app';"
}
failures=0; scenarios=0
verdict() {
  local name=$1 check=$2 ok=1 s want rc; shift 2
  wait
  for s in "$@"; do
    want=${s#*:}; s=${s%%:*}; rc=$(cat "$work/$s.rc" 2>/dev/null || echo missing)
    if [ "$want" = ok ]; then
      [ "$rc" = 0 ] || { ok=0; echo "  session $s failed: $(grep -m1 -E 'ERROR|FATAL' "$work/$s.out" || tail -n 1 "$work/$s.out")"; }
    elif [ "$rc" = 0 ] || ! grep -q -E "ERROR: .*$want" "$work/$s.out"; then
      ok=0; echo "  session $s did not fail with '$want': $(grep -m1 -E 'ERROR|FATAL' "$work/$s.out" || echo "exit $rc")"
    fi
  done
  [ "$(sql -c "$check")" = t ] || { ok=0; echo "  rows not as expected: $check"; }
  scenarios=$((scenarios + 1))
  if [ $ok = 1 ]; then echo "PASS $name"; else echo "FAIL $name"; failures=$((failures + 1)); fi
}

# Risk 9: two workers at once. w1 claims a row and keeps its transaction open until w2 has claimed and committed: w2
# skips w1's locked row (never waits on it), takes the other row, and then finds nothing more. Without SKIP LOCKED w2
# would wait for w1, which waits for w2's mark: w1 fails with "no overlap" (division by zero) and the scenario fails.
sql -c "$(as_service) SELECT admin.queue_notification(jsonb_build_object('kind', 'order_requested', 'code', 'ORD-W' || n)) FROM generate_series(1, 2) n" >/dev/null
session w1 0 "BEGIN; $(as_service) SELECT 'claimed ' || id FROM admin.claim_notification_outbox(); $(wait_done_sql w2) COMMIT;"
session w2 0.5 "$(as_service) SELECT 'claimed ' || id FROM admin.claim_notification_outbox(); SELECT 'claimed ' || id FROM admin.claim_notification_outbox(); RESET ROLE; INSERT INTO public.test_done VALUES ('w2');"
verdict "risk 9: two workers at once take one row each, and the second never waits for the first" \
  "SELECT count(*) = 2 AND bool_and(attempts = 1) FROM admin.notification_outbox WHERE kind = 'order_requested'" \
  w1:ok w2:ok
w1=$(grep -c '^claimed ' "$work/w1.out" || true); w2=$(grep -c '^claimed ' "$work/w2.out" || true)
both=$(cat "$work/w1.out" "$work/w2.out" | grep '^claimed ' | sort -u | wc -l | tr -d ' ')
[ "$w1" = 1 ] && [ "$w2" = 1 ] && [ "$both" = 2 ] || { echo "FAIL risk 9: w1 claimed $w1, w2 claimed $w2, distinct $both"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }

# Risk 9: four workers drain thirty rows, one claim per transaction: every row is taken exactly once.
sql -c "$(as_service) SELECT admin.queue_notification(jsonb_build_object('kind', 'access_requested', 'reference', 'AR-' || n)) FROM generate_series(1, 30) n" >/dev/null
drain=$(for i in $(seq 1 12); do echo "SELECT 'claimed ' || id FROM admin.claim_notification_outbox();"; done)
for s in d1 d2 d3 d4; do session $s 0 "$(as_service) $drain"; done
verdict "risk 9: four workers drain thirty rows" \
  "SELECT count(*) = 30 AND bool_and(attempts = 1) FROM admin.notification_outbox WHERE kind = 'access_requested'" \
  d1:ok d2:ok d3:ok d4:ok
taken=$(cat "$work"/d?.out | grep -c '^claimed ' || true); distinct=$(cat "$work"/d?.out | grep '^claimed ' | sort -u | wc -l | tr -d ' ')
[ "$taken" = 30 ] && [ "$distinct" = 30 ] || { echo "FAIL risk 9: $taken claims, $distinct distinct rows (want 30 and 30)"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }

# ASTR14 (0086): an exhausted row (first taken more than 23 hours ago) locked by another session never blocks a claim:
# x1 holds that row's lock until x2 committed its mark; x2 claims (0085's claim, kept as a wrapper) and takes the fresh
# row without waiting, and the timer's expiry skips the locked row. With 0085's claim, whose cleanup updated every
# exhausted row before its SKIP LOCKED select, x2 waited for x1 and x1 failed with "no overlap".
stale=$(sql -c "INSERT INTO admin.notification_outbox(kind, event, attempts, first_claimed_at, claimed_until, claim_token)
  VALUES ('gate_failed', '{\"kind\": \"gate_failed\", \"code\": \"B-STALE\"}', 1, now() - interval '24 hours', now() - interval '1 minute', gen_random_uuid()) RETURNING id")
sql -c "$(as_service) SELECT admin.queue_notification('{\"kind\": \"gate_failed\", \"code\": \"B-FRESH\"}')" >/dev/null
session x1 0 "BEGIN; SELECT 'locked ' || id FROM admin.notification_outbox WHERE id = '$stale' FOR UPDATE; $(wait_done_sql x2) COMMIT;"
session x2 0.5 "$(as_service) SELECT 'claimed ' || (event->>'code') FROM admin.claim_notification_outbox(); SELECT 'expired ' || count(*) FROM admin.expire_notification_outbox(10); RESET ROLE; INSERT INTO public.test_done VALUES ('x2');"
verdict "ASTR14: a locked exhausted row never blocks a claim; the expiry skips it and closes it on its next run" \
  "SELECT count(*) FILTER (WHERE event->>'code' = 'B-FRESH' AND attempts = 1) = 1 AND count(*) FILTER (WHERE id = '$stale' AND done_at IS NULL) = 1 FROM admin.notification_outbox WHERE kind = 'gate_failed'" \
  x1:ok x2:ok
grep -q '^claimed B-FRESH$' "$work/x2.out" && grep -q '^expired 0$' "$work/x2.out" || { echo "FAIL ASTR14: $(tr '\n' ' ' < "$work/x2.out")"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }
[ "$(sql -c "$(as_service) SELECT outcome FROM admin.expire_notification_outbox(10)" | tail -n 1)" = expired ] || { echo "FAIL ASTR14: the stale row was not expired once free"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }

# F12: two files shown on one order at the same moment (two lab writers). The second waits for the first's order lock,
# then joins its pending email: one email listing both.
add() { echo "SELECT admin.add_deliverable('$O1', NULL, '$1', 'report', '$1.pdf', 'application/pdf', 10, '$2', true);"; }
session s1 0 "BEGIN; $(as_user $OP) $(add Report-1 "$(printf '1%.0s' {1..64})") SELECT public.test_wait_for('s2'); COMMIT;"
session s2 0.5 "$(as_user $OP) $(add Report-2 "$(printf '2%.0s' {1..64})")"
verdict "F12: two files shown at once on one order make one email" \
  "SELECT count(*) = 1 AND min(jsonb_array_length(event->'fileIds')) = 2 FROM admin.notification_outbox WHERE kind = 'files_shared' AND order_id = '$O1'" \
  s1:ok s2:ok

# ASTR2: two results checks at once (the timer and a Pipeline page). The second waits on the first's announcement of
# the order, then queues nothing: one outbox row for the order.
session r1 0 "BEGIN; $(as_service) SELECT 'queued ' || admin.queue_results_missing(); SELECT public.test_wait_for('r2'); COMMIT;"
session r2 0.5 "$(as_service) SELECT 'queued ' || admin.queue_results_missing();"
verdict "ASTR2: two results checks at once queue the order once" \
  "SELECT count(*) = 1 FROM admin.notification_outbox WHERE kind = 'results_missing' AND order_id = '$O2'" \
  r1:ok r2:ok
grep -q '^queued 1$' "$work/r1.out" && grep -q '^queued 0$' "$work/r2.out" || { echo "FAIL ASTR2: r1 $(grep queued "$work/r1.out"), r2 $(grep queued "$work/r2.out")"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
