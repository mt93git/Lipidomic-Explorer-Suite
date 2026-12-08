#!/usr/bin/env bash
# Two-session checks of 0067 and 0068 (reviews of 0066: ASTR3, ASTR10, ASTR17, ASTR22, ASTR26) against a temporary
# local PostgreSQL. PGlite has one session, so these cannot run in the vitest suite (one_draw_one_visit.test.js covers
# the same rules one session at a time). Run by hand:
#
#   bash db/admin/test/one_draw_one_visit_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 17 or later: 0055 uses the pg_c_utf8 collation) on PATH. The
# cluster lives in a new temporary folder, listens only on a Unix socket inside it, holds synthetic data only and is
# removed at the end.
# ASTR26 (0068): the sessions are paced by gates and observed locks, never by time. A session that must hold its locks
# waits at a gate (a row the script inserts); the script goes on only once the session it expects to wait is seen
# waiting for a lock in pg_stat_activity, so a serial run fails the scenario ("never waited"). A scenario passes when
# each session ends as expected (no deadlock, or the expected refusal) and the rows are as expected. Exit status 1 if
# any fails.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/draw-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54331 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54331 PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
uid() { printf '00000000-0000-4000-8000-%012d' "$1"; }
OP=$(uid 3); CL=$(uid 100); STUDY=$(uid 115)
REASON="Synthetic duplicate of the same draw"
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
-- The script's gates: a session waits at gate NAME until the script opens it (a row of public.gate).
CREATE TABLE public.gate(name text PRIMARY KEY);
GRANT SELECT ON public.gate TO PUBLIC;
CREATE FUNCTION public.wait_gate(p_name text) RETURNS void LANGUAGE plpgsql AS \$\$
BEGIN
  WHILE NOT EXISTS (SELECT FROM public.gate WHERE name = p_name) LOOP PERFORM pg_sleep(0.02); END LOOP;
END \$\$;
SQL

# draw N CODE: one scenario's patient $(uid N) with code CODE, its pending tube $(uid N+1) received on 2099-03-01, its
# dated visit of day 4 $(uid N+2) (made by the registry: no reception date), an order $(uid N+3) in the study and one
# sample $(uid N+4) of that order naming the patient's day 4, not linked yet.
draw() {
  local n=$1 code=$2
  sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid "$n")', '$CL', '$code');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid $((n + 1)))', '$CL', '$(uid "$n")', '2099-03-01');
INSERT INTO admin.visit(id, client_id, patient_id, day, label) VALUES ('$(uid $((n + 2)))', '$CL', '$(uid "$n")', 4, 'Day 4');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid $((n + 3)))', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term, visit_id)
  VALUES ('$(uid $((n + 4)))', '$CL', '$(uid $((n + 3)))', 'Synthetic sample $code', '$code', 'D4', NULL);
SQL
}

