#!/usr/bin/env bash
# Test of autodeploy.sh's migrate (and psql_mig), taken from the script itself and run with a fake docker and git: no
# database, no server. Run: bash frontends/deploy/lab-autodeploy/test_migrate.sh (exit 0 when every check passes).
# The server-side behaviour it relies on (EXECUTE refusing transaction commands, CONCURRENTLY, VACUUM, a backslash
# command, an unsafe enum value, and the re-raised marker) was measured on a throwaway copy of the database; see the PR.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'chmod -R u+w "$T"; rm -rf "$T"' EXIT
sed -n '/^psql_mig() {/p;/^migrate() {/,/^}/p' "$HERE/autodeploy.sh" > "$T/functions.sh"
grep -q '^migrate()' "$T/functions.sh" && grep -q '^psql_mig()' "$T/functions.sh" || { echo "FAIL functions not found"; exit 1; }
mkdir -p "$T/bin" "$T/repo"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (got '$2', wanted '$3')"; fails=$((fails + 1)); fi; }

cat > "$T/bin/docker" <<'SH'
#!/bin/sh
# psql calls keep their input and arguments, one file each. FAKE_PSQL says how the first call ends: ok | sqlerror (the
# SQL fails: marker with 22012, and a CONTEXT that quotes a "-- ERROR:  25001:" comment) | refuse (marker with 25001) |
# backslash (marker with 42601 at "\") | lost (exit 2, the connection lost). Later calls succeed.
case "$*" in *pg_dumpall*) echo "-- synthetic dump"; exit 0 ;; esac
n=$(ls "$FAKE"/psql-*.sql 2>/dev/null | wc -l | tr -d ' '); n=$((n + 1))
cat > "$FAKE/psql-$n.sql"; echo "$*" > "$FAKE/psql-$n.args"
tag=$(grep -o -m1 'LAB_MIGRATIONS_FAILED_lab_[0-9a-f]*' "$FAKE/psql-$n.sql" | sed 's/LAB_MIGRATIONS_FAILED_//')
[ "$n" = 1 ] || exit 0
marker() { echo "psql:<stdin>:2: ERROR:  $1: LAB_MIGRATIONS_FAILED_$tag $1"; echo "DETAIL:  $2"; }
case "${FAKE_PSQL:-ok}" in
  sqlerror) marker 22012 "division by zero"; echo 'CONTEXT:  SQL statement "CREATE TABLE x (id int); -- ERROR:  25001: an example in a comment'; exit 3 ;;
  refuse) marker 25001 "CREATE INDEX CONCURRENTLY cannot run inside a transaction block"; exit 3 ;;
  backslash) marker 42601 'syntax error at or near "\"'; exit 3 ;;
  lost) echo "server closed the connection unexpectedly"; exit 2 ;;
esac
exit 0
SH
cat > "$T/bin/git" <<'SH'
#!/bin/sh
for a in "$@"; do last="$a"; done
cat "$FAKE/repo/${last##*/}"
SH
chmod +x "$T/bin/docker" "$T/bin/git"
printf 'CREATE TABLE admin.synthetic_a (id int);\n-- a last line that is a comment, with no newline' > "$T/repo/0101_a.sql"
printf 'CREATE FUNCTION admin.synthetic_f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  PERFORM 1;\nEND;\n$$;\n' > "$T/repo/0102_b.sql"
printf 'SET standard_conforming_strings = off;\nSELECT 1;\n' > "$T/repo/0103_lexer.sql"

# run <migrations...>: one migrate() with a fresh state folder; prints "<exit> <mode> <psql calls> <listed>"
run() {
  rm -rf "$T/state" "$T"/psql-*; mkdir -p "$T/state/runs/r" "$T/db-backups"
  printf '0100_old.sql\n' > "$T/state/migrations-applied"
  [ -n "${READONLY_LIST:-}" ] && chmod 444 "$T/state/migrations-applied"
  ( export PATH="$T/bin:$PATH" FAKE="$T"
    ROOT="$T"; ENV_NAME=staging; SHA=0123456789abcdef0123456789abcdef01234567; A="$T/state"; ADMIN_DB=db; NEXO_DIR=repo
    RUN="$T/state/runs/r"; NEW_MIGRATIONS="$(printf '%s\n' "$@")"; MIGRATE_MODE=""
    . "$T/functions.sh"
    migrate > "$T/migrate.log" 2>&1; rc=$?
    echo "$rc ${MIGRATE_MODE:-none} $(ls "$T"/psql-*.sql 2>/dev/null | wc -l | tr -d ' ') $(tr '\n' ',' < "$A/migrations-applied")" )
}

check "two migrations: one psql call, both listed" "$(run 0101_a.sql 0102_b.sql)" "0 together 1 0100_old.sql,0101_a.sql,0102_b.sql,"
check "that call: one EXECUTE that re-raises with the run's tag, both files in order" \
  "$(grep -c -E "^CREATE FUNCTION pg_temp.lab_migrations.*EXECUTE script; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'LAB_MIGRATIONS_FAILED_lab_[0-9a-f]{16} %', SQLSTATE" "$T/psql-1.sql") $(grep -c -E '^SELECT pg_temp.lab_migrations\(\$lab_[0-9a-f]{16}\$$' "$T/psql-1.sql") $(grep -n -E 'synthetic_a|synthetic_f' "$T/psql-1.sql" | cut -d: -f1 | tr '\n' ' ')" \
  "1 1 3 5 "
check "a migration ending in a comment does not swallow the next one" "$(sed -n '5p' "$T/psql-1.sql")" "CREATE FUNCTION admin.synthetic_f() RETURNS void LANGUAGE plpgsql AS \$\$"
check "single transaction, errors stop it, locks waited 60 s at most" \
  "$(grep -c -- '-1' "$T/psql-1.args") $(grep -c 'ON_ERROR_STOP=1' "$T/psql-1.args") $(grep -c 'lock_timeout=60s' "$T/psql-1.args")" "1 1 1"
check "the SQL fails (a quoted '25001' in its context does not count): rolled back together" "$(FAKE_PSQL=sqlerror run 0101_a.sql 0102_b.sql)" "1 together 1 0100_old.sql,"
check "EXECUTE itself refuses (25001): one transaction each, both listed" "$(FAKE_PSQL=refuse run 0101_a.sql 0102_b.sql)" "0 separate 3 0100_old.sql,0101_a.sql,0102_b.sql,"
check "a psql backslash command (42601 at \"\\\"): one transaction each" "$(FAKE_PSQL=backslash run 0101_a.sql)" "0 separate 2 0100_old.sql,0101_a.sql,"
check "the connection lost: outcome unknown, nothing listed" "$(FAKE_PSQL=lost run 0101_a.sql)" "1 unknown 1 0100_old.sql,"
check "a migration that changes how SQL is read: one transaction each from the start" "$(run 0101_a.sql 0103_lexer.sql)" "0 separate 2 0100_old.sql,0101_a.sql,0103_lexer.sql,"
check "a migration that cannot be read: psql never runs" "$(run 0101_a.sql 0199_missing.sql)" "1 preparing 0 0100_old.sql,"
check "applied but the list cannot be written: says so" "$(READONLY_LIST=1 run 0101_a.sql)" "1 unlisted 1 0100_old.sql,"

[ "$fails" = 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
