#!/usr/bin/env bash
# Restores one pre-migration dump (autodeploy.sh writes ~/lab-deploy/db-backups/<env>-<time>-before-<sha>.sql.gz with
# pg_dumpall | gzip before it applies migrations) and checks it: the row count of every admin table, and of auth.users,
# must equal the rows the dump itself holds (its COPY blocks). It prints table names and counts, never a row.
#
#   restore-db-dump.sh <dump.sql.gz>                     test: into a throwaway container of the same Postgres image as
#                                                        that environment's database (no network, no port), deleted at
#                                                        the end, whatever happens. Never touches a live database.
#   restore-db-dump.sh <dump.sql.gz> --into <container>  the real restore's step (RESTORE-DB.md): into a database that
#                                                        was just created (a new, empty data folder). It refuses a
#                                                        database that has an admin schema, so it cannot be run on the
#                                                        live one.
# The image (test) is the one of lipidomic-admin-<prod|staging>-db-1, from the dump's name, or ADMIN_RESTORE_IMAGE.
# The docker group is needed. Exit: 0 every count matches; 1 anything else.
set -euo pipefail
umask 077
DUMP="${1:?usage: restore-db-dump.sh <dump.sql.gz> [--into <container>]}"
INTO=""
if [ "${2:-}" = --into ]; then INTO="${3:?--into needs a container}"; fi
[ -s "$DUMP" ] && gzip -t "$DUMP" || { echo "ERROR $DUMP is missing, empty or not a whole gzip file"; exit 1; }
WORK="$(mktemp -d)"
CTR="${INTO:-admin-dump-restore-test-$$}"
cleanup() { [ -n "$INTO" ] || docker rm -f "$CTR" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
say() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*"; }
psql_in() { docker exec -i "$CTR" psql -U supabase_admin -d postgres -X "$@"; }

# The rows the dump holds, per table, from its COPY blocks (database postgres only).
gunzip -c "$DUMP" | python3 -c '
import re, sys
db, table, rows = None, None, {}
for line in sys.stdin:
    if line.startswith("\\connect "):
        db = line.split()[1].strip("\"")
        continue
    if table is None:
        m = re.match(r"^COPY ([a-z_]+)\.(\"?[A-Za-z0-9_]+\"?) .* FROM stdin;$", line)
        if m and db == "postgres" and (m.group(1) == "admin" or (m.group(1), m.group(2)) == ("auth", "users")):
            table = m.group(1) + "." + m.group(2).strip("\""); rows[table] = 0
    elif line.rstrip("\n") == "\\.":
        table = None
    else:
        rows[table] += 1
for k in sorted(rows): print(k, rows[k])
' > "$WORK/expected.txt"
say "dump $(basename "$DUMP") ($(wc -c < "$DUMP" | tr -d ' ') bytes): $(wc -l < "$WORK/expected.txt" | tr -d ' ') tables"

if [ -z "$INTO" ]; then
  case "$(basename "$DUMP")" in
    production-*) DB=lipidomic-admin-prod-db-1 ;;
    staging-*) DB=lipidomic-admin-staging-db-1 ;;
    *) DB="${ADMIN_DB:?name the environment database container in ADMIN_DB}" ;;
  esac
  IMAGE="${ADMIN_RESTORE_IMAGE:-$(docker inspect "$DB" --format '{{.Config.Image}}')}"
  say "test restore into a throwaway container, image $IMAGE"
  # Throwaway values: the container has no network and is deleted at the end.
  PG_THROWAWAY="$(openssl rand -hex 24)"; JWT_THROWAWAY="$(openssl rand -hex 32)"
  docker run -d --name "$CTR" --network none --memory 1g --cpus 1 \
    -e "POSTGRES_PASSWORD=$PG_THROWAWAY" -e "JWT_SECRET=$JWT_THROWAWAY" -e JWT_EXP=3600 "$IMAGE" >/dev/null
  for _ in $(seq 1 90); do
    if docker logs "$CTR" 2>&1 | sed -n '/init process complete/,$p' | grep -q 'ready to accept connections' \
       && psql_in -Atqc 'select 1' >/dev/null 2>&1; then break; fi
    sleep 2
  done
fi
psql_in -Atqc 'select 1' >/dev/null || { say "ERROR the database in $CTR does not answer"; exit 1; }
[ "$(psql_in -Atqc "select count(*) from pg_namespace where nspname = 'admin'")" = 0 ] \
  || { say "ERROR $CTR already has an admin schema: this restores only into a database that was just created"; exit 1; }

# A just-created database has older auth and storage tables than the live one had (GoTrue and Storage add columns as
# they upgrade): drop them so the dump creates them as they were. Supabase's other roles, schemas and functions are the
# image's own; those statements are refused ("already exists") and counted. The admin schema is restored whole.
psql_in -q -v ON_ERROR_STOP=1 -c 'DROP SCHEMA IF EXISTS auth CASCADE; DROP SCHEMA IF EXISTS storage CASCADE;' >/dev/null 2>&1
set +e
gunzip -c "$DUMP" | psql_in -q -v ON_ERROR_STOP=0 > "$WORK/restore.log" 2>&1
set -e
say "dump applied: $(grep -c 'ERROR:' "$WORK/restore.log" || true) statements refused; the most frequent:"
grep -o 'ERROR: .*' "$WORK/restore.log" | sed -E 's/"[^"]*"/"…"/g' | cut -c1-110 | sort | uniq -c | sort -rn | head -6 || true

psql_in -Atq -v ON_ERROR_STOP=1 > "$WORK/restored.txt" <<'SQL'
SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND (n.nspname = 'admin' OR (n.nspname = 'auth' AND c.relname = 'users')) ORDER BY 1 \gexec
SQL

python3 - "$WORK/expected.txt" "$WORK/restored.txt" <<'PY'
import sys
read = lambda p: {k: int(v) for k, v in (l.rsplit(' ', 1) for l in open(p) if l.strip())}
want, got = read(sys.argv[1]), read(sys.argv[2])
for key in ('admin.client', 'admin.patient', 'admin.visit', 'auth.users'):
    print(f'  {key}: dump {want.get(key, "missing")}, restored {got.get(key, "missing")}')
bad = sorted(k for k in want if got.get(k) != want[k])
extra = sorted(k for k in got if k.startswith('admin.') and k not in want and got[k] != 0)
for k in bad: print(f'MISMATCH {k}: dump {want[k]}, restored {got.get(k)}')
for k in extra: print(f'NOT IN THE DUMP {k}: restored {got[k]}')
if bad or extra or not want: print('RESTORE FAILED'); sys.exit(1)
print(f'RESTORE OK: {len(want)} tables, every count matches the dump')
PY
