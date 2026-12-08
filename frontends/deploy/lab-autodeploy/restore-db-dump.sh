#!/usr/bin/env bash
# Restores one pre-migration dump (autodeploy.sh writes ~/lab-deploy/db-backups/<env>-<time>-before-<sha>.sql.gz with
# pg_dumpall | gzip before it applies migrations) and checks it: the row count of every admin table, and of auth.users,
# must equal the rows the dump itself holds (its COPY blocks). It prints table names and counts, never a row.
#
#   restore-db-dump.sh <dump.sql.gz>                     test: into a throwaway container of the same Postgres image as
#                                                        that environment's database (no network, no port), deleted at
#                                                        the end, whatever happens. Never touches a live database.
#   restore-db-dump.sh <dump.sql.gz> --into <container>  the real restore's step (RESTORE-DB.md): into an Admin database
#                                                        container (lipidomic-admin-<env>-db-1) whose database was just
#                                                        created (a new, empty data folder). It refuses any other
#                                                        container, and a database with an admin schema, any user, any
#                                                        stored file or any table of its own, so it cannot touch a live
#                                                        database (this server also runs other Supabase projects).
# The image (test) is the one of lipidomic-admin-<prod|staging>-db-1, from the dump's name, or ADMIN_RESTORE_IMAGE.
# Pass ("RESTORE OK", exit 0): the dump's statements all ran, except the known collisions with what a new Supabase
# database already has (its own roles, schemas, functions, event triggers, publication), and the restored database has
# exactly the dump's admin tables and auth.users, each with the dump's row count. Anything else exits 1.
set -euo pipefail
umask 077
DUMP="${1:?usage: restore-db-dump.sh <dump.sql.gz> [--into <container>]}"
INTO=""
if [ "${2:-}" = --into ]; then
  INTO="${3:?--into needs a container}"
  [[ "$INTO" =~ ^lipidomic-admin-[a-z]+-db-1$ ]] || { echo "ERROR --into takes only an Admin database container (lipidomic-admin-<env>-db-1)"; exit 1; }
fi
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
IDENT = r"(\"(?:[^\"]|\"\")+\"|[a-z_][a-z0-9_$]*)"
COPY = re.compile(r"^COPY " + IDENT + r"\." + IDENT + r" \((?:[^()]|\([^()]*\))*\) FROM stdin;$")
name = lambda s: s[1:-1].replace("\"\"", "\"") if s.startswith("\"") else s
db, table, rows = None, None, {}
for line in sys.stdin:
    if table is not None:
        if line.rstrip("\n") == "\\.": table = None
        elif table: rows[table] += 1
        continue
    if line.startswith("\\connect "):
        db = line.split()[-1].strip("\"").replace("dbname=", "").strip("\x27")
    elif line.startswith("COPY "):
        m = COPY.match(line.rstrip("\n"))
        if not m: sys.exit("ERROR a COPY line this script does not understand: " + line[:80])
        schema, rel = name(m.group(1)), name(m.group(2))
        keep = db == "postgres" and (schema == "admin" or (schema, rel) == ("auth", "users"))
        table = schema + "." + rel if keep else ""
        if keep: rows[table] = 0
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
# Only a database that was just created: no admin schema, no user, no stored file, no table in public. (Counted
# through query_to_xml: a new database may not have storage.objects yet, and a plain reference would not parse.)
USED="$(psql_in -Atq -v ON_ERROR_STOP=1 <<'SQL'
SELECT (SELECT count(*) FROM pg_namespace WHERE nspname = 'admin')
     + (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')
     + CASE WHEN to_regclass('auth.users') IS NULL THEN 0
            ELSE (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM auth.users', false, true, '')))[1]::text::int END
     + CASE WHEN to_regclass('storage.objects') IS NULL THEN 0
            ELSE (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM storage.objects', false, true, '')))[1]::text::int END;
SQL
)"
[ "$USED" = 0 ] || { say "ERROR $CTR is not a database that was just created (admin schema, users, files or tables found): refused"; exit 1; }

# A just-created database has older auth and storage tables than the live one had (GoTrue and Storage add columns as
# they upgrade): drop them so the dump creates them as they were. Supabase's other roles, schemas and functions are the
# image's own; those statements are refused ("already exists") and counted. The admin schema is restored whole.
psql_in -q -v ON_ERROR_STOP=1 -c 'DROP SCHEMA IF EXISTS auth CASCADE; DROP SCHEMA IF EXISTS storage CASCADE;' >/dev/null 2>&1
set +e
gunzip -c "$DUMP" | psql_in -q -v ON_ERROR_STOP=0 > "$WORK/restore.log" 2>&1
STATUS=("${PIPESTATUS[@]}")
set -e
# psql exits 0 when every statement ran (refused ones included: ON_ERROR_STOP=0), 2 when the connection was lost.
if [ "${STATUS[0]}" != 0 ] || [ "${STATUS[1]}" != 0 ] || grep -q -E '^(FATAL|PANIC):|server closed the connection|connection to server .* failed' "$WORK/restore.log"; then
  grep -E '^(FATAL|PANIC):|server closed|connection to server' "$WORK/restore.log" | head -3 || true
  say "RESTORE FAILED: the restore did not run to the end (gunzip ${STATUS[0]}, psql ${STATUS[1]})"; exit 1
fi
# The collisions a new Supabase database is expected to have with the dump; any other error fails the restore.
EXPECTED='^ERROR:  (role|schema|event trigger|publication|extension) "[^"]+" already exists$|^ERROR:  function "[^"]+" already exists with same argument types$'
grep -o 'ERROR: .*' "$WORK/restore.log" > "$WORK/errors.txt" || true
grep -v -E "$EXPECTED" "$WORK/errors.txt" > "$WORK/unexpected.txt" || true
say "dump applied: $(wc -l < "$WORK/errors.txt" | tr -d ' ') statements refused, $(wc -l < "$WORK/unexpected.txt" | tr -d ' ') of them unexpected"
sed -E 's/"[^"]*"/"…"/g' "$WORK/errors.txt" | cut -c1-110 | sort | uniq -c | sort -rn | head -6 || true
if [ -s "$WORK/unexpected.txt" ]; then cut -c1-200 "$WORK/unexpected.txt" | head -10; say "RESTORE FAILED: unexpected errors"; exit 1; fi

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
extra = sorted(k for k in got if k not in want)   # every table of the dump has a COPY block, empty or not
for k in bad: print(f'MISMATCH {k}: dump {want[k]}, restored {got.get(k)}')
for k in extra: print(f'NOT IN THE DUMP {k}: restored {got[k]}')
if 'auth.users' not in want or not any(k.startswith('admin.') for k in want): print('the dump has no admin tables or no auth.users')
if bad or extra or 'auth.users' not in want or not any(k.startswith('admin.') for k in want): print('RESTORE FAILED'); sys.exit(1)
print(f'RESTORE OK: {len(want)} tables, every count matches the dump')
PY