# session NAME SQL: run SQL now in its own psql session (application_name NAME), in the background.
session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$2" > "$work/$1.sql"
  ( set +e; PGAPPNAME=$1 psql -X -q -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
  echo $! > "$work/$1.pid"
}
problems=()
# seen NAME TYPE: wait (20 s at most) until session NAME is seen waiting for TYPE: Lock (a row, advisory or transaction
# lock) or Timeout (pg_sleep: at its gate). Never seen: the scenario fails (the sessions did not overlap).
seen() {
  local i
  for i in $(seq 1 400); do
    [ "$(sql -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = '$1' AND wait_event_type = '$2'")" = 1 ] && return 0
    [ -f "$work/$1.rc" ] && break
    sleep 0.05
  done
  problems+=("session $1 never waited for a $2")
}
open() { sql -c "INSERT INTO public.gate(name) VALUES ('$1')" >/dev/null; }
failures=0; scenarios=0
# verdict NAME CHECK-SQL SESSION...: wait for those sessions (others may still hold a gate); pass when nothing went wrong, each listed session exited 0
# (a session listed as NAME:REFUSED must have failed with that text instead) and CHECK-SQL returns t.
verdict() {
  local name=$1 check=$2 ok=1 s rc want problem; shift 2
  for s in "$@"; do wait "$(cat "$work/${s%%:*}.pid")" || true; done
  for problem in "${problems[@]+"${problems[@]}"}"; do ok=0; echo "  $problem"; done
  problems=()
  for s in "$@"; do
    want=${s#*:}; [ "$want" = "$s" ] && want=""; s=${s%%:*}
    rc=$(cat "$work/$s.rc" 2>/dev/null || echo missing)
    if [ -z "$want" ]; then
      [ "$rc" = 0 ] || { ok=0; echo "  session $s failed: $(grep -m1 -E 'ERROR|FATAL' "$work/$s.out" || echo "exit $rc")"; }
    else
      { [ "$rc" != 0 ] && grep -q "$want" "$work/$s.out"; } || { ok=0; echo "  session $s was not refused with \"$want\" (exit $rc): $(grep -m1 -E 'ERROR|FATAL' "$work/$s.out" || true)"; }
    fi
  done
  [ "$(sql -c "$check")" = t ] || { ok=0; echo "  rows not as expected: $check"; }
  scenarios=$((scenarios + 1))
  if [ $ok = 1 ]; then echo "PASS $name"; else echo "FAIL $name"; failures=$((failures + 1)); fi
}
# kept N: the sample of scenario N is on the patient's pending tube, now live with day 4; the dated visit is archived.
kept() {
  echo "SELECT (SELECT visit_id FROM admin.sample WHERE id = '$(uid $(($1 + 4)))') = '$(uid $(($1 + 1)))'
      AND (SELECT day = 4 AND archived_at IS NULL FROM admin.visit WHERE id = '$(uid $(($1 + 1)))')
      AND (SELECT archived_at IS NOT NULL FROM admin.visit WHERE id = '$(uid $(($1 + 2)))')"
}

# ASTR3 (a): the order's link holds the dated visit it linked the sample to; a merge of that visit into the pending tube
# waits for it, then moves the sample too. Before 0067 the merge did not wait: the sample stayed on the archived visit.
draw 1000 P-71
session a "$AS_OP BEGIN; SELECT admin.assign_order_visits('$(uid 1003)'); SELECT public.wait_gate('a'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.merge_visits('$(uid 1001)', '$(uid 1002)', '$REASON');"
seen b Lock; open a
verdict "ASTR3: a merge waits for the link holding its tube and moves the linked sample to the kept tube" "$(kept 1000)" a b

# ASTR3 (b): the merge holds both tubes; the link waits for them, sees the dated one archived and links the sample to
# the tube that now has day 4.
draw 2000 P-72
session a "$AS_OP BEGIN; SELECT admin.merge_visits('$(uid 2001)', '$(uid 2002)', '$REASON'); SELECT public.wait_gate('a2'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.assign_order_visits('$(uid 2003)');"
seen b Lock; open a2
verdict "ASTR3: a link that waited for a merge resolves its target again and links to the live tube" "$(kept 2000)" a b

# ASTR10: a sample marked for the Atlas sits on the pending tube $(uid 3002) and its term names day 4, the day of the
# visit $(uid 3001). A third session holds that visit (FOR SHARE); the merge (keep day 4, drop the pending tube) and
# then the link (move the sample to day 4) queue behind it. Before 0067 the link held the sample while it waited, and
# the merge, first in the queue, took the visit and then wanted the sample: a deadlock.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 3000)', '$CL', 'P-73');
INSERT INTO admin.visit(id, client_id, patient_id, day, label) VALUES ('$(uid 3001)', '$CL', '$(uid 3000)', 4, 'Day 4');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 3002)', '$CL', '$(uid 3000)', '2099-03-01');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 3003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term, visit_id)
  VALUES ('$(uid 3004)', '$CL', '$(uid 3003)', 'Synthetic sample P-73', 'P-73', 'D4', '$(uid 3002)');
INSERT INTO admin.sample_destination(client_id, sample_id, destination, marked_by)
  VALUES ('$CL', '$(uid 3004)', 'behaviour_atlas', '$OP');
SQL
session c "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$(uid 3001)' FOR SHARE; SELECT public.wait_gate('c3'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.merge_visits('$(uid 3001)', '$(uid 3002)', '$REASON');"
seen a Lock
session b "$AS_OP SELECT admin.assign_order_visits('$(uid 3003)');"
seen b Lock; open c3
verdict "ASTR10: a merge and a link of the same sample, queued on its visit, end without a deadlock" \
  "SELECT (SELECT visit_id FROM admin.sample WHERE id = '$(uid 3004)') = '$(uid 3001)'
      AND (SELECT day = 4 AND archived_at IS NULL FROM admin.visit WHERE id = '$(uid 3001)')
      AND (SELECT archived_at IS NOT NULL FROM admin.visit WHERE id = '$(uid 3002)')" \
  a b c

