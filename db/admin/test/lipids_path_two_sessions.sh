#!/usr/bin/env bash
# Two-session checks of 0072 (lipids path data fixes), 0073 and 0074 (rounds 1 and 2 of its review) against a temporary local PostgreSQL. PGlite has one session, so
# these cannot run in the vitest suite (lipids_path_fixes.test.js covers the same rules one session at a time). Run by
# hand:
#
#   bash db/admin/test/lipids_path_two_sessions.sh [migrations-folder]
#
# Needs initdb, pg_ctl, postgres and psql (PostgreSQL 17 or later) on PATH. The cluster lives in a new temporary
# folder, listens only on a Unix socket inside it, holds synthetic data only and is removed at the end. Same pattern as
# patient_rule_two_sessions.sh. Exit status 1 if any scenario fails.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
migrations=$(cd "${1:-$here/../migrations}" && pwd)
for tool in initdb pg_ctl postgres psql; do
  command -v "$tool" >/dev/null || { echo "missing $tool on PATH" >&2; exit 2; }
done

work=$(mktemp -d /tmp/lipids-2s.XXXXXX)
cleanup() { pg_ctl -D "$work/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

initdb -D "$work/data" -U postgres -A trust -E UTF8 --no-locale >/dev/null
pg_ctl -D "$work/data" -l "$work/server.log" -w \
  -o "-c listen_addresses='' -k $work -p 54331 -c deadlock_timeout=200ms -c lock_timeout=20s" start >/dev/null
export PGHOST=$work PGPORT=54331 PGUSER=postgres PGDATABASE=postgres PGOPTIONS="-c client_min_messages=warning"

sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
OP=00000000-0000-4000-8000-000000000003
AD=00000000-0000-4000-8000-000000000002
CL=00000000-0000-4000-8000-000000000100
O1=00000000-0000-4000-8000-000000000301
O2=00000000-0000-4000-8000-000000000302
B1=00000000-0000-4000-8000-000000000401
V1=00000000-0000-4000-8000-000000000402
O3=00000000-0000-4000-8000-000000000303
O4=00000000-0000-4000-8000-000000000304
B2=00000000-0000-4000-8000-000000000411
V2=00000000-0000-4000-8000-000000000412
SHA_A=$(printf 'a%.0s' {1..64}); SHA_B=$(printf 'b%.0s' {1..64})
# 0073 (round 1 of the review of 0072): orders 5-11 and batches B3 (exported), B4 and B6 (acquired).
O5=00000000-0000-4000-8000-000000000305; O6=00000000-0000-4000-8000-000000000306; O7=00000000-0000-4000-8000-000000000307
O9=00000000-0000-4000-8000-000000000309; O10=00000000-0000-4000-8000-000000000310; O11=00000000-0000-4000-8000-000000000311
B3=00000000-0000-4000-8000-000000000421; V3=00000000-0000-4000-8000-000000000422
B4=00000000-0000-4000-8000-000000000431; V4=00000000-0000-4000-8000-000000000432
B6=00000000-0000-4000-8000-000000000441; V6=00000000-0000-4000-8000-000000000442
# 0074 (round 2): orders 12 and 13, batches B5 (acquired), B7 and B8 (planned).
O12=00000000-0000-4000-8000-000000000312; O13=00000000-0000-4000-8000-000000000313
B5=00000000-0000-4000-8000-000000000451; V5=00000000-0000-4000-8000-000000000452
B7=00000000-0000-4000-8000-000000000461; V7=00000000-0000-4000-8000-000000000462
B8=00000000-0000-4000-8000-000000000471; V8=00000000-0000-4000-8000-000000000472
as_user() { echo "SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '$1', false) IS NULL AS as_user;"; }

sql -f "$here/auth_stub.sql" >/dev/null
sql -f "$here/pilot_stub.sql" >/dev/null
sql -f "$here/storage_stub.sql" >/dev/null
for f in "$migrations"/*.sql; do sql --single-transaction -f "$f" >/dev/null; done
# Two orders of one client, one sample each, in batch B1 (acquired); two more in batch B2; as the migration owner.
sql >/dev/null <<SQL
INSERT INTO auth.users(id, email) VALUES ('$OP', 'operator@example.test'), ('$AD', 'admin@example.test');
INSERT INTO admin.lab_staff(user_id, role, display_name) VALUES ('$OP', 'operator', 'Synthetic operator'), ('$AD', 'admin', 'Synthetic admin');
INSERT INTO admin.client(id, name, kind) VALUES ('$CL', 'Synthetic Lab Alpha', 'pi_lab');
INSERT INTO admin."order"(id, client_id, title, stage) VALUES ('$O1', '$CL', 'Synthetic one', 'acquired'), ('$O2', '$CL', 'Synthetic two', 'acquired'),
  ('$O3', '$CL', 'Synthetic three', 'acquired'), ('$O4', '$CL', 'Synthetic four', 'acquired');
INSERT INTO admin.sample(client_id, order_id, full_name) VALUES ('$CL', '$O1', 'Synthetic 1'), ('$CL', '$O2', 'Synthetic 2'),
  ('$CL', '$O3', 'Synthetic 3'), ('$CL', '$O4', 'Synthetic 4');
INSERT INTO admin.aliquot(client_id, sample_id) SELECT client_id, id FROM admin.sample;
INSERT INTO admin.batch(id, name, status) VALUES ('$B1', 'B2026-901', 'acquired'), ('$B2', 'B2026-902', 'acquired');
INSERT INTO admin.batch_version(id, batch_id, version) VALUES ('$V1', '$B1', 1), ('$V2', '$B2', 1);
INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, status)
  SELECT CASE WHEN s.order_id IN ('$O1', '$O2') THEN '$V1'::uuid ELSE '$V2'::uuid END,
         row_number() OVER (PARTITION BY s.order_id IN ('$O1', '$O2') ORDER BY s.full_name), 'Unknown', s.sample_code, s.client_id, a.id, 'acquired'
    FROM admin.sample s JOIN admin.aliquot a ON a.sample_id = s.id;
-- 0073: O5 in B3 (sequence exported), O6 and O7 in B4 (acquired), O9 in B6 (acquired); O10 and O11 registered, in no batch.
INSERT INTO admin."order"(id, client_id, title, stage) VALUES ('$O5', '$CL', 'Synthetic five', 'sequence_exported'),
  ('$O6', '$CL', 'Synthetic six', 'acquired'), ('$O7', '$CL', 'Synthetic seven', 'acquired'), ('$O9', '$CL', 'Synthetic nine', 'acquired'),
  ('$O10', '$CL', 'Synthetic ten', 'registered'), ('$O11', '$CL', 'Synthetic eleven', 'registered');
INSERT INTO admin.sample(client_id, order_id, full_name) VALUES ('$CL', '$O5', 'Synthetic 5'), ('$CL', '$O6', 'Synthetic 6'),
  ('$CL', '$O7', 'Synthetic 7'), ('$CL', '$O9', 'Synthetic 9');
INSERT INTO admin.aliquot(client_id, sample_id) SELECT client_id, id FROM admin.sample WHERE order_id IN ('$O5', '$O6', '$O7', '$O9');
INSERT INTO admin.batch(id, name, status) VALUES ('$B3', 'B2026-903', 'sequence_exported'), ('$B4', 'B2026-904', 'acquired'), ('$B6', 'B2026-906', 'acquired');
INSERT INTO admin.batch_version(id, batch_id, version) VALUES ('$V3', '$B3', 1), ('$V4', '$B4', 1), ('$V6', '$B6', 1);
INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, status)
  SELECT CASE s.order_id WHEN '$O5' THEN '$V3'::uuid WHEN '$O9' THEN '$V6'::uuid ELSE '$V4'::uuid END,
         row_number() OVER (PARTITION BY s.order_id IN ('$O6', '$O7') ORDER BY s.full_name), 'Unknown', s.sample_code, s.client_id, a.id,
         CASE s.order_id WHEN '$O5' THEN 'planned' ELSE 'acquired' END
    FROM admin.sample s JOIN admin.aliquot a ON a.sample_id = s.id WHERE s.order_id IN ('$O5', '$O6', '$O7', '$O9');
UPDATE admin.batch_version SET exported_at = now(), sequence_sha256 = '$SHA_A' WHERE id IN ('$V3', '$V4', '$V6');
-- 0074: order O12 in batch B5 (acquired), O13 registered with one sample, batches B7 and B8 planned (no sample yet).
INSERT INTO admin."order"(id, client_id, title, stage) VALUES ('$O12', '$CL', 'Synthetic twelve', 'acquired'), ('$O13', '$CL', 'Synthetic thirteen', 'registered');
INSERT INTO admin.sample(client_id, order_id, full_name) VALUES ('$CL', '$O12', 'Synthetic 12'), ('$CL', '$O13', 'Synthetic 13');
INSERT INTO admin.aliquot(client_id, sample_id) SELECT client_id, id FROM admin.sample WHERE order_id IN ('$O12', '$O13');
INSERT INTO admin.batch(id, name, status) VALUES ('$B5', 'B2026-905', 'acquired'), ('$B7', 'B2026-907', 'planned'), ('$B8', 'B2026-908', 'planned');
INSERT INTO admin.batch_version(id, batch_id, version) VALUES ('$V5', '$B5', 1), ('$V7', '$B7', 1), ('$V8', '$B8', 1);
INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, status)
  SELECT '$V5', 1, 'Unknown', s.sample_code, s.client_id, a.id, 'acquired'
    FROM admin.sample s JOIN admin.aliquot a ON a.sample_id = s.id WHERE s.order_id = '$O12';
UPDATE admin.batch_version SET exported_at = now(), sequence_sha256 = '$SHA_A' WHERE id = '$V5';
-- ASTR12: an address counter whose hour ended (a purge removes it).
INSERT INTO admin.public_rate_limit(scope, key_hash, window_start, hits)
  VALUES ('access_request:ip', encode(sha256(convert_to('198.51.100.8', 'UTF8')), 'hex'), now() - interval '2 hours', 5);
-- Test-only hooks (this temporary cluster only). test_wait_for(app) is the barrier that proves two sessions overlap
-- (review of 0073, ASTR21): it returns once the session named app waits on a lock, and fails ("no overlap") after 5 s.
-- A session that sets test.wait_for runs it inside its own statement: after a results file row is written (holding
-- its locks), before a review row is written, or before a counter is purged.
CREATE FUNCTION public.test_wait_for(app text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS \$\$
DECLARE t0 timestamptz := clock_timestamp();
BEGIN
  LOOP
    PERFORM pg_stat_clear_snapshot(); -- the activity view is read once per transaction otherwise
    IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = app AND wait_event_type = 'Lock') THEN RETURN true; END IF;
    IF clock_timestamp() - t0 > interval '5 seconds' THEN RAISE EXCEPTION 'no overlap: session % never waited for a lock', app; END IF;
    PERFORM pg_sleep(0.05);
  END LOOP;
END \$\$;
CREATE FUNCTION public.test_barrier() RETURNS trigger LANGUAGE plpgsql AS \$\$
BEGIN
  IF coalesce(current_setting('test.wait_for', true), '') <> '' THEN PERFORM public.test_wait_for(current_setting('test.wait_for')); END IF;
  RETURN coalesce(NEW, OLD);
END \$\$;
CREATE TRIGGER zzzz_test_barrier AFTER INSERT ON admin.result_file FOR EACH ROW EXECUTE FUNCTION public.test_barrier();
CREATE TRIGGER aaa_test_barrier BEFORE INSERT ON admin.result_review FOR EACH ROW EXECUTE FUNCTION public.test_barrier();
CREATE TRIGGER aaa_test_barrier BEFORE DELETE ON admin.public_rate_limit FOR EACH ROW EXECUTE FUNCTION public.test_barrier();
-- The TXTs under review: the author's objects at reserved paths (0073, ASTR1), one per tag (obj_path below).
INSERT INTO storage.objects(bucket_id, name, owner, metadata)
  SELECT 'admin-files', o.client_id || '/' || o.code || '/00000000-0000-4000-8000-0000000009' || t.tag
         || '/00000000-0000-4000-8000-0000000009' || t.tag || '-' || t.sha || '.txt', t.who, '{"size": 1200}'
    FROM (VALUES ('$O1', '11', '$SHA_A', '$OP'::uuid), ('$O1', '12', '$SHA_B', '$AD'), ('$O3', '13', '$SHA_A', '$OP'), ('$O4', '14', '$SHA_B', '$AD'),
                 ('$O6', '15', '$SHA_A', '$OP'), ('$O7', '16', '$SHA_B', '$AD'), ('$O12', '17', '$SHA_A', '$OP'), ('$O12', '18', '$SHA_B', '$AD'),
                 ('$O9', '19', '$SHA_A', '$OP'), ('$O10', '1a', '$SHA_A', '$OP'), ('$O11', '1b', '$SHA_A', '$OP')) AS t(oid, tag, sha, who)
    JOIN admin."order" o ON o.id = t.oid::uuid;
SQL
obj_path() { sql -c "SELECT o.client_id || '/' || o.code || '/00000000-0000-4000-8000-0000000009$2/00000000-0000-4000-8000-0000000009$2-$3.txt' FROM admin.\"order\" o WHERE o.id = '$1'"; }
# 0081 (W4c round 2, ASTR5): a review records which sample each injection is (summary samplePairs), as the Admin server
# fixes them: the order's injections in the batch's live version, or, with no batch, the order's live samples.
pairs() {
  if [ "$2" = NULL ]; then
    sql -c "SELECT coalesce(jsonb_agg(jsonb_build_object('sampleName', s.sample_code, 'sampleCode', s.sample_code) ORDER BY s.sample_code), '[]') FROM admin.sample s WHERE s.order_id = '$1' AND s.archived_at IS NULL"
  else
    sql -c "SELECT coalesce(jsonb_agg(jsonb_build_object('sampleName', i.sample_name, 'sampleCode', s.sample_code) ORDER BY i.sample_name), '[]')
              FROM admin.injection i JOIN admin.aliquot a ON a.id = i.aliquot_id JOIN admin.sample s ON s.id = a.sample_id
             WHERE i.batch_version_id = (SELECT id FROM admin.batch_version WHERE batch_id = $2 AND archived_at IS NULL ORDER BY version DESC LIMIT 1)
               AND i.sample_type = 'Unknown' AND i.archived_at IS NULL AND i.requeued_at IS NULL AND s.order_id = '$1' AND s.archived_at IS NULL"
  fi
}
# 0074 (ASTR1): the Admin server records a review (service role, the person as p_user): record_review <user> <order> <batch|NULL> <tag> <sha>.
record_review() { echo "SET ROLE service_role; SELECT admin.record_result_review('$1', '$2', $3, '$(obj_path $2 $4 $5)', '$5', 'run.txt', '3.4.5', 'Global v1', jsonb_build_object('checks', '[]'::jsonb, 'samplePairs', '$(pairs $2 $3)'::jsonb)); RESET ROLE;"; }
pending() { echo "(SELECT id FROM admin.result_review WHERE order_id = '$1' AND created_by = '$2' AND status = 'pending')"; }
accept_review() { echo "SELECT admin.accept_result_review($(pending $1 $2), '');"; }

session() {
  rm -f "$work/$1.rc" "$work/$1.out"
  printf '%s\n' "$3" > "$work/$1.sql"
  ( set +e; sleep "$2"; PGAPPNAME=$1 psql -X -q -v ON_ERROR_STOP=1 -f "$work/$1.sql" > "$work/$1.out" 2>&1; echo $? > "$work/$1.rc" ) &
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

# Each scenario proves its overlap (review of 0073, ASTR21): the first session holds its locks until the second waits
# on one of them (public.test_wait_for), and fails with "no overlap" otherwise, so a serial run cannot pass.

# Risk 27: two accepts of one order at once (two tabs, two people). The second waits on the batch's lock, then
# supersedes the first: one accepted file, one superseded, both kept.
sql >/dev/null -c "$(record_review $OP $O1 "'$B1'" 11 $SHA_A) $(record_review $AD $O1 "'$B1'" 12 $SHA_B)"
session a 0 "$(as_user $OP) BEGIN; $(accept_review $O1 $OP) SELECT public.test_wait_for('b'); COMMIT;"
session b 0.3 "$(as_user $AD) $(accept_review $O1 $AD)"
verdict "risk 27: two simultaneous accepts of one order leave one accepted file and one superseded" \
  "SELECT count(*) FILTER (WHERE status = 'accepted') = 1 AND count(*) FILTER (WHERE status = 'superseded') = 1
      AND bool_or(status = 'accepted' AND sha256 = '$SHA_B')
    FROM admin.result_file WHERE order_id = '$O1'" \
  a:ok b:ok

# Batch stage: the two orders of B2 accepted at once. The batch row lock makes the second see the first's file, so
# the batch ends processed.
sql >/dev/null -c "$(record_review $OP $O3 "'$B2'" 13 $SHA_A) $(record_review $AD $O4 "'$B2'" 14 $SHA_B)"
session a 0 "$(as_user $OP) BEGIN; $(accept_review $O3 $OP) SELECT public.test_wait_for('b'); COMMIT;"
session b 0.3 "$(as_user $AD) $(accept_review $O4 $AD)"
verdict "batch stage: concurrent accepts of a batch's two orders end with the batch processed" \
  "SELECT status = 'processed' FROM admin.batch WHERE id = '$B2'" \
  a:ok b:ok

# ASTR3 (0073): two accepts of two orders of one acquired batch, the first held right after its row is written
# (holding the foreign key's KEY SHARE on the batch) until the second waits. 0072 locked the order and only then the
# batch, so both waited on each other (deadlock); now the batch is locked first and the second waits, then closes it.
sql >/dev/null -c "$(record_review $OP $O6 "'$B4'" 15 $SHA_A) $(record_review $AD $O7 "'$B4'" 16 $SHA_B)"
session a 0 "$(as_user $OP) SET test.wait_for = 'b'; $(accept_review $O6 $OP)"
session b 0.3 "$(as_user $AD) $(accept_review $O7 $AD)"
verdict "ASTR3: two accepts of one batch's orders, overlapping after the row, do not deadlock; the batch ends processed" \
  "SELECT status = 'processed' FROM admin.batch WHERE id = '$B4'" \
  a:ok b:ok

# ASTR3 (0074): recording a review while the same order's earlier review is accepted. 0073's record locked the order,
# then its review row's foreign key needed the batch, which the accept held while it waited for the order (deadlock).
# Now recording locks the batch, then the order: the accept waits, then accepts; the new review stays pending.
sql >/dev/null -c "$(record_review $OP $O12 "'$B5'" 17 $SHA_A)"
session b 0 "SET test.wait_for = 'a'; $(record_review $AD $O12 "'$B5'" 18 $SHA_B)"
session a 0.3 "$(as_user $OP) $(accept_review $O12 $OP)"
verdict "ASTR3: recording a review and accepting another of the same order at once do not deadlock" \
  "SELECT EXISTS (SELECT 1 FROM admin.result_file WHERE order_id = '$O12' AND status = 'accepted' AND sha256 = '$SHA_A')
      AND EXISTS (SELECT 1 FROM admin.result_review WHERE order_id = '$O12' AND created_by = '$AD' AND status = 'pending')" \
  a:ok b:ok

# ASTR3/ASTR5 (0073): archiving wins the race against accepting a reviewed TXT of that batch. 0072 inserted the file on
# the batch the archive had just committed; now the accept waits for the batch, sees it archived and refuses.
sql >/dev/null -c "$(record_review $OP $O9 "'$B6'" 19 $SHA_A)"
session a 0 "$(as_user $OP) BEGIN; SELECT admin.archive_batch('$B6', 'Column failed'); SELECT public.test_wait_for('b'); COMMIT;"
session b 0.3 "$(as_user $OP) $(accept_review $O9 $OP)"
verdict "ASTR3: an archive that commits first refuses the accept of its batch's TXT; no file on the archived batch" \
  "SELECT NOT EXISTS (SELECT 1 FROM admin.result_file f JOIN admin.batch b ON b.id = f.batch_id WHERE b.archived_at IS NOT NULL AND f.status = 'accepted')" \
  a:ok b:"was archived"

# ASTR11 (0073): one person uploads two TXTs for two orders at once (two tabs). 0072 left two pending reviews; now the
# second waits for the first and discards it.
session a 0 "BEGIN; $(record_review $OP $O10 NULL 1a $SHA_A) SELECT public.test_wait_for('b'); COMMIT;"
session b 0.3 "$(record_review $OP $O11 NULL 1b $SHA_A)"
verdict "ASTR11: two simultaneous uploads by one person leave one pending review" \
  "SELECT count(*) = 1 FROM admin.result_review WHERE created_by = '$OP' AND status = 'pending'" \
  a:ok b:ok

# ASTR8 (0074): two batches reserve one sample at once. 0073 let both pass its check (neither saw the other); now the
# second waits for the first's sample lock, then sees it and refuses.
ALIQ="(SELECT a.id FROM admin.aliquot a JOIN admin.sample s ON s.id = a.sample_id WHERE s.order_id = '$O13')"
session a 0 "$(as_user $OP) BEGIN; INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id)
  VALUES ('$V7', 1, 'Unknown', 'B7-S13', '$CL', $ALIQ); SELECT public.test_wait_for('b'); COMMIT;"
session b 0.3 "$(as_user $AD) INSERT INTO admin.injection(batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id)
  VALUES ('$V8', 1, 'Unknown', 'B8-S13', '$CL', $ALIQ);"
verdict "ASTR8: two batches reserving one sample at once: the second is refused" \
  "SELECT count(*) = 1 FROM admin.injection WHERE aliquot_id = $ALIQ AND archived_at IS NULL" \
  a:ok b:"already in batch"

# ASTR12 (0074): a purge removes an ended address counter while an attempt from that address, which found the counter
# when it inserted, waits for its row lock. 0072 then answered yes without counting the attempt (no row left); now the
# attempt starts again and is counted.
session a 0 "SET test.wait_for = 'b'; SELECT admin.purge_public_rate_limits();"
session b 0.3 "SET ROLE service_role; SELECT admin.take_public_rate_limit('access_request', '198.51.100.8', 'late@example.test');"
verdict "ASTR12: an attempt racing the purge of its counter is still counted" \
  "SELECT hits = 1 AND window_start > now() - interval '1 minute' FROM admin.public_rate_limit
    WHERE scope = 'access_request:ip' AND key_hash = encode(sha256(convert_to('198.51.100.8', 'UTF8')), 'hex')" \
  a:ok b:ok

# Risk 33: six requests from one address at once count to five allowed, in the database.
for n in 1 2 3 4 5 6; do
  session "r$n" 0 "SET ROLE service_role; SELECT admin.take_public_rate_limit('access_request', '198.51.100.7', 'p$n@example.test');"
done
verdict "risk 33: six simultaneous requests from one address: five allowed" \
  "SELECT hits = 5 FROM admin.public_rate_limit WHERE scope = 'access_request:ip' AND key_hash = encode(sha256(convert_to('198.51.100.7', 'UTF8')), 'hex')" \
  r1:ok r2:ok r3:ok r4:ok r5:ok r6:ok
allowed=$(cat "$work"/r?.out | grep -c '^ t$' || true)
[ "$allowed" = 5 ] || { echo "FAIL risk 33: $allowed of 6 allowed, not 5"; scenarios=$((scenarios + 1)); failures=$((failures + 1)); }

# Risk 28: a direct stage update by a lab writer is refused, the stage functions still move it.
session a 0 "$(as_user $OP) UPDATE admin.\"order\" SET stage = 'registered' WHERE id = '$O1';"
verdict "risk 28: a lab writer's direct stage update is refused" \
  "SELECT stage = 'processed' FROM admin.\"order\" WHERE id = '$O1'" \
  a:"moves only through the lab's steps"

echo "$((scenarios - failures)) of $scenarios two-session scenarios passed on $(postgres --version)"
[ $failures = 0 ]
