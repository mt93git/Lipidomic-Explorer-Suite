#!/bin/bash
# Lab auto-deploy for Nexo and Admin, run by lab-autodeploy@<env>.timer (systemd user units), env = staging | production.
# Each run: if the env's branch on GitHub (lab/main for staging, lab/production for production) has a new commit, check
# that GitHub's checks of it passed (github_checks.py), check it (Nexo: client types, unit tests, build, R syntax,
# collaboration tests; Admin: types and unit tests), apply new Admin database migrations (after a database backup),
# deploy Nexo and Admin, check that both come up on that commit (Admin: its health route reads the database), and roll
# the code back to the previous commit if they do not.
# Production only takes a commit that staging has already deployed, and only migrations that staging has already applied.
# Settings: ~/.config/lab-autodeploy/<env>.env (see env.example). State, status and logs: $STATE (default ~/lab-deploy/<env>).
# The status is also copied, without server paths, to <Nexo client root>/deploy-status.json.
# Each build gets its commit (VITE_BUILD_COMMIT, NEXT_PUBLIC_BUILD_COMMIT) so the apps can show a reload bar
# when deploy-status.json reports a newer deployed commit.
# Manual run: bash autodeploy.sh <env> [--force | --check-only]
set -uo pipefail
ENV_NAME=${1:?usage: autodeploy.sh staging|production [--force|--check-only]}
FORCE=${2:-}
CONFIG=$HOME/.config/lab-autodeploy/$ENV_NAME.env
[ -f "$CONFIG" ] || { echo "no $CONFIG"; exit 2; }
set -a; . "$CONFIG"; set +a
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH LC_ALL=C.UTF-8 LANG=C.UTF-8
: "${BRANCH:?}" "${HOST:?}" "${NEXO_DIR:?}" "${NEXO_DIST:?}" "${NEXO_BASE:?}" "${NEXO_API_PORT:?}" "${NEXO_COLLAB_PORT:?}"
: "${NEXO_UNITS:?}" "${ADMIN_DIR:?}" "${ADMIN_ENV_FILE:?}" "${ADMIN_UNIT:?}" "${ADMIN_PORT:?}" "${ADMIN_BASE:?}" "${ADMIN_DB:?}"
NEXO_COLLAB_DIR=${NEXO_COLLAB_DIR:-$NEXO_DIR}
REPO=${REPO:-https://github.com/mt93git/Lipidomic-Explorer-Suite}
ROOT=${LAB_DEPLOY_ROOT:-$HOME/lab-deploy}
A=$ROOT/$ENV_NAME
STAGING_STATE=$ROOT/staging
NGINX=${NGINX:-http://127.0.0.1}
RSCRIPT=${RSCRIPT:-Rscript}
MIN_FREE_GB=${MIN_FREE_GB:-8}
HERE=$(cd "$(dirname "$0")" && pwd)   # github_checks.py is installed next to this script
mkdir -p $A/runs
exec 9>$ROOT/lock          # one run at a time across both envs (memory)
flock -w 1800 9 || exit 0   # wait for the other environment's run (both timers fire together)

SHA=$(timeout 60 git ls-remote $REPO refs/heads/$BRANCH 2>/dev/null | cut -f1)
[ -n "$SHA" ] || exit 0    # GitHub not reachable: try again next run
[ "$SHA" = "$(cat $A/deployed-sha 2>/dev/null)" ] && [ -z "$FORCE" ] && exit 0
[ -z "$FORCE" ] && [ "$SHA" = "$(cat $A/failed-sha 2>/dev/null)" ] && exit 0
[ "$(free -g | awk '/Mem:/{print $7}')" -ge "$MIN_FREE_GB" ] || exit 0

RUN=$A/runs/$(date +%Y%m%d-%H%M%S)-${SHA:0:8}
LOG=$RUN/log.txt
BUILD=$A/build
mkdir -p $RUN
PREV=$(git -C $NEXO_DIR rev-parse HEAD)
PREV_ADMIN=$(git -C $ADMIN_DIR rev-parse HEAD)
SUBJECT=""

status() {  # state step [detail-file]
  python3 - "$1" "$2" "${3:-}" "$ENV_NAME" "$BRANCH" "$SHA" "$SUBJECT" "$PREV" "$RUN" > $A/status.json.tmp <<'PY'
import json, sys, datetime, os, getpass
state, step, detail, env, branch, sha, subject, prev, run = sys.argv[1:10]
tail = open(detail, errors="replace").read().splitlines()[-40:] if detail else []
# The status is served publicly: no server paths or account names in it.
tail = [l.replace(os.path.expanduser("~"), "~").replace(getpass.getuser(), "user") for l in tail]
print(json.dumps({"environment": env, "state": state, "step": step, "branch": branch, "commit": sha, "subject": subject,
                  "previous_commit": prev, "time": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
                  "run": run.rsplit("/", 1)[-1], "log_tail": tail}, indent=2))
PY
  mv $A/status.json.tmp $A/status.json
  cp $A/status.json $NEXO_DIST/deploy-status.json 2>/dev/null || true
  printf '%s\t%s\t%s\t%s\n' "$(date -Iseconds)" "${SHA:0:8}" "$1" "$2" >> $A/history.tsv
}
cleanup() { git -C $NEXO_DIR worktree remove --force $BUILD >/dev/null 2>&1; rm -rf "${BUILD:?}"; git -C $NEXO_DIR worktree prune; }
fail() { echo "$SHA" > $A/failed-sha; status failed "$1" $LOG; cleanup; exit 1; }
step() {  # name command...: run in a subshell, log everything, stop at the first failure
  local name=$1; shift
  echo "== $(date +%T) $name" >> $LOG
  status checking "$name"
  ( "$@" ) >> $LOG 2>&1 || fail "$name"
}

# A migration outcome that left migrations-applied unreliable (migrate: unlisted or unknown) stops every deploy until
# someone checks the database, fixes the list and deletes the file. Said again, without a new alert.
if [ -f $A/migrations-blocked ]; then
  status broken "deploys stopped: $(head -1 $A/migrations-blocked); fix migrations-applied, then remove migrations-blocked"
  exit 0
fi

# Production: only what staging already runs.
if [ "$ENV_NAME" = production ] && ! grep -qx "$SHA" $STAGING_STATE/deployed-list 2>/dev/null; then
  status waiting "commit ${SHA:0:8} is not on staging yet; publish a commit that staging has deployed"
  exit 0
fi


fetch_code() {
  for d in $NEXO_DIR $ADMIN_DIR; do git -C $d fetch -q $REPO "+refs/heads/$BRANCH:refs/remotes/github/$BRANCH" || return 1; done
  git -C $NEXO_DIR cat-file -e "$SHA^{commit}"
}
step "fetch $BRANCH" fetch_code
SUBJECT=$(git -C $NEXO_DIR log -1 --format=%s $SHA)

# GitHub's checks of this commit: every job of its own .github/workflows/lab-checks.yml (which runs on every push to
# lab/main) must have passed. While they run: waiting. A failure, or a wait longer than 2 h, is reported once (exit 1,
# the failure alert) and then waited on quietly; a re-run that passes lets the commit through. No failed-sha here, so a
# re-run is picked up. GITHUB_CHECKS=off in the env file skips this, for example if GitHub Actions stop.
if [ "${GITHUB_CHECKS:-on}" != off ]; then
  git -C $NEXO_DIR show $SHA:.github/workflows/lab-checks.yml > $RUN/lab-checks.yml 2>/dev/null || rm -f $RUN/lab-checks.yml
  CHECKS=$(python3 "$HERE/github_checks.py" "$REPO" "$SHA" --workflow $RUN/lab-checks.yml --state $A/github-checks.json); rc=$?
  case $rc in
    0) echo "GitHub checks: $CHECKS" >> $LOG ;;
    3) status waiting "${CHECKS#wait: } (commit ${SHA:0:8})"; exit 0 ;;
    4) status waiting "${CHECKS#wait: } (commit ${SHA:0:8})"; exit 1 ;;
    5) status failed "GitHub checks of ${SHA:0:8} failed: ${CHECKS#fail: }"; exit 0 ;;
    *) status failed "GitHub checks of ${SHA:0:8} failed: ${CHECKS#fail: }"; exit 1 ;;
  esac
