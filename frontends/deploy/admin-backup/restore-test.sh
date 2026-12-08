#!/usr/bin/env bash
# Restore test of one Admin production backup, in a throwaway database container: never the live staging or production
# database. It decrypts the backup (AES-256-GCM, authenticated before anything is unpacked), unpacks it, starts the same
# Postgres image as production with no network and no published port, creates the backup's roles, restores the dump,
# and compares the row count of every table with the counts the backup recorded in its manifest. The container and the
# plaintext are deleted at the end, whatever happens. It prints table names and counts, never a row.
#
# Usage, as the user that runs the Admin (the docker group is needed; from a systemd user unit, through `sg docker`):
#   restore-test.sh                       the newest complete backup in $ADMIN_RESTORE_FROM (default the local backups
#                                         folder; the monthly unit points it at the copies on the other disk), with the
#                                         key of the same name in this server's backup-keys
#   restore-test.sh <backup dir> [<key>]  one backup, and its key if it is not in backup-keys (for example a key
#                                         recovered with backup.py --unwrap from a copy's .key.wrapped)
# Pass ("RESTORE OK", exit 0): the dump restores with no error and every count matches the manifest.
# Backups made before the roles and the counts were added restore with errors for the missing roles and have nothing to
# compare: "RESTORED, NOT COMPARED", exit 0. Anything else exits 1.
set -euo pipefail
umask 077

