#!/usr/bin/env bash
# Two- and three-session checks of 0083 and 0084 (reviews of 0082: W5 round 1 ASTR1, ASTR2, ASTR14; round 2 ASTR1 and
# ASTR14 in REPEATABLE READ, ASTR17, ASTR18) against a temporary local PostgreSQL. PGlite has one session, so these
# cannot run in the vitest suite (tube_location_partner_shipments_fixes.test.js and _round2.test.js cover the same rules
# one session at a time). Run by hand:
#
#   bash db/admin/test/tube_location_partner_shipments_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 17 or later) on PATH. The cluster lives in a new temporary folder,
# listens only on a Unix socket inside it, holds synthetic data only and is removed at the end. The sessions are paced
# by gates and observed locks, never by time (as one_draw_one_visit_two_sessions.sh): the script goes on only once the
# session it expects to wait is seen waiting for a lock, so a run where the second session never waits fails.
#
# ASTR18: as on staging and production (supabase/postgres, where the migration owner is not a superuser), the
# migrations are applied by lab_owner, a role with rolsuper = false (CREATEROLE, BYPASSRLS and the API roles, as
# Supabase's postgres role), and the sessions connect as lab_owner. Only the stubs of Supabase's own schemas (auth,
# storage) are made by the cluster's superuser, which also hands lab_owner what Supabase's postgres role has on them.
# 0077 alone revokes a membership granted by the bootstrap superuser, which a non-superuser cannot do: here it is
# applied by the superuser and its objects handed to lab_owner (a note is printed). The migrations up to 0082 run first;
# then data as 0082 left it (a tube that left in a shipment with its place still live) is written, and 0083 onward run
# over it.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/w5-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54335 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54335 PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
uid() { printf '00000000-0000-4000-8000-%012d' "$1"; }
OP=$(uid 3); CL=$(uid 100); CL2=$(uid 200); F1=$(uid 950); F2=$(uid 951)
# The lab operator, as the app calls the database (role authenticated, JWT subject).
AS_OP="SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$OP', false) IS NULL AS as_operator;"

sql -f "$here/auth_stub.sql" >/dev/null
sql -f "$here/pilot_stub.sql" >/dev/null
sql -f "$here/storage_stub.sql" >/dev/null
# The non-superuser owner of the migrations, with what Supabase's postgres role has on its own schemas.
sql >/dev/null <<'SQL'
CREATE ROLE lab_owner LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS;
GRANT CREATE ON DATABASE postgres TO lab_owner;
GRANT authenticated, anon, service_role, authenticator TO lab_owner WITH ADMIN OPTION;
GRANT USAGE, CREATE ON SCHEMA auth, storage, public TO lab_owner;
GRANT ALL ON ALL TABLES IN SCHEMA auth, storage, public TO lab_owner;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA auth, storage, public TO lab_owner;
DO $$ DECLARE t record; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'storage' LOOP
    EXECUTE format('ALTER TABLE storage.%I OWNER TO lab_owner', t.tablename);
  END LOOP;
