#!/usr/bin/env bash
# The Admin's migrations on the database image staging and production run (frontends/deploy/admin-stack/compose.yml),
# applied the way frontends/deploy/lab-autodeploy/autodeploy.sh applies them there. PGlite (npm test) and the
# two-session scripts' local PostgreSQL apply migrations as a superuser; on that image `postgres` is not one and
# supautils is preloaded, so a role or privilege statement can fail there, or end the server: on 2026-12-09 a
# `GRANT <role> TO CURRENT_USER` in 0076 ended staging's server with signal 11 while every suite was green. Usage:
#
#   bash db/admin/test/real_image_migrations.sh [deployed-ref]
#
# deployed-ref (default origin/lab/production) is the commit production runs. Its migrations are applied first, one
# transaction each, as `postgres`, with their text at that commit. The migrations of this checkout it does not have
# are then applied together, in one transaction, inside autodeploy.sh's pg_temp.lab_migrations wrapper, as production's
# next deploy will apply them. It fails if a migration fails or a server process ends by a signal. Needs docker and the
# image; the container has no network, holds the test stubs only (no data) and is removed at the end. Exit 1 on failure.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
ref=${1:-origin/lab/production}
image=$(sed -n -E 's/^ +image: +(supabase\/postgres:[^ ]+) *$/\1/p' "$root/frontends/deploy/admin-stack/compose.yml" | head -1)
[ -n "$image" ] || { echo "no supabase/postgres image in frontends/deploy/admin-stack/compose.yml" >&2; exit 2; }
command -v docker >/dev/null || { echo "missing docker on PATH" >&2; exit 2; }
git -C "$root" rev-parse -q --verify "$ref^{commit}" >/dev/null || { echo "unknown commit $ref (fetch it first)" >&2; exit 2; }