# ASTR10 (0068), the order: the merge holds the sample of the dropped tube $(uid 4002), which came with order $(uid 4003),
# and waits for the kept tube $(uid 4001) (held FOR SHARE by a third session); the link of that order starts and waits
# for the sample. Then the merge copies the order onto the kept tube (a foreign key check, FOR KEY SHARE on the order).
# Before 0068 the link held the order FOR UPDATE: a deadlock. Now FOR NO KEY UPDATE (and the merge takes the client's
# lock first): both end, the sample on the kept tube.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 4000)', '$CL', 'P-74');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 4003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 4001)', '$CL', '$(uid 4000)', '2099-03-01');
INSERT INTO admin.visit(id, client_id, patient_id, day, label, order_id) VALUES ('$(uid 4002)', '$CL', '$(uid 4000)', 4, 'Day 4', '$(uid 4003)');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term, visit_id)
  VALUES ('$(uid 4004)', '$CL', '$(uid 4003)', 'Synthetic sample P-74', 'P-74', 'D4', '$(uid 4002)');
SQL
session c "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$(uid 4001)' FOR SHARE; SELECT public.wait_gate('c4'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.merge_visits('$(uid 4001)', '$(uid 4002)', '$REASON');"
seen a Lock
session b "$AS_OP SELECT admin.assign_order_visits('$(uid 4003)');"
seen b Lock; open c4
verdict "ASTR10: a merge that copies the order onto its kept tube and the link of that order end without a deadlock" \
  "SELECT (SELECT visit_id FROM admin.sample WHERE id = '$(uid 4004)') = '$(uid 4001)'
      AND (SELECT day = 4 AND order_id = '$(uid 4003)' AND archived_at IS NULL FROM admin.visit WHERE id = '$(uid 4001)')
      AND (SELECT archived_at IS NOT NULL FROM admin.visit WHERE id = '$(uid 4002)')" \
  a b c

# ASTR10 (0068), the visits: P-75 has day 1 $(uid 5002) and day 2 $(uid 5001) (UUID order: day 2 first). The link takes
# two new samples to them; the Atlas marking (auto_mark_atlas_samples) takes two other samples already on them. A third
# session holds day 1; the link queues on it first, then the marking. Before 0068 the link locked by day (day 1, then
# day 2) and the marking by UUID (day 2, then day 1): a deadlock. Now both lock in UUID order (and the marking takes the
# client's lock first).
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 5000)', '$CL', 'P-75');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid 5001)', '$CL', '$(uid 5000)', 2, '2099-03-02');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid 5002)', '$CL', '$(uid 5000)', 1, '2099-03-01');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 5003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term, visit_id, matrix) VALUES
  ('$(uid 5004)', '$CL', '$(uid 5003)', 'Synthetic P-75 day 1', 'P-75', 'D1', NULL, 'plasma'),
  ('$(uid 5005)', '$CL', '$(uid 5003)', 'Synthetic P-75 day 2', 'P-75', 'D2', NULL, 'plasma'),
  ('$(uid 5006)', '$CL', '$(uid 5003)', 'Synthetic P-75 day 1 cells', NULL, NULL, '$(uid 5002)', 'neutrophils'),
  ('$(uid 5007)', '$CL', '$(uid 5003)', 'Synthetic P-75 day 2 cells', NULL, NULL, '$(uid 5001)', 'neutrophils');
SQL
session c "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$(uid 5002)' FOR SHARE; SELECT public.wait_gate('c5'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.assign_order_visits('$(uid 5003)');"
seen a Lock
session b "$AS_OP SELECT admin.auto_mark_atlas_samples(ARRAY['$(uid 5006)', '$(uid 5007)']::uuid[]);"
seen b Lock; open c5
verdict "ASTR10: the link and the Atlas marking of two tubes lock them in one order and end without a deadlock" \
  "SELECT (SELECT visit_id FROM admin.sample WHERE id = '$(uid 5004)') = '$(uid 5002)'
      AND (SELECT visit_id FROM admin.sample WHERE id = '$(uid 5005)') = '$(uid 5001)'
      AND (SELECT count(*) = 2 FROM admin.sample_destination WHERE sample_id IN ('$(uid 5006)', '$(uid 5007)'))" \
  a b c

# ASTR17 (0068): a lab writer corrects the sample's PatientTerm (P-76 -> P-77) and holds the change; the link waits for
# the sample. Before 0068 the link had read the old term and linked the sample to P-76 after the correction committed.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 6000)', '$CL', 'P-76');
INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ('$(uid 6001)', '$CL', '$(uid 6000)', 4);
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 6003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term)
  VALUES ('$(uid 6004)', '$CL', '$(uid 6003)', 'Synthetic sample P-76', 'P-76', 'D4');