ROOT="${ADMIN_BACKUP_ROOT:-$HOME/lipidomic-admin-prod}"
KEYS="${ADMIN_BACKUP_KEYS:-$ROOT/backup-keys}"
FROM="${ADMIN_RESTORE_FROM:-$ROOT/backups}"
PROD_DB="${ADMIN_PROD_DB_CONTAINER:-lipidomic-admin-prod-db-1}"
BACKUP_PY="${ADMIN_BACKUP_PY:-$(dirname "$(readlink -f "$0")")/backup.py}"   # installed next to this script
say() { printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*"; }

DIR="${1:-}"
if [ -z "$DIR" ]; then
  for d in "$FROM"/20*Z; do [ -f "$d/COMPLETE" ] && DIR="$d"; done   # the glob is in time order: keep the last
fi
[ -n "$DIR" ] && [ -f "$DIR/COMPLETE" ] && [ -f "$DIR/admin-prod-backup.enc" ] || { say "ERROR no complete backup at '${DIR:-$FROM}'"; exit 1; }
NAME="$(basename "$DIR")"
KEY="${2:-$KEYS/$NAME.key}"
[ -f "$KEY" ] || { say "ERROR no key for $NAME at $KEY"; exit 1; }
IMAGE="${ADMIN_RESTORE_IMAGE:-$(docker inspect "$PROD_DB" --format '{{.Config.Image}}')}"

WORK="$(mktemp -d "$ROOT/.restore-test-XXXXXX")"
CTR="admin-restore-test-$$"
cleanup() { docker rm -f "$CTR" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

say "backup $DIR, image $IMAGE"
python3 "$BACKUP_PY" --decrypt "$DIR/admin-prod-backup.enc" --key "$KEY" --output "$WORK/payload.tar"
tar -xf "$WORK/payload.tar" -C "$WORK"
rm -f "$WORK/payload.tar"
for f in database.dump objects.tar.gz recovery.env; do [ -s "$WORK/$f" ] || { say "ERROR $f is missing or empty"; exit 1; }; done
OBJECTS="$(tar -tzf "$WORK/objects.tar.gz" | grep -vc '/$' || true)"
say "decrypted and unpacked: database.dump $(wc -c < "$WORK/database.dump" | tr -d ' ') bytes, $OBJECTS stored files, recovery.env present, roles.sql $([ -s "$WORK/roles.sql" ] && echo present || echo absent)"

# Throwaway values: the container has no network and is deleted at the end.
PG_THROWAWAY="$(openssl rand -hex 24)"; JWT_THROWAWAY="$(openssl rand -hex 32)"
docker run -d --name "$CTR" --network none --memory 1g --cpus 1 \
  -e "POSTGRES_PASSWORD=$PG_THROWAWAY" -e "JWT_SECRET=$JWT_THROWAWAY" -e JWT_EXP=3600 \
  "$IMAGE" >/dev/null
# The image runs its init scripts on a temporary server first: wait for the real one (its "ready" line after the init).
for _ in $(seq 1 90); do
  if docker logs "$CTR" 2>&1 | sed -n '/init process complete/,$p' | grep -q 'ready to accept connections' \
     && docker exec "$CTR" psql -U supabase_admin -d postgres -XAtqc 'select 1' >/dev/null 2>&1; then break; fi
  sleep 2
done
docker exec "$CTR" psql -U supabase_admin -d postgres -XAtqc 'select 1' >/dev/null || { say "ERROR the throwaway database did not start"; exit 1; }

# The roles first (the image already has Supabase's own: "already exists" errors for those are expected and ignored).
if [ -s "$WORK/roles.sql" ]; then
  docker exec -i "$CTR" psql -U supabase_admin -d postgres -Xq -v ON_ERROR_STOP=0 < "$WORK/roles.sql" > "$WORK/roles.log" 2>&1 || true
  say "roles applied ($(grep -c 'ERROR:' "$WORK/roles.log" || true) statements refused, Supabase's own roles already exist)"
fi
docker cp "$WORK/database.dump" "$CTR:/tmp/database.dump" >/dev/null
# --clean --if-exists: the image already has Supabase's own schemas, which the dump also holds.
set +e
docker exec "$CTR" pg_restore -U supabase_admin -d postgres --clean --if-exists /tmp/database.dump > "$WORK/restore.log" 2>&1
RC=$?
set -e
ERRORS="$(grep -c '^pg_restore: error' "$WORK/restore.log" || true)"
say "pg_restore exit $RC, $ERRORS errors"
grep '^pg_restore: error' "$WORK/restore.log" | cut -c1-200 | sort | uniq -c | sort -rn | head -10 || true

# Exact counts of every table of the admin, auth and storage schemas, as "schema.table count" lines (as backup.py).
docker exec -i "$CTR" psql -U supabase_admin -d postgres -XAtq -v ON_ERROR_STOP=1 > "$WORK/counts.txt" <<'SQL'
SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('admin', 'auth', 'storage') ORDER BY 1 \gexec
SQL
say "restored tables: $(wc -l < "$WORK/counts.txt" | tr -d ' ')"

python3 - "$DIR/manifest.json" "$WORK/counts.txt" "$ERRORS" "$([ -s "$WORK/roles.sql" ] && echo 1 || echo 0)" <<'PY'
import json, sys
manifest = json.load(open(sys.argv[1]))
restored = {k: int(v) for k, v in (line.rsplit(' ', 1) for line in open(sys.argv[2]) if line.strip())}
errors, has_roles = int(sys.argv[3]), sys.argv[4] == '1'
expected = manifest.get('row_counts')
for key in ('admin.client', 'admin.patient', 'admin.visit', 'auth.users', 'storage.objects'):
    print(f'  {key}: {restored.get(key, "missing")}' + (f' (backup: {expected.get(key)})' if expected else ''))
if not expected and not has_roles:
    print('RESTORED, NOT COMPARED: a backup from before the roles and row counts were recorded')
    sys.exit(0)
bad = {k: (v, restored.get(k)) for k, v in (expected or {}).items() if restored.get(k) != v}
for k, (want, got) in sorted(bad.items()):
    print(f'MISMATCH {k}: backup {want}, restored {got}')
if errors or bad or not expected:
    print(f'RESTORE FAILED: {errors} restore errors, {len(bad)} counts differ' + ('' if expected else ', no row counts in the manifest'))
    sys.exit(1)
print(f'RESTORE OK: no restore error, {len(expected)} tables, every count matches the backup')
PY
