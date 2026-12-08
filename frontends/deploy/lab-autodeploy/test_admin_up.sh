#!/usr/bin/env bash
# Test of autodeploy.sh's admin_up (the post-deploy probe), taken from the script itself and run with a fake curl and a
# no-op sleep: no server, no network. Run: bash frontends/deploy/lab-autodeploy/test_admin_up.sh (exit 0 when all pass).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
sed -n '/^admin_up() {/,/^}/p' "$HERE/autodeploy.sh" > "$T/admin_up.sh"
[ -s "$T/admin_up.sh" ] || { echo "FAIL admin_up not found in autodeploy.sh"; exit 1; }
SHA=0123456789abcdef0123456789abcdef01234567
fails=0

# probe <health code> <health body> <sign-in code> [commit]: runs admin_up against a fake curl, prints its exit code
probe() {
  cat > "$T/curl" <<SH
#!/bin/sh
case "\$*" in
  *api/health*) printf '%s\n%s' '$2' '$1' ;;
  *sign-in*) printf '%s' '$3' ;;
esac
SH
  chmod +x "$T/curl"
  ( PATH="$T:$PATH"; ADMIN_PORT=1; ADMIN_BASE=/admin; sleep() { :; }; . "$T/admin_up.sh"; admin_up "${4:-}" > /dev/null; echo $? )
}

OK_SHA="{\"status\":\"ok\",\"commit\":\"$SHA\"}"
OK_OTHER='{"status":"ok","commit":"ffffffffffffffffffffffffffffffffffffffff"}'
DB_DOWN="{\"status\":\"database\",\"commit\":\"$SHA\"}"
DEMO='{"status":"demo","commit":"unknown"}'
# expect <exit> <label> <probe args...>
expect() { local want=$1 label=$2; shift 2; local got; got=$(probe "$@"); if [ "$got" = "$want" ]; then echo "ok   $label"; else echo "FAIL $label (exit $got, wanted $want)"; fails=$((fails + 1)); fi; }
expect 0 "forward deploy: ok on the deployed commit passes" 200 "$OK_SHA" 200 $SHA
expect 1 "forward deploy: ok on another commit fails" 200 "$OK_OTHER" 200 $SHA
expect 1 "forward deploy: database down (503) fails" 503 "$DB_DOWN" 200 $SHA
expect 1 "forward deploy: no health route (404) fails even if sign-in answers" 404 "" 200 $SHA
expect 0 "rollback: ok on any commit passes" 200 "$OK_OTHER" 200
expect 0 "rollback to a build without the route: sign-in 200 passes" 404 "" 200
expect 1 "rollback to a build without the route: sign-in down fails" 404 "" 502
expect 1 "rollback: demo (503) fails" 503 "$DEMO" 200

[ "$fails" = 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