END $$;
SQL
[ "$(sql -c "SELECT rolsuper FROM pg_roles WHERE rolname = 'lab_owner'")" = f ] || { echo "lab_owner is a superuser" >&2; exit 2; }
# Objects a superuser made in schema admin, handed to lab_owner (after 0077 only).
reown() {
  sql >/dev/null <<'SQL'
DO $$ DECLARE o record; BEGIN
  FOR o IN SELECT c.oid::regclass::text AS n, c.relkind FROM pg_class c
            WHERE c.relnamespace = 'admin'::regnamespace AND c.relowner = 'postgres'::regrole AND c.relkind IN ('r', 'v', 'm', 'S', 'p') LOOP
    EXECUTE format('ALTER %s %s OWNER TO lab_owner', CASE o.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END, o.n);
  END LOOP;
  FOR o IN SELECT p.oid::regprocedure::text AS n FROM pg_proc p WHERE p.pronamespace = 'admin'::regnamespace AND p.proowner = 'postgres'::regrole LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO lab_owner', o.n);
  END LOOP;
END $$;
SQL
}
# migrate FROM UNTIL: the migrations FROM <= name < UNTIL, as lab_owner.
migrate() {
  local f name
  for f in "$migrations"/*.sql; do
    name=$(basename "$f")
    [[ "$name" < "$1" || ! "$name" < "$2" ]] && continue
    if ! PGUSER=lab_owner sql --single-transaction -f "$f" >"$work/migrate.out" 2>&1; then
      if [[ "$name" == 0077_* ]] && grep -q "permission denied to revoke privileges granted by role" "$work/migrate.out"; then
        echo "NOTE: $name revokes a membership granted by the bootstrap superuser; applied here by the superuser"
        sql --single-transaction -f "$f" >/dev/null; reown; continue
      fi
      echo "migration $name failed as lab_owner (rolsuper = false):" >&2; cat "$work/migrate.out" >&2; exit 2
    fi
  done
}
migrate 0000 0083
sql >/dev/null <<SQL
INSERT INTO auth.users(id, email) VALUES ('$OP', 'operator@example.test');
INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ('$OP', 'operator', 'Synthetic operator');
INSERT INTO admin.client(id, name, kind) VALUES ('$CL', 'Synthetic Lab Alpha', 'pi_lab'), ('$CL2', 'Synthetic Company Beta', 'company');
INSERT INTO admin.freezer(id, name, temperature) VALUES ('$F1', 'Freezer F1', '-80 C'), ('$F2', 'Freezer F2', '-80 C');
-- ASTR18: as 0082 left it: tube $(uid 1701) left in shipment $(uid 1710) with its place in PRIOR-BOX A1 still live.
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 1700)', '$CL', 'P-78');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid 1701)', '$CL', '$(uid 1700)', 1, '2026-03-01');
INSERT INTO admin.storage_box_location(box, freezer_id) VALUES ('PRIOR-BOX', '$F1');
INSERT INTO admin.visit_box_position(id, client_id, visit_id, box, position) VALUES ('$(uid 1702)', '$CL', '$(uid 1701)', 'PRIOR-BOX', 'A1');
INSERT INTO admin.partner_shipment(id, created_by, partner, sent_on, carrier, packed_by) VALUES ('$(uid 1710)', '$OP', 'Synthetic Centre North', '2026-03-02', 'Synthetic Courier', '$OP');
INSERT INTO admin.partner_shipment_item(shipment_id, client_id, visit_id) VALUES ('$(uid 1710)', '$CL', '$(uid 1701)');
SQL
migrate 0083 9999
sql >/dev/null <<SQL
-- The script's gates: a session waits at gate NAME until the script opens it (a row of public.gate).
CREATE TABLE public.gate(name text PRIMARY KEY);
GRANT SELECT ON public.gate TO PUBLIC;
CREATE FUNCTION public.wait_gate(p_name text) RETURNS void LANGUAGE plpgsql AS \$\$
BEGIN
  -- At most 60 s: a gate never opened fails the session instead of hanging the script. A REPEATABLE READ transaction
  -- cannot see a gate opened after its snapshot: those wait on an advisory lock instead (hold_lock below).
  FOR i IN 1..3000 LOOP
    IF EXISTS (SELECT FROM public.gate WHERE name = p_name) THEN RETURN; END IF;
    PERFORM pg_sleep(0.02);
  END LOOP;
  RAISE EXCEPTION 'gate % was never opened', p_name;
END \$\$;
GRANT EXECUTE ON FUNCTION public.wait_gate(text) TO PUBLIC;
SQL

# session NAME SQL: run SQL now in its own psql session (application_name NAME), in the background.
session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$2" > "$work/$1.sql"
  ( set +e; PGAPPNAME=$1 PGUSER=lab_owner psql -X -q -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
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
# tube N CODE: patient $(uid N) with code CODE and its tube (visit) $(uid N+1) of day 1, received on 2026-03-01.
tube() {
  sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid "$1")', '$CL', '$2');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid $(($1 + 1)))', '$CL', '$(uid "$1")', 1, '2026-03-01');
SQL
}
# aliquot N: order $(uid N), sample $(uid N+1) and its aliquot $(uid N+2), in no box.
aliquot() {
  sql >/dev/null <<SQL
INSERT INTO admin."order"(id, client_id, title) VALUES ('$(uid "$1")', '$CL', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name) VALUES ('$(uid $(($1 + 1)))', '$CL', '$(uid "$1")', 'Synthetic sample $1');
INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ('$(uid $(($1 + 2)))', '$CL', '$(uid $(($1 + 1)))');
SQL
}
ship() { # ship PARTNER VISITS ALIQUOTS: admin.create_partner_shipment as the operator, sent on 2026-03-02.
  echo "SELECT admin.create_partner_shipment('$1', DATE '2026-03-02', 'Synthetic Courier', NULL, '$OP', '$2'::uuid[], '$3'::uuid[]);"
}
# setbox BOX FREEZER RACK SHOWN-FREEZER SHOWN-RACK (SQL literals): Storage's save of a box's place. 0084 (ASTR2) sends the
# place the form showed; before 0084 the function took three arguments.
if [ "$(sql -c "SELECT to_regprocedure('admin.set_box_location(text,uuid,uuid,uuid,uuid)') IS NOT NULL")" = t ]; then
  setbox() { echo "SELECT admin.set_box_location($1, $2, $3, $4, $5);"; }
else
  setbox() { echo "SELECT admin.set_box_location($1, $2, $3);"; }
fi

# ASTR1: two shipments of the same aliquot at once. The first holds the aliquot until it commits; the second waits for
# it, then sees the first one's line and is refused. Before 0083 both took the aliquot FOR SHARE, neither waited, and
# both recorded it.
aliquot 1000
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' '{}' "{$(uid 1002)}") SELECT public.wait_gate('a1'); COMMIT;"
seen a Timeout
session b "$AS_OP $(ship 'Synthetic Centre South' '{}' "{$(uid 1002)}")"
seen b Lock; open a1
verdict "ASTR1: two shipments of one aliquot at once: the second waits and is refused" \
  "SELECT (SELECT count(*) = 1 FROM admin.partner_shipment_item WHERE aliquot_id = '$(uid 1002)' AND archived_at IS NULL)
      AND (SELECT count(*) = 1 FROM admin.partner_shipment WHERE id <> '$(uid 1710)')" \
  a "b:already left in the shipment sent on 2026-03-02"

# ASTR1, the same for a tube (its visit was locked FOR UPDATE already in 0082; kept as a regression check).
tube 1100 P-71
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' "{$(uid 1101)}" '{}') SELECT public.wait_gate('a2'); COMMIT;"
seen a Timeout
session b "$AS_OP $(ship 'Synthetic Centre North' "{$(uid 1101)}" '{}')"
seen b Lock; open a2
verdict "ASTR1: two shipments of one tube at once: the second waits and is refused" \
  "SELECT count(*) = 1 FROM admin.partner_shipment_item WHERE visit_id = '$(uid 1101)' AND archived_at IS NULL" \
  a "b:already left in the shipment sent on 2026-03-02"

# ASTR2: two operators put tubes in a new box at once, in different freezers. The first one's freezer is kept; the
# second waits for the box, reads its row and is refused. Before 0083 the second one's ON CONFLICT DO UPDATE moved the
# box (and the first one's tube) to its own freezer. The second one writes the box in another case (ASTR3: one box).
tube 1200 P-72
tube 1210 P-73
session a "$AS_OP BEGIN; SELECT admin.set_visit_location('$(uid 1201)', '$F1', 'NEW-BOX', 'A1'); SELECT public.wait_gate('a3'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.set_visit_location('$(uid 1211)', '$F2', 'new-box', 'B1');"
seen b Lock; open a3
verdict "ASTR2: a new box placed in two freezers at once keeps the first one's freezer; the second is refused" \
  "SELECT (SELECT count(*) = 1 AND bool_and(freezer_id = '$F1') FROM admin.storage_box_location WHERE upper(box) = 'NEW-BOX')
      AND (SELECT count(*) = 1 FROM admin.visit_box_position WHERE visit_id = '$(uid 1201)' AND archived_at IS NULL)
      AND (SELECT count(*) = 0 FROM admin.visit_box_position WHERE visit_id = '$(uid 1211)')" \
  a "b:Box NEW-BOX is in freezer Freezer F1; choose that freezer or another box"

# ASTR2, through Receive a tube: the same race between two receptions (admin.receive_tube with a place), of two clients
# (one client's receptions already take turns on its people lock) and the box written the same way: before 0083 the
# second waited for the first one's new catalog row, then overwrote its freezer (ON CONFLICT DO UPDATE).
session a "$AS_OP BEGIN; SELECT admin.receive_tube(p_client_id => '$CL', p_code => 'P-74', p_day => 1, p_received_on => DATE '2026-03-01', p_freezer_id => '$F1', p_box => 'NEW-BOX-2', p_position => 'A1'); SELECT public.wait_gate('a4'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.receive_tube(p_client_id => '$CL2', p_code => 'P-75', p_day => 1, p_received_on => DATE '2026-03-01', p_freezer_id => '$F2', p_box => 'NEW-BOX-2', p_position => 'B1');"
seen b Lock; open a4
verdict "ASTR2: two receptions placing tubes in one new box in two freezers: the first one's freezer is kept" \
  "SELECT (SELECT count(*) = 1 AND bool_and(freezer_id = '$F1') FROM admin.storage_box_location WHERE upper(box) = 'NEW-BOX-2')
      AND NOT EXISTS (SELECT FROM admin.patient WHERE code = 'P-75')" \
  a "b:Box NEW-BOX-2 is in freezer Freezer F1"

# ASTR14: Storage clears a box's freezer while a tube is being placed in it. Storage waits for the box, sees the tube
# and is refused; the box keeps its freezer.
tube 1300 P-76
session a "$AS_OP BEGIN; SELECT admin.set_visit_location('$(uid 1301)', '$F1', 'BOX-R', 'A1'); SELECT public.wait_gate('a5'); COMMIT;"
seen a Timeout
session b "$AS_OP $(setbox "'box-r'" NULL NULL "'$F1'" NULL)"
seen b Lock; open a5
verdict "ASTR14: clearing the freezer of a box while a tube goes into it waits and is refused" \
  "SELECT count(*) = 1 AND bool_and(freezer_id = '$F1') FROM admin.storage_box_location WHERE upper(box) = 'BOX-R'" \
  a "b:holds received tubes"

# ---------------------------------------------------------------- 0084 (round 2)

# ASTR18: over data as 0082 left it, the place of the tube that had left in a live shipment is archived 'shipped' and
# its cell is free; the migrations ran as lab_owner (rolsuper = false).
verdict "ASTR18: 0083 and 0084 applied by a non-superuser owner over 0082's live data archive the shipped tube's place" \
  "SELECT (SELECT archived_reason = 'shipped' FROM admin.visit_box_position WHERE id = '$(uid 1702)')
      AND (SELECT rolsuper = false FROM pg_roles r JOIN pg_proc p ON p.proowner = r.oid WHERE p.oid = 'admin.create_partner_shipment(text,date,text,text,uuid,uuid[],uuid[])'::regprocedure)"

# ASTR1 in REPEATABLE READ: the second shipment's snapshot is taken while the first one is still open, so it cannot see
# the first one's line; it waits for the aliquot, then its own check finds nothing. The unique live line (0084) refuses
# it; before 0084 both shipments recorded the aliquot.
aliquot 1400
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' '{}' "{$(uid 1402)}") SELECT public.wait_gate('a6'); COMMIT;"
seen a Timeout
session b "$AS_OP BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT count(*) FROM admin.partner_shipment_item; $(ship 'Synthetic Centre South' '{}' "{$(uid 1402)}") COMMIT;"
seen b Lock; open a6
verdict "ASTR1: two shipments of one aliquot in REPEATABLE READ: the second is refused" \
  "SELECT count(*) = 1 FROM admin.partner_shipment_item WHERE aliquot_id = '$(uid 1402)' AND archived_at IS NULL" \
  a "b:already left in"

# ASTR14 in REPEATABLE READ: Storage read box BOX-P (in F1) and is about to clear its freezer; meanwhile a tube goes
# into the box and commits. Its placement raised the box's version (0084), so Storage's save fails on the changed row
# instead of clearing the freezer of a box it cannot see the tube in. Before 0084 the freezer was cleared.
tube 1500 P-79
sql -c "INSERT INTO admin.storage_box_location(box, freezer_id) VALUES ('BOX-P', '$F1')" >/dev/null
# Session h holds advisory lock 4207 until gate h7 opens; b, in REPEATABLE READ, waits on that lock after its snapshot.
session h "SELECT pg_advisory_lock(4207); SELECT public.wait_gate('h7');"
seen h Timeout
session b "$AS_OP BEGIN ISOLATION LEVEL REPEATABLE READ; SELECT count(*) FROM admin.storage_box_location; SELECT pg_advisory_xact_lock(4207); $(setbox "'box-p'" NULL NULL "'$F1'" NULL) COMMIT;"
seen b Lock
session a "$AS_OP SELECT admin.set_visit_location('$(uid 1501)', '$F1', 'BOX-P', 'A1');"
wait "$(cat "$work/a.pid")" || true
open h7
verdict "ASTR14: a freezer cleared in REPEATABLE READ after a tube went into the box is refused" \
  "SELECT (SELECT freezer_id = '$F1' FROM admin.storage_box_location WHERE box = 'BOX-P')
      AND (SELECT count(*) = 1 FROM admin.visit_box_position WHERE visit_id = '$(uid 1501)' AND archived_at IS NULL)" \
  a h "b:could not serialize access"

# ASTR17, three sessions: a tube page holds tube V1 (as set_visit_location does once it locked it) and waits at a gate;
# a merge of V1 and V2 locks the sample drawn at V1 and waits for V1; Receive shipment checks that sample in to BOX-Q
# A1. Before 0084 it took the cell's lock and then waited for the sample (its foreign key), so when the tube page went
# on to the same cell the three waited for each other and PostgreSQL aborted one. With 0084 Receive shipment waits for
# the sample before the cell: the tube page takes the cell, the merge follows, and the check-in is refused (the cell
# is taken).
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 1600)', '$CL', 'P-80');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid 1601)', '$CL', '$(uid 1600)', 1, '2026-03-01');
INSERT INTO admin.visit(id, client_id, patient_id, received_on) VALUES ('$(uid 1602)', '$CL', '$(uid 1600)', '2026-03-02');
INSERT INTO admin."order"(id, client_id, title) VALUES ('$(uid 1610)', '$CL', 'Synthetic order');
INSERT INTO admin.shipment(id, client_id, order_id, carrier, condition, received_at) VALUES ('$(uid 1611)', '$CL', '$(uid 1610)', 'courier', 'ok', now());
INSERT INTO admin.sample(id, client_id, order_id, shipment_id, full_name, visit_id) VALUES ('$(uid 1612)', '$CL', '$(uid 1610)', '$(uid 1611)', 'Synthetic drawn sample', '$(uid 1601)');
SQL
code=$(sql -c "SELECT sample_code FROM admin.sample WHERE id = '$(uid 1612)'")
session t "BEGIN; SELECT 1 FROM admin.visit WHERE id = '$(uid 1601)' FOR UPDATE; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$OP', true) IS NULL; SELECT public.wait_gate('t8'); SELECT admin.set_visit_location('$(uid 1601)', '$F1', 'BOX-Q', 'A1'); COMMIT;"
seen t Timeout
session m "$AS_OP SELECT admin.merge_visits('$(uid 1601)', '$(uid 1602)', 'Synthetic duplicate of the same draw');"
seen m Lock
session c "$AS_OP SELECT admin.check_in_tube('$(uid 1611)', '$code', 'intact', 'BOX-Q', 'A1', NULL);"
seen c Lock; open t8
verdict "ASTR17: merge, tube page and Receive shipment on one sample and one cell: no deadlock; the check-in finds the cell taken" \
  "SELECT (SELECT count(*) = 1 FROM admin.visit_box_position WHERE visit_id = '$(uid 1601)' AND archived_at IS NULL)
      AND (SELECT archived_at IS NOT NULL FROM admin.visit WHERE id = '$(uid 1602)')
      AND NOT EXISTS (SELECT FROM admin.shipment_tube WHERE sample_id = '$(uid 1612)')" \
  t m "c:holds a received tube"

# 0089: archiving a shipment recorded by mistake and confirming its receipt, at once. Both lock the shipment's row: the
# second waits for the first, then is refused, so one shipment is never both archived and confirmed.
tube 1800 P-81
tube 1810 P-82
s1=$(sql -c "$AS_OP $(ship 'Synthetic Centre North' "{$(uid 1801)}" '{}')" | tail -1)
s2=$(sql -c "$AS_OP $(ship 'Synthetic Centre North' "{$(uid 1811)}" '{}')" | tail -1)
session a "$AS_OP BEGIN; SELECT admin.archive_partner_shipment('$s1', 'Synthetic shipment recorded twice'); SELECT public.wait_gate('a9'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.confirm_partner_shipment_receipt('$s1', DATE '2026-03-04', 'Synthetic desk');"
seen b Lock; open a9
verdict "0089: archive and confirm one shipment at once: the confirmation waits and is refused" \
  "SELECT archived_at IS NOT NULL AND receipt_confirmed_on IS NULL
          AND NOT EXISTS (SELECT FROM admin.partner_shipment_item WHERE shipment_id = '$s1' AND archived_at IS NULL)
     FROM admin.partner_shipment WHERE id = '$s1'" \
  a "b:This shipment is archived"
session a "$AS_OP BEGIN; SELECT admin.confirm_partner_shipment_receipt('$s2', DATE '2026-03-04', 'Synthetic desk'); SELECT public.wait_gate('a10'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.archive_partner_shipment('$s2', 'Synthetic shipment recorded twice');"
seen b Lock; open a10
verdict "0089: confirm and archive one shipment at once: the archive waits and is refused" \
  "SELECT archived_at IS NULL AND receipt_confirmed_on = DATE '2026-03-04'
          AND EXISTS (SELECT FROM admin.partner_shipment_item WHERE shipment_id = '$s2' AND archived_at IS NULL)
     FROM admin.partner_shipment WHERE id = '$s2'" \
  a "b:confirmed the receipt of this shipment"

# 0091: a sample never moves to a tube received after one of its aliquots left (admin.refuse_sample_after_shipment).
# (a) A reception date written while the sample moves to that tube: the move waits for the date (the tube's row: the
# foreign key's lock, since received_on is in a unique index, and the trigger's FOR SHARE), then sees it and is refused.
tube 1900 P-83
aliquot 1910
sql >/dev/null <<SQL
UPDATE admin.sample SET visit_id = '$(uid 1901)' WHERE id = '$(uid 1911)';
INSERT INTO admin.visit(id, client_id, patient_id, day) VALUES ('$(uid 1905)', '$CL', '$(uid 1900)', 2);
SQL
sql -c "$AS_OP $(ship 'Synthetic Centre North' '{}' "{$(uid 1912)}")" >/dev/null
session a "BEGIN; UPDATE admin.visit SET received_on = DATE '2026-03-03' WHERE id = '$(uid 1905)'; SELECT public.wait_gate('a11'); COMMIT;"
seen a Timeout
session b "UPDATE admin.sample SET visit_id = '$(uid 1905)' WHERE id = '$(uid 1911)';"
seen b Lock; open a11
verdict "0091: a reception date and a sample's move to that tube at once: the move waits and is refused" \
  "SELECT visit_id = '$(uid 1901)' FROM admin.sample WHERE id = '$(uid 1911)'" \
  a "b:left for the partner centre before this tube was received"
# (b) A shipment of a sample's aliquot recorded while the sample is drawn at a tube received after it: the shipment
# holds the sample (FOR SHARE, before its tubes), the link waits for it, then sees it and is refused.
aliquot 1920
tube 1930 P-84
sql -c "UPDATE admin.visit SET received_on = DATE '2026-03-03' WHERE id = '$(uid 1931)'" >/dev/null
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' '{}' "{$(uid 1922)}") SELECT public.wait_gate('a12'); COMMIT;"
seen a Timeout
session b "UPDATE admin.sample SET visit_id = '$(uid 1931)' WHERE id = '$(uid 1921)';"
seen b Lock; open a12
verdict "0091: a shipment of an aliquot and its sample's link to a later tube at once: the link waits and is refused" \
  "SELECT (SELECT visit_id IS NULL FROM admin.sample WHERE id = '$(uid 1921)')
      AND EXISTS (SELECT FROM admin.partner_shipment_item WHERE aliquot_id = '$(uid 1922)' AND archived_at IS NULL)" \
  a "b:left for the partner centre before this tube was received"

# (c) The order's link holds two samples (FOR NO KEY UPDATE, in id order) and draws them at a tube received after the
# date sent of a shipment recorded meanwhile with both their aliquots: the shipment waits for the samples (FOR SHARE,
# in id order: no wait cycle), then checks the tube they are drawn at now (0084, ASTR8) and is refused. Without the
# samples' lock it read them undrawn and both committed.
aliquot 1940
sql >/dev/null <<SQL
INSERT INTO admin.sample(id, client_id, order_id, full_name) VALUES ('$(uid 1943)', '$CL', '$(uid 1940)', 'Synthetic sample 1940 b');
INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ('$(uid 1944)', '$CL', '$(uid 1943)');
SQL
tube 1950 P-85
sql -c "UPDATE admin.visit SET received_on = DATE '2026-03-03' WHERE id = '$(uid 1951)'" >/dev/null
session a "BEGIN; SELECT FROM admin.sample WHERE id IN ('$(uid 1941)', '$(uid 1943)') ORDER BY id FOR NO KEY UPDATE; UPDATE admin.sample SET visit_id = '$(uid 1951)' WHERE id = '$(uid 1941)'; SELECT public.wait_gate('a13'); UPDATE admin.sample SET visit_id = '$(uid 1951)' WHERE id = '$(uid 1943)'; COMMIT;"
seen a Timeout
both="{$(uid 1942),$(uid 1944)}"
session b "$AS_OP $(ship 'Synthetic Centre North' '{}' "$both")"
seen b Lock; open a13
verdict "0091: the order's link draws two samples while their aliquots are shipped: the shipment waits, checks the new tube and is refused" \
  "SELECT NOT EXISTS (SELECT FROM admin.partner_shipment_item WHERE aliquot_id IN ('$(uid 1942)', '$(uid 1944)'))
      AND (SELECT count(*) = 2 FROM admin.sample WHERE id IN ('$(uid 1941)', '$(uid 1943)') AND visit_id = '$(uid 1951)')" \
  a "b:comes from a tube received on"

# 0092: a shipment locks its aliquots FOR NO KEY UPDATE: a batch's injection, whose foreign key takes the aliquot FOR
# KEY SHARE, does not wait for it (with FOR UPDATE it did, and a batch taking several aliquots in another order could
# make a wait cycle with the shipment).
aliquot 1960
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' '{}' "{$(uid 1962)}") SELECT public.wait_gate('a14'); COMMIT;"
seen a Timeout
session b "BEGIN; SELECT FROM admin.aliquot WHERE id = '$(uid 1962)' FOR KEY SHARE; COMMIT;"
for i in $(seq 1 200); do [ -f "$work/b.rc" ] && break; sleep 0.05; done
[ -f "$work/b.rc" ] || problems+=("session b waited for the shipment's lock on the aliquot")
open a14
verdict "0092: a foreign key's lock on an aliquot (a batch's injection) does not wait for a shipment holding it" \
  "SELECT EXISTS (SELECT FROM admin.partner_shipment_item WHERE aliquot_id = '$(uid 1962)' AND archived_at IS NULL)" \
  a b

# 0093 (review of 0091, round 2, H1): the order's link works only on the samples it locked. Order $(uid 2000) has an
# archived sample L $(uid 2001) and a live one H $(uid 2003) of a new patient P-86 (L before H in id order), each with
# an aliquot. A third session holds an uncommitted P-86 (the patients' unique index), so the link, having locked H,
# waits while it resolves the patient. L is restored meanwhile, and a shipment of both aliquots takes L (FOR SHARE) and
# waits for H. Then the third session rolls back. Before 0093 the link read L again, linked it and waited for the
# shipment: a wait cycle, and PostgreSQL aborted one of them (40P01). Now L is left for the next link: both end.
sql >/dev/null <<SQL
INSERT INTO admin.study(id, client_id, title) VALUES ('$(uid 1990)', '$CL', 'Synthetic follow-up');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 2000)', '$CL', '$(uid 1990)', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term) VALUES
  ('$(uid 2001)', '$CL', '$(uid 2000)', 'Synthetic sample L', 'P-86', 'D1'),
  ('$(uid 2003)', '$CL', '$(uid 2000)', 'Synthetic sample H', 'P-86', 'D1');
INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ('$(uid 2002)', '$CL', '$(uid 2001)'), ('$(uid 2004)', '$CL', '$(uid 2003)');
UPDATE admin.sample SET archived_at = now(), archived_reason = 'Synthetic duplicate' WHERE id = '$(uid 2001)';
SQL
session c "BEGIN; INSERT INTO admin.patient(client_id, code) VALUES ('$CL', 'P-86'); SELECT public.wait_gate('c15'); ROLLBACK;"
seen c Timeout
# The link's answer counts only the samples it locked: H linked, the restored L in no list.
session a "$AS_OP DO \$\$ DECLARE r jsonb := admin.assign_order_visits('$(uid 2000)'); BEGIN
  IF r->>'linked' <> '1' OR r->'without_patient' <> '[]'::jsonb OR r->'without_day' <> '[]'::jsonb OR r ? 'refused' THEN
    RAISE EXCEPTION 'unexpected answer: %', r; END IF; END \$\$;"
seen a Lock
sql -c "UPDATE admin.sample SET archived_at = NULL, archived_reason = NULL WHERE id = '$(uid 2001)'" >/dev/null
both="{$(uid 2002),$(uid 2004)}"
session b "$AS_OP $(ship 'Synthetic Centre North' '{}' "$both")"
seen b Lock; open c15
verdict "0093: a sample restored while the order's link resolves its patients waits for the next link: no wait cycle with a shipment" \
  "SELECT (SELECT visit_id IS NULL FROM admin.sample WHERE id = '$(uid 2001)')
      AND (SELECT p.code = 'P-86' AND v.day = 1 FROM admin.sample x JOIN admin.visit v ON v.id = x.visit_id
            JOIN admin.patient p ON p.id = v.patient_id WHERE x.id = '$(uid 2003)')
      AND (SELECT count(*) = 2 FROM admin.partner_shipment_item WHERE aliquot_id IN ('$(uid 2002)', '$(uid 2004)') AND archived_at IS NULL)" \
  a b c

# 0093 (review of 0091, round 2, #12): the real calls, the aliquots in the opposite id order to their samples. The
# shipment of both aliquots holds the samples (FOR SHARE); the order's link waits for them, then finds that the
# aliquots left before P-87's tube of day 1 was received: both samples are refused and stay where they were, and the
# refusals are kept for the lab.
sql >/dev/null <<SQL
INSERT INTO admin.patient(id, client_id, code) VALUES ('$(uid 2010)', '$CL', 'P-87');
INSERT INTO admin.visit(id, client_id, patient_id, day, received_on) VALUES ('$(uid 2011)', '$CL', '$(uid 2010)', 1, '2026-03-03');
INSERT INTO admin."order"(id, client_id, study_id, title) VALUES ('$(uid 2012)', '$CL', '$(uid 1990)', 'Synthetic order');
INSERT INTO admin.sample(id, client_id, order_id, full_name, patient_term, time_point_term) VALUES
  ('$(uid 2013)', '$CL', '$(uid 2012)', 'Synthetic sample 2013', 'P-87', 'D1'),
  ('$(uid 2014)', '$CL', '$(uid 2012)', 'Synthetic sample 2014', 'P-87', 'D1');
INSERT INTO admin.aliquot(id, client_id, sample_id) VALUES ('$(uid 2016)', '$CL', '$(uid 2013)'), ('$(uid 2015)', '$CL', '$(uid 2014)');
SQL
both="{$(uid 2015),$(uid 2016)}"
session a "$AS_OP BEGIN; $(ship 'Synthetic Centre North' '{}' "$both") SELECT public.wait_gate('a16'); COMMIT;"
seen a Timeout
session b "$AS_OP SELECT admin.assign_order_visits('$(uid 2012)');"
seen b Lock; open a16
verdict "0093: a shipment and the order's link (the real calls, aliquots in the opposite id order): the link waits, refuses both samples and keeps the refusals" \
  "SELECT (SELECT count(*) = 2 FROM admin.sample WHERE id IN ('$(uid 2013)', '$(uid 2014)') AND visit_id IS NULL)
      AND (SELECT count(*) = 2 FROM admin.sample_link_refusal WHERE sample_id IN ('$(uid 2013)', '$(uid 2014)') AND cleared_at IS NULL
             AND reason LIKE 'An aliquot of this sample left for the partner centre before this tube was received%' AND refused_by = '$OP')
      AND (SELECT count(*) = 2 FROM admin.partner_shipment_item WHERE aliquot_id IN ('$(uid 2015)', '$(uid 2016)') AND archived_at IS NULL)" \
  a b

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