SQL
session c "BEGIN; UPDATE admin.sample SET patient_term = 'P-77' WHERE id = '$(uid 6004)'; SELECT public.wait_gate('c6'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.assign_order_visits('$(uid 6003)');"
seen a Lock; open c6
verdict "ASTR17: a link that waited for a correction of the PatientTerm links the sample to the corrected patient" \
  "SELECT (SELECT p.code FROM admin.sample x JOIN admin.visit v ON v.id = x.visit_id JOIN admin.patient p ON p.id = v.patient_id
            WHERE x.id = '$(uid 6004)') = 'P-77'" \
  a c

# ASTR22 (0068): P-78 has two pending tubes, received on 2099-03-01 ($(uid 7001), the order's reception day) and on
# 2099-03-02 ($(uid 7002)). A lab writer dates the second one day 4 by hand and holds it; the link of an order naming
# P-78 day 4 and P-79 day 4 waits. Before 0068 the link dated the first tube, collided with day 4 and aborted the whole
# order (P-79 unlinked). Now the link takes the tube dated day 4, and P-79 is linked.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 7000)', '$CL', 'P-78');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 7001)', '$CL', '$(uid 7000)', '2099-03-01');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 7002)', '$CL', '$(uid 7000)', '2099-03-02');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 7003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.shipment(client_id, order_id, carrier, condition, received_at) VALUES ('$CL', '$(uid 7003)', 'courier', 'ok', '2099-03-01 15:00:00+00');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term) VALUES
  ('$(uid 7004)', '$CL', '$(uid 7003)', 'Synthetic sample P-78', 'P-78', 'D4'),
  ('$(uid 7005)', '$CL', '$(uid 7003)', 'Synthetic sample P-79', 'P-79', 'D4');
SQL
session c "$AS_OP BEGIN; SELECT admin.set_visit_day('$(uid 7002)', 4, '$REASON'); SELECT public.wait_gate('c7'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.assign_order_visits('$(uid 7003)');"
seen a Lock; open c7
verdict "ASTR22: a day given meanwhile to another tube makes the link take that tube, and the rest of the order is linked" \
  "SELECT (SELECT visit_id FROM admin.sample WHERE id = '$(uid 7004)') = '$(uid 7002)'
      AND (SELECT day IS NULL FROM admin.visit WHERE id = '$(uid 7001)')
      AND (SELECT v.day = 4 FROM admin.sample x JOIN admin.visit v ON v.id = x.visit_id WHERE x.id = '$(uid 7005)')" \
  a c

# ASTR26 (0068): the merge's own refusal, forced, then its retry. The merge of $(uid 8002) into $(uid 8001) waits for the
# kept tube (held FOR SHARE); meanwhile a sample is linked to the kept tube and committed, and another session holds
# that sample. When the merge gets its tubes, the sample is held: it stops with 40001 ("try the merge again") instead
# of waiting. Once the sample is free, the same merge succeeds and moves it.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 8000)', '$CL', 'P-80');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 8001)', '$CL', '$(uid 8000)', '2099-03-01');
INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ('$(uid 8002)', '$CL', '$(uid 8000)', 4);
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 8003)', '$CL', '$STUDY', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name) VALUES ('$(uid 8004)', '$CL', '$(uid 8003)', 'Synthetic sample P-80');
SQL
session c "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$(uid 8001)' FOR SHARE; SELECT public.wait_gate('c8'); COMMIT;"
seen c Timeout
session a "$AS_OP SELECT admin.merge_visits('$(uid 8001)', '$(uid 8002)', '$REASON');"
seen a Lock
sql -c "UPDATE admin.sample SET visit_id = '$(uid 8001)' WHERE id = '$(uid 8004)'" >/dev/null
session h "BEGIN; SELECT 1 FROM admin.sample WHERE id = '$(uid 8004)' FOR UPDATE; SELECT public.wait_gate('h8'); COMMIT;"
seen h Timeout; open c8
verdict "ASTR26: a merge whose new sample is held by another session stops with 40001 and changes nothing" \
  "SELECT (SELECT archived_at IS NULL FROM admin.visit WHERE id = '$(uid 8002)')" \
  "a:try the merge again in a moment" c
open h8
session a "$AS_OP SELECT admin.merge_visits('$(uid 8001)', '$(uid 8002)', '$REASON');"
verdict "ASTR26: the same merge, tried again once the sample is free, succeeds" \
  "SELECT (SELECT archived_at IS NOT NULL FROM admin.visit WHERE id = '$(uid 8002)')
      AND (SELECT day = 4 FROM admin.visit WHERE id = '$(uid 8001)')
      AND (SELECT visit_id FROM admin.sample WHERE id = '$(uid 8004)') = '$(uid 8001)'" \
  a h

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
