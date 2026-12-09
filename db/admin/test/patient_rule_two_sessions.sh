#!/usr/bin/env bash
# Two-session checks of 0061 (the patient naming rule inside the database; review of 2026-12-04, finding 1 and the
# reception idempotency key) and of 0071's label check at reception (ASTR29) against a temporary local PostgreSQL.
# PGlite has one session, so these cannot run in the
# vitest suite (patient_rule_in_database.test.js covers the same rules one session at a time). Run by hand:
#
#   bash db/admin/test/patient_rule_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 17 or later: 0055 uses the pg_c_utf8 collation) on PATH. The
# cluster lives in a new temporary folder, listens only on a Unix socket inside it, holds synthetic data only and is
# removed at the end. Each scenario runs real transactions in separate sessions, paced with pg_sleep; it passes when
# each session ends as expected and the rows are as expected. Exit status 1 if any fails.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/patient-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54330 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54330 PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
OP=00000000-0000-4000-8000-000000000003
CL=00000000-0000-4000-8000-000000000100
STUDY=00000000-0000-4000-8000-000000000115
ORDER=00000000-0000-4000-8000-000000000301
KEY=00000000-0000-4000-8000-000000009001
# The lab operator, as the app calls the database (role authenticated, JWT subject).
AS_OP="SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$OP', false) IS NULL AS as_operator;"

sql -f "$here/auth_stub.sql" >/dev/null
sql -f "$here/pilot_stub.sql" >/dev/null
sql -f "$here/storage_stub.sql" >/dev/null
for f in "$migrations"/*.sql; do sql --single-transaction -f "$f" >/dev/null; done
sql >/dev/null <<SQL
INSERT INTO auth.users(id, email) VALUES ('$OP', 'operator@example.test');
INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ('$OP', 'operator', 'Synthetic operator');
INSERT INTO admin.client(id, name, kind) VALUES ('$CL', 'Synthetic Lab Alpha', 'pi_lab');
INSERT INTO admin.study(id, client_id, title) VALUES ('$STUDY', '$CL', 'Synthetic follow-up');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$ORDER', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(client_id, order_id, full_name, patient_term, time_point_term)
  VALUES ('$CL', '$ORDER', 'Synthetic sample', 'P51', 'D1');
SQL

# session NAME DELAY SQL: run SQL in its own psql session after DELAY seconds, in the background.
session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$3" > "$work/$1.sql"
  ( set +e; sleep "$2"; psql -X -q -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
}
failures=0; scenarios=0
# verdict NAME CHECK-SQL SESSION:EXPECT...: wait for the sessions; pass when each session exited 0 (EXPECT ok) or failed
# with an error matching EXPECT, and CHECK-SQL returns t.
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

# Finding 1: two tabs both read the roster without P-50, then both confirm the suggestion (create-only), other days.
# The first holds its transaction open; the second waits on the client's lock, then sees P-50 and records nothing.
session a 0 "$AS_OP BEGIN; SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'P-50', p_day => 0, p_create_only => true);
  SELECT pg_sleep(1.5); COMMIT;"
session b 0.5 "$AS_OP SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'Patient-050', p_day => 7, p_create_only => true);"
verdict "finding 1: one of two concurrent create-only receptions of P-50 wins, the other is refused" \
  "SELECT count(*) = 1 AND bool_and(p.code = 'P-50')
      AND (SELECT count(*) FROM admin.visit v WHERE v.patient_id = min(p.id::text)::uuid) = 1
    FROM admin.patient p WHERE p.client_id = '$CL' AND admin.person_key(p.code) = 'patient:50'" \
  a:ok b:"already recorded for this client"

# Finding 4: a reception of Patient-51 and the order's PatientTerm P51 at the same time give one person.
session a 0 "$AS_OP BEGIN; SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'Patient-51', p_day => 0);
  SELECT pg_sleep(1.5); COMMIT;"
session b 0.5 "$AS_OP SELECT admin.assign_order_visits('$ORDER');"
verdict "finding 4: a concurrent reception and order assignment of one person create it once" \
  "SELECT count(*) = 1 AND bool_and(p.code = 'P-51')
    FROM admin.patient p WHERE p.client_id = '$CL' AND admin.person_key(p.code) = 'patient:51'" \
  a:ok b:ok

# The idempotency key: the same confirmation sent twice at once (a retry while the first is still running) records one
# tube; the second answer is the first one.
session a 0 "$AS_OP BEGIN; SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'P-52', p_day => 0, p_request_key => '$KEY');
  SELECT pg_sleep(1.5); COMMIT;"
session b 0.5 "$AS_OP SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'P-52', p_day => 0, p_request_key => '$KEY');"
verdict "idempotency: two concurrent receptions with one key record one tube and one audit row" \
  "SELECT (SELECT count(*) FROM admin.patient WHERE client_id = '$CL' AND code = 'P-52') = 1
      AND (SELECT count(*) FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id WHERE p.code = 'P-52') = 1
      AND (SELECT count(*) FROM admin.audit_event e JOIN admin.visit v ON v.id = e.entity_id
             JOIN admin.patient p ON p.id = v.patient_id WHERE e.entity = 'visit' AND p.code = 'P-52') = 1" \
  a:ok b:ok
grep -q "visit_id" "$work/b.out" || { echo "FAIL idempotency: the second session got no answer"; failures=$((failures + 1)); }

# ASTR29 (0071): the page read P53D05 as P-53 on day 5 while no P53D5 existed; another writer records P53D5 (holding the
# client's people lock) before the reception commits. admin.receive_tube_label waits on that lock, then sees P53D5 as
# the whole label and records nothing.
session a 0 "BEGIN; SELECT pg_advisory_xact_lock(hashtext('admin.patient:$CL'));
  INSERT INTO admin.patient(client_id, code) VALUES ('$CL', 'P53D5'); SELECT pg_sleep(1.5); COMMIT;"
session b 0.5 "$AS_OP SELECT admin.receive_tube_label(p_label => 'P53D05', p_client_id => '$CL', p_code => 'P-53', p_day => 5);"
verdict "ASTR29: a reception of a label split into P-53 day 5 is refused when P53D5 is recorded meanwhile" \
  "SELECT (SELECT count(*) FROM admin.patient WHERE client_id = '$CL' AND code = 'P53D5') = 1
      AND (SELECT count(*) FROM admin.patient WHERE client_id = '$CL' AND admin.person_key(code) = 'patient:53') = 0" \
  a:ok b:"recorded as this whole label"

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