deployed=$(git -C "$root" ls-tree --name-only "$ref" -- db/admin/migrations/ | sed -n 's#^db/admin/migrations/\(.*\.sql\)$#\1#p')
pending=()
for f in "$root"/db/admin/migrations/*.sql; do
  grep -qxF "$(basename "$f")" <<<"$deployed" || pending+=("$f")
done

c=lab-real-image-$$
work=$(mktemp -d)
cleanup() { docker rm -f "$c" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

# The same image, memory and processor limits as compose.yml; a random password nobody needs (nothing listens outside).
db_secret=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
docker run -d --name "$c" --network none --memory 768m --cpus 1 -e "POSTGRES_PASSWORD=$db_secret" "$image" >/dev/null
ready() { docker exec "$c" psql -X -U supabase_admin -h localhost -d postgres -Atqc 'SELECT 1' >/dev/null 2>&1; }
for i in $(seq 1 120); do   # TCP answers only once the image's init scripts are done (they run on a socket-only server)
  if ready; then sleep 3; ready && break; fi
  [ "$i" = 120 ] && { echo "FAIL: the database did not start"; docker logs "$c" 2>&1 | tail -20; exit 1; }
  sleep 2
done

as_admin() { docker exec -i "$c" psql -X -U supabase_admin -h localhost -d postgres -q "$@"; }
# autodeploy.sh's psql_mig: the migration owner `postgres` on the container's socket, a lock waited for 60 s at most.
as_owner() { docker exec -i -e PGOPTIONS='-c lock_timeout=60s' "$c" psql -X -U postgres -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -q "$@"; }
crashed() { docker logs "$c" 2>&1 | grep -q 'terminated by signal'; }

# Stand-ins for what GoTrue, Storage and Team create on the real stack, made by the image's superuser as there; errors
# are objects the image already has. Then what Supabase's postgres role has on them.
errors=0
for s in auth_stub pilot_stub storage_stub; do
  n=$(as_admin < "$here/$s.sql" 2>&1 | grep -c ERROR || true)
  errors=$((errors + n))
done
as_admin -v ON_ERROR_STOP=1 -c "GRANT ALL ON SCHEMA auth, storage TO postgres; GRANT ALL ON ALL TABLES IN SCHEMA auth, storage TO postgres; GRANT ALL ON ALL FUNCTIONS IN SCHEMA auth, storage TO postgres;" >/dev/null
echo "stubs applied as supabase_admin ($errors errors: objects the image already has)"

applied=0
while read -r m; do
  [ -n "$m" ] || continue
  if ! git -C "$root" show "$ref:db/admin/migrations/$m" | as_owner -1 > "$work/one.out" 2>&1; then
    echo "FAIL: $m (already in $ref) does not apply as postgres, one transaction"; tail -5 "$work/one.out"; exit 1
  fi
  applied=$((applied + 1))
done <<<"$deployed"
echo "$applied migrations of $ref applied one at a time as postgres"
if crashed; then echo "FAIL: a server process ended by a signal"; docker logs "$c" 2>&1 | grep -B3 'terminated by signal' | tail -20; exit 1; fi

if [ ${#pending[@]} -eq 0 ]; then echo "PASS: no migration pending against $ref"; exit 0; fi
names=$(for f in "${pending[@]}"; do basename "$f"; done | paste -sd ' ' -)

# autodeploy.sh's migrate(): the new migrations quoted as one string with a random tag, run in one transaction; the
# same fallback to one transaction each when they change how SQL text is read or cannot run inside one EXECUTE.
separate=""
tag="lab_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
if grep -qF "$tag" "${pending[@]}"; then echo "the quoting tag occurs in a migration: run again" >&2; exit 2; fi
if grep -q -i -E 'standard_conforming_strings|backslash_quote' "${pending[@]}"; then
  separate="a migration changes how SQL text is read"
else
  { printf '%s\n' "CREATE FUNCTION pg_temp.lab_migrations(script text) RETURNS void LANGUAGE plpgsql AS \$f\$ BEGIN EXECUTE script; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'LAB_MIGRATIONS_FAILED_$tag %', SQLSTATE USING ERRCODE = SQLSTATE, DETAIL = SQLERRM; END \$f\$;"
    printf 'SELECT pg_temp.lab_migrations($%s$\n' "$tag"
    for f in "${pending[@]}"; do cat "$f"; printf '\n'; done
    printf '$%s$);\n' "$tag"; } > "$work/together.sql"
  echo "applying together, in one transaction: $names"
  rc=0; as_owner -1 < "$work/together.sql" > "$work/together.out" 2>&1 || rc=$?
  if crashed; then echo "FAIL: a server process ended by a signal"; docker logs "$c" 2>&1 | grep -B3 'terminated by signal' | tail -20; exit 1; fi
  if [ "$rc" != 0 ]; then
    code=$(sed -n -E "s/^(psql:[^ ]*: )?ERROR:  [0-9A-Z]{5}: LAB_MIGRATIONS_FAILED_$tag ([0-9A-Z]{5})\$/\2/p" "$work/together.out" | head -1)
    case "$rc:$code" in
      3:25001|3:55P04|3:0A000) separate="they cannot run inside one EXECUTE ($code)" ;;
      3:42601) grep -q -F 'DETAIL:  syntax error at or near "\"' "$work/together.out" && separate="they cannot run inside one EXECUTE ($code)" ;;
    esac
    [ -n "$separate" ] || { echo "FAIL: the pending migrations together (psql exit $rc)"; grep -E 'ERROR|DETAIL|CONTEXT|server closed' "$work/together.out" | head -12; exit 1; }
  fi
fi
if [ -n "$separate" ]; then
  echo "$separate: one transaction each, as autodeploy.sh does"
  for f in "${pending[@]}"; do
    as_owner -1 < "$f" > "$work/one.out" 2>&1 || { echo "FAIL: $(basename "$f") as postgres"; grep -E 'ERROR|DETAIL|server closed' "$work/one.out" | head -8; exit 1; }
  done
fi
if crashed; then echo "FAIL: a server process ended by a signal"; docker logs "$c" 2>&1 | grep -B3 'terminated by signal' | tail -20; exit 1; fi
echo "PASS: $names applied as production's next deploy will apply them"
