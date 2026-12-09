#!/usr/bin/env bash
# Two-session checks of 0051 (findings R6, R7, R8, R9, R14 and R16 of docs/integration/admin-atlas-bridge-review-0051.md)
# against a temporary local PostgreSQL. PGlite has one session, so these cannot run in the vitest suite. Run by hand:
#
#   bash db/admin/test/atlas_bridge_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 15 or later) on PATH. The cluster lives in a new temporary
# folder, listens only on a Unix socket inside it, holds synthetic data only and is removed at the end. Each scenario
# runs real transactions in separate sessions, paced with pg_sleep and row locks; it passes when every session
# succeeds (no deadlock, no lost reception, no duplicate token) and the rows are as expected. Exit status 1 if any fails.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/atlas-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54329 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54329 PGUSER=postgres PGDATABASE=postgres

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
OP=00000000-0000-4000-8000-000000000003
CL=00000000-0000-4000-8000-000000000100
ORDER=00000000-0000-4000-8000-000000000101
# The lab operator, as the app calls the database (role authenticated, JWT subject).
AS_OP="SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$OP', false) IS NULL AS as_operator;"
op() { sql -c "SET ROLE authenticated" -c "SELECT set_config('request.jwt.claim.sub', '$OP', false) IS NULL" -c "$1" | tail -n 1; }