fi
echo "commit $SHA $SUBJECT (previous Nexo $PREV, Admin $PREV_ADMIN)" >> $LOG

# Admin migrations in this commit that this env has not applied yet (production: only ones staging applied). Without the
# list of what this database already has, every migration would look applied and be skipped in silence: stop instead.
[ -s $A/migrations-applied ] || fail "no list of the migrations this $ENV_NAME database has (migrations-applied, see the lab-autodeploy README)"
NEW_MIGRATIONS=$(git -C $NEXO_DIR ls-tree --name-only $SHA db/admin/migrations/ | xargs -n1 basename | sort | grep -vxF -f $A/migrations-applied || true)
if [ "$ENV_NAME" = production ] && [ -n "$NEW_MIGRATIONS" ]; then
  for m in $NEW_MIGRATIONS; do grep -qx "$m" $STAGING_STATE/migrations-applied || fail "migration $m has not run on staging"; done
fi

prepare() {
  cleanup
  git -C $NEXO_DIR worktree add -q --detach $BUILD $SHA &&
    mkdir -p $BUILD/frontends/nexo/public/vendor &&
    { [ -z "${NEXO_VENDOR_DIR:-}" ] || cp -n $NEXO_VENDOR_DIR/* $BUILD/frontends/nexo/public/vendor/; } &&
    (cd $BUILD/frontends/nexo && npm ci --no-audit --no-fund --silent) &&
    (cd $BUILD/packages/admin-ingest && npm ci --no-audit --no-fund --silent && npm run build --silent) &&
    (cd $BUILD/frontends/admin && npm ci --no-audit --no-fund --silent)
}
step "prepare" prepare
step "Nexo types (tsc)" bash -c "cd $BUILD/frontends/nexo && npx tsc --noEmit"
step "Nexo tests (vitest)" bash -c "cd $BUILD/frontends/nexo && npx vitest run --reporter=dot --maxWorkers=4"
step "Nexo build" bash -c "cd $BUILD/frontends/nexo && env $NEXO_BUILD_ENV VITE_BUILD_COMMIT=$SHA npx vite build --base $NEXO_BASE"
step "R syntax" bash -c "cd $BUILD && $RSCRIPT --vanilla tests/test_recursive_syntax.R"
step "collaboration tests" bash -c "cd $BUILD/frontends/nexo-collab && npm ci --no-audit --no-fund --silent && npm test"
step "Admin types (tsc)" bash -c "cd $BUILD/frontends/admin && npx tsc --noEmit"
step "Admin tests (vitest)" bash -c "cd $BUILD/frontends/admin && npx vitest run --reporter=dot --maxWorkers=4"

if [ "$FORCE" = "--check-only" ]; then status checked "all checks passed (not deployed)" $LOG; cleanup; exit 0; fi

# ---- deploy, keeping what is live now for a rollback
echo "== $(date +%T) deploy" >> $LOG
status deploying "backup"
BK=$A/backup; rm -rf "${BK:?}"; mkdir -p $BK
# Nothing is deployed yet: if this backup fails, stop here rather than deploy without a way back.
rsync -a --delete $NEXO_DIST/ $BK/nexo-dist/ >> $LOG 2>&1 || fail "backup of the live Nexo client"
rsync -a --delete $ADMIN_DIR/frontends/admin/.next/ $BK/admin-next/ >> $LOG 2>&1 || fail "backup of the live Admin build"
if [ -n "${COLLAB_DATA_DIR:-}" ]; then
  tar czf $BK/collab-data.tgz -C "$(dirname $COLLAB_DATA_DIR)" "$(basename $COLLAB_DATA_DIR)" >> $LOG 2>&1 || fail "backup of the collaboration data"
fi

# The new migrations go to the database in ONE transaction: a single server-side EXECUTE of all of them inside psql -1,
# so nothing (the Atlas, for one) reads a database with half of a deploy's migrations, and a failure changes nothing.
# The function catches the error and raises it again with a marker that carries this run's random tag and the SQLSTATE,
# so the failed statement's code is read without ambiguity (an error's CONTEXT quotes the whole script). When the
# database refuses for a reason of EXECUTE itself, not of the SQL (25001 not in a transaction block, 55P04 an enum value
# used before it commits, 0A000 not supported in EXECUTE: transaction commands, SELECT INTO, COPY to the client; 42601
# at a psql backslash command), nothing was applied, and the migrations are applied one transaction each, as before.
# So are migrations that change how SQL text is read (standard_conforming_strings, backslash_quote), because EXECUTE
# reads the whole script before running any of it. psql ending other than 0 or 3 (connection or docker lost) leaves the
# outcome unknown: MIGRATE_MODE=unknown, and deploys stop until someone checks. A lock is waited for 60 s at most.
psql_mig() { docker exec -i -e PGOPTIONS='-c lock_timeout=60s' $ADMIN_DB psql -U postgres -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -q "$@"; }
migrate() {  # after a full database backup; MIGRATE_MODE says how far it got (the caller's status)
  MIGRATE_MODE=preparing
  [ -n "$NEW_MIGRATIONS" ] || return 0
  local dump=$ROOT/db-backups/$ENV_NAME-$(date +%Y%m%d-%H%M%S)-before-${SHA:0:8}.sql.gz m tag rc code files=() direct=""
  docker exec $ADMIN_DB pg_dumpall -U postgres | gzip > $dump || return 1
  cp $A/migrations-applied ${dump%.sql.gz}.migrations-applied || return 1   # the list that matches the dump (RESTORE-DB.md)
  mkdir -p $RUN/migrations || return 1
  for m in $NEW_MIGRATIONS; do   # every file read whole before psql sees any of it
    git -C $NEXO_DIR show $SHA:db/admin/migrations/$m > $RUN/migrations/$m || return 1
    files+=("$RUN/migrations/$m")
  done
  tag="lab_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"   # quotes the migrations as one string; must not occur in them
  [ ${#tag} = 20 ] || return 1
  if grep -qF "$tag" "${files[@]}"; then echo "the quoting tag occurs in a migration"; return 1; fi
  if grep -q -i -E 'standard_conforming_strings|backslash_quote' "${files[@]}"; then
    direct=1; echo "a migration changes how SQL text is read: one transaction each"
  fi
  if [ -z "$direct" ]; then
    ( printf '%s\n' "CREATE FUNCTION pg_temp.lab_migrations(script text) RETURNS void LANGUAGE plpgsql AS \$f\$ BEGIN EXECUTE script; EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'LAB_MIGRATIONS_FAILED_$tag %', SQLSTATE USING ERRCODE = SQLSTATE, DETAIL = SQLERRM; END \$f\$;" || exit 1
      printf 'SELECT pg_temp.lab_migrations($%s$\n' "$tag" || exit 1
      for m in "${files[@]}"; do cat "$m" || exit 1; printf '\n' || exit 1; done
      printf '$%s$);\n' "$tag" || exit 1 ) > $RUN/migrations.sql || return 1
    MIGRATE_MODE=together
    echo "applying in one transaction: $(echo $NEW_MIGRATIONS)"
    psql_mig -1 < $RUN/migrations.sql > $RUN/migrations.out 2>&1; rc=$?
    cat $RUN/migrations.out
    case $rc in
      0) printf '%s\n' $NEW_MIGRATIONS >> $A/migrations-applied || { MIGRATE_MODE=unlisted; return 1; }
         return 0 ;;
      3) ;;
      *) MIGRATE_MODE=unknown; return 1 ;;
    esac
    code=$(sed -n -E "s/^(psql:[^ ]*: )?ERROR:  [0-9A-Z]{5}: LAB_MIGRATIONS_FAILED_$tag ([0-9A-Z]{5})\$/\2/p" $RUN/migrations.out | head -1)
    case "$code" in
      25001|55P04|0A000) ;;
      42601) grep -q -F 'DETAIL:  syntax error at or near "\"' $RUN/migrations.out || return 1 ;;
      *) return 1 ;;   # the SQL itself failed (or the wrapper did): rolled back together
    esac
    echo "these migrations cannot run inside one EXECUTE ($code, above); nothing was applied; one transaction each, as before"
  fi
  MIGRATE_MODE=separate
  for m in "${files[@]}"; do
    echo "applying $(basename "$m")"
    psql_mig -1 < "$m"; rc=$?
    case $rc in
      0) basename "$m" >> $A/migrations-applied || { MIGRATE_MODE=unlisted; return 1; } ;;
      3) return 1 ;;
      *) MIGRATE_MODE=unknown; return 1 ;;
    esac
  done
}
mkdir -p $ROOT/db-backups
status deploying "Admin database migrations"
MIGRATE_MODE=""
if ! migrate >> $LOG 2>&1; then
  echo "$SHA" > $A/failed-sha
  case "$MIGRATE_MODE" in
    preparing) status failed "the migrations could not be prepared (backup or reading them); the database did not change" $LOG ;;
    together) status failed "the migrations failed and were rolled back together; the database did not change" $LOG ;;
    unlisted|unknown)
      if [ "$MIGRATE_MODE" = unlisted ]; then why="the migrations were applied but could not be added to migrations-applied"
      else why="the database's answer to the migrations was lost: they may or may not have been applied"; fi
      printf '%s\n%s\n' "$why (commit ${SHA:0:8}: $(echo $NEW_MIGRATIONS))" "check the database, fix migrations-applied, then delete this file" > $A/migrations-blocked
      status broken "$why; deploys are stopped until migrations-applied is checked and migrations-blocked is removed" $LOG ;;
    *) status broken "a database migration failed; nothing else was deployed (database backup in db-backups)" $LOG ;;
  esac
  cleanup; exit 1
fi

put_nexo() {  # sha dist-dir
  for d in $NEXO_DIR $NEXO_COLLAB_DIR; do
    test -z "$(git -C $d status --short --untracked-files=no)" || { echo "uncommitted changes in $d"; return 1; }
  done
  if [ "$NEXO_COLLAB_DIR" != "$NEXO_DIR" ]; then
    git -C $NEXO_COLLAB_DIR fetch -q $NEXO_DIR "+refs/remotes/github/*:refs/remotes/github/*" || return 1
  fi
  git -C $NEXO_DIR checkout -q --detach $1 && git -C $NEXO_COLLAB_DIR checkout -q --detach $1 &&
    (cd $NEXO_COLLAB_DIR/frontends/nexo-collab && npm ci --no-audit --no-fund --silent) &&
    rsync -a --delete $2/ $NEXO_DIST/ &&
    systemctl --user restart $NEXO_UNITS
}
put_admin() {  # sha [next-dir to restore instead of building]
  git -C $ADMIN_DIR checkout -q -- frontends/admin/next-env.d.ts 2>/dev/null
  git -C $ADMIN_DIR checkout -q --detach $1 &&
    (cd $ADMIN_DIR/packages/admin-ingest && npm ci --no-audit --no-fund --silent && npm run build --silent) &&
    (cd $ADMIN_DIR/frontends/admin && npm ci --no-audit --no-fund --silent) &&
    if [ -n "${2:-}" ]; then rsync -a --delete $2/ $ADMIN_DIR/frontends/admin/.next/
    else (cd $ADMIN_DIR/frontends/admin && set -a && . $ADMIN_ENV_FILE && set +a &&
      NEXT_PUBLIC_BUILD_COMMIT=$1 NEXT_PUBLIC_DEPLOY_STATUS_PATH=${NEXO_BASE%/}/deploy-status.json npm run build); fi &&
    systemctl --user restart $ADMIN_UNIT
}
admin_up() {  # [commit]: Admin's health route reads the database (api/health) and, given a commit, this build answers
  local out code body
  for i in $(seq 1 40); do
    out=$(curl -s -m 10 -w '\n%{http_code}' http://127.0.0.1:$ADMIN_PORT$ADMIN_BASE/api/health 2>/dev/null)
    code=${out##*$'\n'}; body=${out%$'\n'*}
    if [ "$code" = 404 ] && [ -z "${1:-}" ]; then
      # A rollback to a build from before the health route: its sign-in page, as the probe was before. A forward deploy
      # always has the route, so there a 404 is a failure.
      [ "$(curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:$ADMIN_PORT$ADMIN_BASE/sign-in)" = 200 ] && { echo "Admin up (no health route: sign-in page)"; return 0; }
    elif [ "$code" = 200 ] && printf '%s' "$body" | grep -q '"status":"ok"'; then
      if [ -z "${1:-}" ] || printf '%s' "$body" | grep -q "\"commit\":\"$1\""; then return 0; fi
    fi
    sleep 3
  done
  echo "Admin health did not answer ok${1:+ on ${1:0:8}} (last answer: $code $body)"; return 1
}
wait_up() {  # nexo-sha [admin-commit]: Nexo API on that commit, collaboration service, nginx serves Nexo, Admin reads its database
  for i in $(seq 1 100); do
    curl -fsS -m 5 http://127.0.0.1:$NEXO_API_PORT/api/v1/health 2>/dev/null | grep -q "\"commit\":\"$1" && break
    sleep 3
  done
  curl -fsS -m 5 http://127.0.0.1:$NEXO_API_PORT/api/v1/health | grep -q "\"commit\":\"$1" || { echo "Nexo API not on ${1:0:8}"; return 1; }
  curl -fsS -m 5 http://127.0.0.1:$NEXO_COLLAB_PORT/collab/health >/dev/null || { echo "collaboration service down"; return 1; }
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $HOST" $NGINX$NEXO_BASE)
  { [ "$code" = 200 ] || [ "$code" = 401 ]; } || { echo "nginx $NEXO_BASE answered $code"; return 1; }
  admin_up "${2:-}"
}

status deploying "deploy Nexo and Admin"
if put_nexo $SHA $BUILD/frontends/nexo/dist >> $LOG 2>&1 && put_admin $SHA >> $LOG 2>&1 && wait_up $SHA $SHA >> $LOG 2>&1; then
  echo "$SHA" > $A/deployed-sha
  echo "$SHA" >> $A/deployed-list
  rm -f $A/failed-sha
  status deployed "$ENV_NAME is on ${SHA:0:8}" $LOG
  cleanup
  ls -1d $A/runs/* | head -n -30 | xargs -r rm -rf
  exit 0
fi

echo "== $(date +%T) $ENV_NAME did not come up on ${SHA:0:8}; rolling the code back" >> $LOG
echo "$SHA" > $A/failed-sha
put_nexo $PREV $BK/nexo-dist >> $LOG 2>&1
put_admin $PREV_ADMIN $BK/admin-next >> $LOG 2>&1
if wait_up $PREV >> $LOG 2>&1; then
  status rolled-back "$ENV_NAME did not come up on ${SHA:0:8}; it is back on ${PREV:0:8}" $LOG
else
  status broken "$ENV_NAME did not come up on ${SHA:0:8} nor after the rollback to ${PREV:0:8}" $LOG
fi
cleanup
exit 1
