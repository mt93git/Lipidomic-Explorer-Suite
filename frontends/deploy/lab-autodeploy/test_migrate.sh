#!/usr/bin/env bash
# Test of autodeploy.sh's migrate and together_ok, taken from the script itself and run with a fake docker and git: no
# database, no server. Run: bash frontends/deploy/lab-autodeploy/test_migrate.sh (exit 0 when every check passes).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
sed -n '/^together_ok() {/,/^}/p;/^migrate() {/,/^}/p' "$HERE/autodeploy.sh" > "$T/functions.sh"
grep -q '^migrate()' "$T/functions.sh" && grep -q '^together_ok()' "$T/functions.sh" || { echo "FAIL functions not found"; exit 1; }
mkdir -p "$T/bin" "$T/repo"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (got '$2', wanted '$3')"; fails=$((fails + 1)); fi; }

cat > "$T/bin/docker" <<'SH'
#!/bin/sh
# docker exec [-i] <db> pg_dumpall ... | psql ...: psql keeps what it was given, one file per call, and exits FAKE_PSQL_EXIT.
case "$*" in
  *pg_dumpall*) echo "-- synthetic dump" ;;
  *psql*) n=$(ls "$FAKE"/psql-*.sql 2>/dev/null | wc -l | tr -d ' '); cat > "$FAKE/psql-$((n + 1)).sql"; exit "${FAKE_PSQL_EXIT:-0}" ;;
esac
SH
cat > "$T/bin/git" <<'SH'
#!/bin/sh
# git -C <dir> show <sha>:db/admin/migrations/<name>
for a in "$@"; do last="$a"; done
cat "$FAKE/repo/${last##*/}"
SH
chmod +x "$T/bin/docker" "$T/bin/git"
printf 'CREATE TABLE admin.synthetic_a (id int);\n' > "$T/repo/0101_a.sql"
cat > "$T/repo/0102_b.sql" <<'SQL'
-- a function body: BEGIN ... END; inside $$ is not transaction control, and a comment may say COMMIT;
CREATE FUNCTION admin.synthetic_f() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE admin.synthetic_a SET id = 1 WHERE id = 0;
END;
$$;
/* COMMIT; inside a block comment does not count either */
SQL
printf "ALTER TYPE admin.synthetic_kind ADD VALUE 'new';\n" > "$T/repo/0103_enum.sql"
printf 'CREATE INDEX CONCURRENTLY synthetic_i ON admin.synthetic_a (id);\n' > "$T/repo/0104_index.sql"
printf 'BEGIN;\nCREATE TABLE admin.synthetic_c (id int);\nCOMMIT;\n' > "$T/repo/0105_own_tx.sql"

# run <migrations...>: one migrate() with a fresh state folder; prints "<exit> <mode> <psql calls> <listed>"
run() {
  rm -rf "$T/state" "$T"/psql-*.sql; mkdir -p "$T/state/runs/r" "$T/backups"
  printf '0100_old.sql\n' > "$T/state/migrations-applied"
  ( export PATH="$T/bin:$PATH" FAKE="$T"
    ROOT="$T"; ENV_NAME=staging; SHA=0123456789abcdef0123456789abcdef01234567; A="$T/state"; ADMIN_DB=db; NEXO_DIR=repo
    RUN="$T/state/runs/r"; NEW_MIGRATIONS="$(printf '%s\n' "$@")"; MIGRATE_MODE=""
    mkdir -p "$ROOT/db-backups"
    . "$T/functions.sh"
    migrate > "$T/migrate.log" 2>&1; rc=$?
    echo "$rc ${MIGRATE_MODE:-none} $(ls "$T"/psql-*.sql 2>/dev/null | wc -l | tr -d ' ') $(tr '\n' ',' < "$A/migrations-applied")" )
}

check "two plain migrations: one transaction, both listed" "$(run 0101_a.sql 0102_b.sql)" "0 together 1 0100_old.sql,0101_a.sql,0102_b.sql,"
check "the one psql call has both files, in order" "$(grep -c 'synthetic' "$T/psql-1.sql"):$(grep -n 'synthetic_a (id int)' "$T/psql-1.sql" | cut -d: -f1)" "3:1"
check "a dump and its migrations list are kept" "$(ls "$T/db-backups" | sed -E 's/[0-9]{8}-[0-9]{6}/T/' | sort | tr '\n' ' ')" "staging-T-before-01234567.migrations-applied staging-T-before-01234567.sql.gz "
check "a failure in the one transaction lists nothing" "$(FAKE_PSQL_EXIT=3 run 0101_a.sql 0102_b.sql)" "1 together 1 0100_old.sql,"
check "ADD VALUE: one transaction per migration" "$(run 0101_a.sql 0103_enum.sql)" "0 separate 2 0100_old.sql,0101_a.sql,0103_enum.sql,"
check "CONCURRENTLY: one transaction per migration" "$(run 0104_index.sql)" "0 separate 1 0100_old.sql,0104_index.sql,"
check "its own BEGIN/COMMIT: one transaction per migration" "$(run 0101_a.sql 0105_own_tx.sql)" "0 separate 2 0100_old.sql,0101_a.sql,0105_own_tx.sql,"
check "the log says why" "$(grep -c 'cannot share a transaction' "$T/migrate.log")" "1"
check "a migration that cannot be read: psql never runs" "$(run 0101_a.sql 0199_missing.sql)" "1 none 0 0100_old.sql,"

[ "$fails" = 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