sql -f "$here/auth_stub.sql" >/dev/null
sql -f "$here/pilot_stub.sql" >/dev/null
sql -f "$here/storage_stub.sql" >/dev/null
for f in "$migrations"/*.sql; do sql --single-transaction -f "$f" >/dev/null; done
sql >/dev/null <<SQL
INSERT INTO auth.users(id, email) VALUES ('$OP', 'operator@example.test');
INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ('$OP', 'operator', 'Synthetic operator');
INSERT INTO admin.client(id, name, kind) VALUES ('$CL', 'Synthetic Lab Alpha', 'pi_lab');
INSERT INTO admin.instrument(id, name, model) VALUES ('00000000-0000-4000-8000-000000000500', 'QQQ-1', 'Triple quad');
INSERT INTO admin.panel(id, instrument_id, name, dataset_type)
  VALUES ('00000000-0000-4000-8000-000000000501', '00000000-0000-4000-8000-000000000500', 'Global panel', 'global');
INSERT INTO admin."order"(id, client_id, panel_id, title, matrix)
  VALUES ('$ORDER', '$CL', '00000000-0000-4000-8000-000000000501', 'Synthetic order', 'plasma');
SQL

# session NAME DELAY SQL: run SQL in its own psql session after DELAY seconds, in the background.
session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$3" > "$work/$1.sql"
  ( set +e; sleep "$2"; psql -X -q -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
}
failures=0; scenarios=0
# verdict NAME CHECK-SQL SESSION...: wait for the sessions; pass when all exited 0 and CHECK-SQL returns t.
verdict() {
  local name=$1 check=$2 ok=1 s; shift 2
  wait
  for s in "$@"; do
    if [ "$(cat "$work/$s.rc" 2>/dev/null || echo missing)" != 0 ]; then
      ok=0; echo "  session $s failed: $(grep -m1 -E 'ERROR|FATAL' "$work/$s.out" || tail -n 1 "$work/$s.out")"
    fi
  done
  [ "$(sql -c "$check")" = t ] || { ok=0; echo "  rows not as expected: $check"; }
  scenarios=$((scenarios + 1))
  if [ $ok = 1 ]; then echo "PASS $name"; else echo "FAIL $name"; failures=$((failures + 1)); fi
}
visit_of() { op "SELECT admin.receive_tube('$CL', '$1', $2, NULL, NULL, '$3', NULL, '$4') ->> 'visit_id'"; }

# R16: the patients already exist and differ, so their pending receptions overlap without an insert conflict
# on the patient. Each session checks its own response before the audit checks below.
sql -c "INSERT INTO admin.patient(client_id, code) VALUES ('$CL', 'P-201'), ('$CL', 'P-209')" >/dev/null
receive_pending() {
  cat <<SQL
WITH received AS MATERIALIZED (
  SELECT admin.receive_tube('$CL', '$1', NULL, NULL, NULL, '{behaviour_atlas}', NULL, '2099-03-01') AS tube
)
SELECT 1 / coalesce((tube->>'patient_id' = (SELECT id::text FROM admin.patient WHERE code = '$1')
  AND (tube->>'visit_id')::uuid IS NOT NULL AND (tube->>'visit_created')::boolean
  AND (tube->>'tube_token') ~ '^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$' AND (tube->>'tube_issue')::uuid IS NOT NULL
  AND tube->>'received_on' = '2099-03-01')::int, 0)
FROM received;
SQL
}
session a 0 "$AS_OP BEGIN; $(receive_pending P-201) SELECT pg_sleep(1.5); COMMIT;"
session b 0.5 "$AS_OP $(receive_pending P-209)"
verdict "R16 both patients' concurrent receptions are recorded" \
  "SELECT count(*) = 2 AND count(DISTINCT p.id) = 2 AND count(DISTINCT v.tube_token) = 2
      AND bool_and(v.day IS NULL AND v.received_on = '2099-03-01')
      AND bool_and((SELECT count(*) FROM admin.audit_event e
                    WHERE e.entity = 'visit' AND e.entity_id = v.id AND e.actor = '$OP'
                      AND e.action = 'UPDATE' AND e.after->>'tube_token' = v.tube_token) = 1)
    FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE p.code IN ('P-201', 'P-209')" a b

# R8: the reception date of the pending visit is corrected between receive_tube's conflict and its lock.
v=$(visit_of P-202 NULL '{}' 2099-03-01)
sql >/dev/null <<'SQL'
CREATE FUNCTION public.synthetic_pause() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('synthetic.pause', true) = 'on' THEN
    PERFORM set_config('synthetic.pause', 'off', false);
    PERFORM pg_sleep(1.5);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER synthetic_pause AFTER INSERT ON admin.visit FOR EACH STATEMENT EXECUTE FUNCTION public.synthetic_pause();
SQL
session b 0 "SELECT set_config('synthetic.pause', 'on', false); $AS_OP
  SELECT admin.receive_tube('$CL', 'P-202', NULL, NULL, NULL, '{}', NULL, '2099-03-01');"
session a 0.5 "$AS_OP SELECT admin.set_visit_received_on('$v', '2099-03-02');"
verdict "R8 a corrected reception date does not lose the next reception" \
  "SELECT array_agg(v.received_on::text ORDER BY v.received_on) = '{2099-03-01,2099-03-02}' FROM admin.visit v
     JOIN admin.patient p ON p.id = v.patient_id WHERE p.code = 'P-202' AND v.day IS NULL" a b
sql -c "DROP TRIGGER synthetic_pause ON admin.visit" >/dev/null

# R6: a clinical import dates one visit, then waits for a second one (held by a gate); meanwhile a writer changes the
# second visit. Before 0051's fix the import held the revision row from its first visit: a lock-order cycle.
import_row() { printf '{"patient": "%s", "visit_days": [{"visit_id": "%s", "day": 3}], "draws": [{"day": 5, "collection_time": "08:30"}]}' "$1" "$2"; }
for how in direct function; do
  code=P-203; [ $how = function ] && code=P-204
  v1=$(visit_of $code NULL '{}' 2099-03-01)
  v2=$(visit_of $code 5 '{behaviour_atlas}' 2099-03-01)
  session g 0 "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$v2' FOR KEY SHARE; SELECT pg_sleep(2); COMMIT;"
  session a 0.3 "$AS_OP SELECT admin.apply_clinical('$CL', '[$(import_row "$code" "$v1")]'::jsonb);"
  if [ $how = direct ]; then
    session c 0.8 "UPDATE admin.visit SET received_on = '2099-03-04' WHERE id = '$v2';"
  else
    session c 0.8 "$AS_OP SELECT admin.set_visit_received_on('$v2', '2099-03-04');"
  fi
  verdict "R6 clinical import and a $how change of the reception date do not deadlock" \
    "SELECT (SELECT day FROM admin.visit WHERE id = '$v1') = 3
        AND (SELECT collection_time = '08:30' AND received_on = '2099-03-04' FROM admin.visit WHERE id = '$v2')" g a c
done

# R7: the workbook lists the higher UUID first. Gate that patient's pending visit so the import and marking batch
# contend for both patients. Before the fix the import held the higher UUID while automatic marking held the lower.
sql -c "INSERT INTO admin.patient(id, client_id, code) VALUES
  ('00000000-0000-4000-8000-000000000205', '$CL', 'P-205'),
  ('00000000-0000-4000-8000-000000000208', '$CL', 'P-208')" >/dev/null
low_pending=$(visit_of P-205 NULL '{}' 2099-03-01)
high_pending=$(visit_of P-208 NULL '{}' 2099-03-01)
low_visit=$(visit_of P-205 5 '{}' 2099-03-01)
high_visit=$(visit_of P-208 5 '{}' 2099-03-01)
sample_of() { sql -c "INSERT INTO admin.sample(client_id, order_id, full_name, visit_id)
  VALUES ('$CL', '$ORDER', 'Synthetic neutrophils $1', '$2') RETURNING id"; }
low_sample=$(sample_of A "$low_visit")
high_sample=$(sample_of B "$high_visit")
session g 0 "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$high_pending' FOR NO KEY UPDATE; SELECT pg_sleep(2); COMMIT;"
session a 0.3 "$AS_OP SELECT admin.apply_clinical('$CL', '[$(import_row P-208 "$high_pending"),$(import_row P-205 "$low_pending")]'::jsonb);"
session b 0.8 "$AS_OP SELECT admin.auto_mark_atlas_samples(ARRAY['$high_sample', '$low_sample']::uuid[]);"
verdict "R7 automatic marking and clinical import lock two patients in one order" \
  "SELECT (SELECT count(*) FROM admin.visit WHERE id IN ('$low_pending', '$high_pending') AND day = 3) = 2
      AND (SELECT count(*) FROM admin.visit WHERE id IN ('$low_visit', '$high_visit')
           AND tube_token IS NOT NULL AND collection_time = '08:30') = 2
      AND (SELECT count(*) FROM admin.sample_destination WHERE sample_id IN ('$low_sample', '$high_sample')
           AND unmarked_at IS NULL) = 2" g a b

# R9: sample reassignment takes a write lock on the target to issue its token. A second sample moving to the
# same visit must wait without holding a foreign-key lock that blocks the first token write.
target=$(visit_of P-208 6 '{}' 2099-03-01)
session a 0 "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$target' FOR NO KEY UPDATE; SELECT pg_sleep(1.5);
  UPDATE admin.sample SET visit_id = '$target' WHERE id = '$low_sample'; COMMIT;"
session b 0.5 "UPDATE admin.sample SET visit_id = '$target' WHERE id = '$high_sample';"
verdict "R9 concurrent sample moves to one visit both complete and issue one token" \
  "SELECT (SELECT count(*) FROM admin.sample WHERE id IN ('$low_sample', '$high_sample') AND visit_id = '$target') = 2
      AND (SELECT tube_token IS NOT NULL AND requested_for = '{behaviour_atlas}' FROM admin.visit WHERE id = '$target')
      AND (SELECT count(*) FROM admin.audit_event WHERE entity = 'visit' AND entity_id = '$target'
            AND before->>'tube_token' IS NULL AND after->>'tube_token' IS NOT NULL) = 1" a b

# W3 (0075, risk 5; ASTR10, 0076 and 0077): every write the Atlas reads moves the registry revision at its own commit.
# Paced by barriers, never by fixed waits. Session a excludes the patient's first tube and stops before its COMMIT
# (barrier a_commit); session c receives a second tube of the same patient and stops before its COMMIT (c_commit);
# session b then includes the first tube again, which must WAIT for a (the script sees b blocked by a's pid,
# pg_blocking_pids), reads a's mark once a commits, and stops before its own COMMIT (b_commit). The commits go a, b, c.
# The script reads the Atlas's answer before them and after each, each read one snapshot of revision, exclusion and
# rows: the revision must move at EACH commit, together with what that commit made visible, so a lost increment of any
# transaction fails, and so does a serial run (b never waiting for a).
sql >/dev/null <<'SQL'
CREATE TABLE public.w3_release (name text PRIMARY KEY);
GRANT SELECT ON public.w3_release TO PUBLIC;
-- A session's barrier: it waits here, inside its open transaction, until the script releases NAME.
CREATE FUNCTION public.w3_wait(p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  WHILE NOT EXISTS (SELECT FROM public.w3_release WHERE name = p_name) LOOP PERFORM pg_sleep(0.02); END LOOP;
END $$;
SQL
release() { sql -c "INSERT INTO public.w3_release VALUES ('$1')" >/dev/null; }
# until SQL: poll (every 0.05 s, 20 s at most) until SQL returns t.
until_true() {
  local i
  for i in $(seq 1 400); do [ "$(sql -c "$1")" = t ] && return 0; sleep 0.05; done
  echo "  timed out waiting for: $1"; return 1
}
# at_barrier APP NAME: session APP is waiting at barrier NAME.
at_barrier() { until_true "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name = '$1' AND query LIKE '%w3_wait(''$2'')%')"; }
excluded=$(visit_of P-210 2 '{behaviour_atlas}' 2099-03-01)
rev_before=$(sql -c "SELECT revision FROM admin.atlas_registry_revision")
count_before=$(sql -c "SELECT admin.atlas_expectations() ->> 'count'")
sql -c "CREATE TABLE public.w3_seen (step int PRIMARY KEY, revision bigint, reason text, rows int)" >/dev/null
observe() {
  sql >/dev/null <<SQL
INSERT INTO public.w3_seen
  SELECT $1, (x ->> 'revision')::bigint,
         (SELECT r -> 'admin_exclusion' ->> 'reason' FROM jsonb_array_elements(x -> 'rows') r
           WHERE r ->> 'token' = (SELECT tube_token FROM admin.visit WHERE id = '$excluded')),
         (x ->> 'count')::int
    FROM (SELECT admin.atlas_expectations() AS x) s;
SQL
}
session a 0 "SET application_name = 'w3a'; $AS_OP BEGIN; SELECT admin.set_visit_atlas_exclusion('$excluded', true, 'other', 'Synthetic concurrent note'); SELECT public.w3_wait('a_commit'); COMMIT;"
at_barrier w3a a_commit
session c 0 "SET application_name = 'w3c'; $AS_OP BEGIN; SELECT admin.receive_tube('$CL', 'P-210', 4, NULL, NULL, '{behaviour_atlas}', NULL, '2099-03-02'); SELECT public.w3_wait('c_commit'); COMMIT;"
at_barrier w3c c_commit
session b 0 "SET application_name = 'w3b'; $AS_OP BEGIN; SELECT admin.set_visit_atlas_exclusion('$excluded', false, NULL, 'Synthetic concurrent inclusion'); SELECT public.w3_wait('b_commit'); COMMIT;"
b_waited=f
until_true "SELECT EXISTS (SELECT FROM pg_stat_activity b, pg_stat_activity a WHERE b.application_name = 'w3b' AND a.application_name = 'w3a'
              AND a.pid = ANY(pg_blocking_pids(b.pid)))" && b_waited=t
observe 1
release a_commit
at_barrier w3b b_commit
observe 2
release b_commit
until_true "SELECT NOT EXISTS (SELECT FROM pg_stat_activity WHERE application_name = 'w3b')"
observe 3
release c_commit
wait
observe 4
verdict "W3 an exclusion, an inclusion that waited for it (b waited for a: $b_waited) and a reception each move the revision at their own commit" \
  "SELECT '$b_waited' = 't'
      AND (SELECT revision = $rev_before AND reason IS NULL AND rows = $count_before FROM public.w3_seen WHERE step = 1)
      AND (SELECT s2.revision > s1.revision AND s2.reason = 'other' AND s2.rows = $count_before
             FROM public.w3_seen s1, public.w3_seen s2 WHERE s1.step = 1 AND s2.step = 2)
      AND (SELECT s3.revision > s2.revision AND s3.reason IS NULL AND s3.rows = $count_before
             FROM public.w3_seen s2, public.w3_seen s3 WHERE s2.step = 2 AND s3.step = 3)
      AND (SELECT s4.revision > s3.revision AND s4.reason IS NULL AND s4.rows = $count_before + 1
             FROM public.w3_seen s3, public.w3_seen s4 WHERE s3.step = 3 AND s4.step = 4)
      AND (SELECT revision FROM admin.atlas_registry_revision) = (SELECT revision FROM public.w3_seen WHERE step = 4)
      AND (SELECT count(*) FROM admin.atlas_registry_revision_log WHERE revision > $rev_before) = 3
      AND (SELECT array_agg(excluded ORDER BY seq) FROM admin.visit_atlas_exclusion WHERE visit_id = '$excluded') = '{t,f}'
      AND (SELECT count(*) FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE p.code = 'P-210' AND v.day = 4) = 1" a b c

# W3 (0077, ASTR8): a run of the pseudonymisation never says "done" while another run holds the due rows. Session l
# locks every old row of the email log and stops at barrier l_end; meanwhile a service-role call changes nothing (SKIP
# LOCKED) but admin.notification_addresses_due() still answers true; l then ends WITHOUT committing (as a run that
# failed), and the next call does the rows, after which nothing is due.
sql >/dev/null <<SQL
INSERT INTO admin.notification_log (created_at, kind, user_id, email, subject, status, reference)
  SELECT now() - interval '13 months', 'request_answered', '$OP', 'person' || g || '@example.test', 'Synthetic subject', 'sent', 'ORD001'
    FROM generate_series(1, 3) g;
SQL
session l 0 "SET application_name = 'w3l'; BEGIN; SELECT id FROM admin.notification_log WHERE created_at < now() - interval '12 months' FOR UPDATE; SELECT public.w3_wait('l_end'); ROLLBACK;"
at_barrier w3l l_end
svc() { sql -c "SET ROLE service_role" -c "$1" | tail -n 1; }
locked_n=$(svc "SELECT admin.pseudonymise_notification_addresses(500)")
locked_due=$(svc "SELECT admin.notification_addresses_due()")
release l_end
wait
after_n=$(svc "SELECT admin.pseudonymise_notification_addresses(500)")
after_due=$(svc "SELECT admin.notification_addresses_due()")
verdict "W3 ASTR8 rows another run holds are still due (locked: $locked_n changed, due $locked_due; then $after_n changed, due $after_due)" \
  "SELECT '$locked_n' = '0' AND '$locked_due' = 't' AND '$after_n' = '3' AND '$after_due' = 'f'
      AND (SELECT count(*) FROM admin.notification_log WHERE created_at < now() - interval '12 months' AND email !~ '^pseudonym:') = 0" l

# R14: two writers draw the same token candidate; the second, a direct table write, retries. Last: it replaces the
# generator with a fixed sequence of candidates.
v1=$(visit_of P-206 0 '{}' 2099-03-01)
v2=$(visit_of P-207 0 '{}' 2099-03-01)
sql >/dev/null <<'SQL'
CREATE SEQUENCE public.synthetic_attempt;
CREATE OR REPLACE FUNCTION admin.new_atlas_tube_token() RETURNS text
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT (ARRAY['T-BBBBB', 'T-BBBBB', 'T-CCCCC'])[nextval('public.synthetic_attempt')] $$;
SQL
session a 0 "$AS_OP BEGIN; SELECT admin.set_visit_atlas_request('$v1', true); SELECT pg_sleep(1.5); COMMIT;"
session d 0.5 "UPDATE admin.visit SET requested_for = '{behaviour_atlas}' WHERE id = '$v2';"
verdict "R14 a direct write retries a token another session holds" \
  "SELECT (SELECT tube_token FROM admin.visit WHERE id = '$v1') = 'T-BBBBB'
      AND (SELECT tube_token FROM admin.visit WHERE id = '$v2') = 'T-CCCCC'" a d

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
