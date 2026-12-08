#!/usr/bin/env bash
# Test of unit-failed.sh with fake systemctl, journalctl and curl on PATH (no systemd, no network, no real key).
# Run: bash frontends/deploy/lab-alerts/test_unit_failed.sh   (exit 0 when every check passes)
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/state"
fails=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }

cat > "$T/bin/systemctl" <<'SH'
#!/bin/sh
# systemctl --user show <unit> -p <Prop> --value
case "$5" in
  Description) echo "Synthetic hourly job (production)" ;;
  Result) echo "exit-code" ;;
  ExecMainStatus) echo "22" ;;
  ExecMainExitTimestamp) echo "Mon 2026-12-07 23:17:01 EST" ;;
esac
SH
cat > "$T/bin/journalctl" <<'SH'
#!/bin/sh
echo "2026-12-07T23:17:01-05:00 server sh[1]: curl: (22) The requested URL returned error: 503"
SH
cat > "$T/bin/curl" <<'SH'
#!/bin/sh
# Keeps what it was given: the config on stdin and the --data-binary file. FAKE_CURL_FAIL=1 makes it fail.
cat > "$FAKE_OUT.config"
for a in "$@"; do case "$a" in @*) cp "${a#@}" "$FAKE_OUT.body" ;; esac; done
echo call >> "$FAKE_OUT.calls"
[ -z "${FAKE_CURL_FAIL:-}" ]
SH
chmod +x "$T/bin/"*

run() { env PATH="$T/bin:$PATH" FAKE_OUT="$T/out" ALERT_STATE_DIR="$T/state" RESEND_API_KEY=fake-resend-value \
  ALERT_FROM="Lab alerts <alerts@example.org>" ALERT_TO="one@example.org, two@example.org" "$@"; }
calls() { [ -f "$T/out.calls" ] && wc -l < "$T/out.calls" | tr -d ' ' || echo 0; }

out="$(run bash "$HERE/unit-failed.sh" admin-clinical-sync@production.service)"; rc=$?
check "first failure is mailed (exit 0)" '[ $rc = 0 ] && [ "$(calls)" = 1 ]'
check "the key goes to curl on stdin, not on its command line" 'grep -q "Authorization: Bearer fake-resend-value" "$T/out.config"'
body() { python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$T/out.body" "$1"; }
check "subject names the unit" '[ "$(body "m[\"subject\"]")" = "[lab server] admin-clinical-sync@production.service failed" ]'
check "both recipients" '[ "$(body "m[\"to\"]")" = "['"'"'one@example.org'"'"', '"'"'two@example.org'"'"']" ]'
check "text has how it ended and the log" 'body "m[\"text\"]" | grep -q "result exit-code, exit status 22" && body "m[\"text\"]" | grep -q "returned error: 503"'
check "the repeat window is stamped" '[ -f "$T/state/admin-clinical-sync@production.service.sent" ]'

out="$(run bash "$HERE/unit-failed.sh" admin-clinical-sync@production.service)"; rc=$?
check "a second failure within 6 h is not mailed" '[ $rc = 0 ] && [ "$(calls)" = 1 ] && printf "%s" "$out" | grep -q "not mailed"'

touch -t 202001010000 "$T/state/admin-clinical-sync@production.service.sent"
out="$(run bash "$HERE/unit-failed.sh" admin-clinical-sync@production.service)"; rc=$?
check "after the window it is mailed again" '[ $rc = 0 ] && [ "$(calls)" = 2 ]'

out="$(run bash "$HERE/unit-failed.sh" --test lab-autodeploy@staging.service)"; rc=$?
check "--test mails, marked TEST, without a stamp" '[ $rc = 0 ] && [ "$(calls)" = 3 ] && body "m[\"subject\"]" | grep -q "TEST" && [ ! -f "$T/state/lab-autodeploy@staging.service.sent" ]'

out="$(run env FAKE_CURL_FAIL=1 bash "$HERE/unit-failed.sh" lipidomic-admin-prod-backup.service)"; rc=$?
check "a mail that cannot be sent exits 1 and is not stamped" '[ $rc = 1 ] && [ ! -f "$T/state/lipidomic-admin-prod-backup.service.sent" ]'

out="$(env PATH="$T/bin:$PATH" ALERT_STATE_DIR="$T/state" RESEND_API_KEY= ALERT_FROM=x ALERT_TO=y bash "$HERE/unit-failed.sh" x.service 2>&1)"; rc=$?
check "without a key it refuses" '[ $rc != 0 ] && printf "%s" "$out" | grep -q "RESEND_API_KEY is not set"'

[ "$fails" = 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
