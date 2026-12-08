#!/usr/bin/env bash
# Failure alert of the server's timers: lab-unit-failed@<unit>.service runs it when <unit> fails (OnFailure= from the
# drop-in onfailure.conf). It emails, through Resend, which unit failed, when, how it ended and the end of its log.
# A unit that keeps failing is mailed again at most every ALERT_REPEAT_HOURS (6), so an hourly timer that stays broken
# sends 4 mails a day, not 24; the daily health mail (../lab-health) lists every failed unit anyway.
#
# Usage: unit-failed.sh [--test] <unit>     --test: mail now, marked TEST, ignoring the repeat window
# Settings (the unit's EnvironmentFile, see env.example): RESEND_API_KEY, ALERT_FROM, ALERT_TO (comma-separated);
# optional ALERT_SCOPE (--user, the default, or --system), ALERT_REPEAT_HOURS, ALERT_STATE_DIR.
# Exit 1 when the mail could not be sent.
set -uo pipefail

TEST=""
if [ "${1:-}" = --test ]; then TEST=1; shift; fi
UNIT="${1:?usage: unit-failed.sh [--test] <unit>}"
SCOPE="${ALERT_SCOPE:---user}"
REPEAT_H="${ALERT_REPEAT_HOURS:-6}"
STATE="${ALERT_STATE_DIR:-$HOME/.local/state/lab-alerts}"
: "${RESEND_API_KEY:?RESEND_API_KEY is not set}" "${ALERT_FROM:?ALERT_FROM is not set}" "${ALERT_TO:?ALERT_TO is not set}"

mkdir -p "$STATE" && chmod 700 "$STATE"
SENT="$STATE/$UNIT.sent"
if [ -z "$TEST" ] && [ -f "$SENT" ] && [ -z "$(find "$SENT" -mmin "+$((REPEAT_H * 60))")" ]; then
  echo "$UNIT failed again; already mailed less than $REPEAT_H h ago ($(cat "$SENT")), not mailed"
  exit 0
fi

show() { systemctl "$SCOPE" show "$UNIT" -p "$1" --value 2>/dev/null; }
DESC="$(show Description)"; RESULT="$(show Result)"; STATUS="$(show ExecMainStatus)"; WHEN="$(show ExecMainExitTimestamp)"
LOG="$(journalctl "$SCOPE" -u "$UNIT" -n 15 -o short-iso --no-pager 2>/dev/null | cut -c1-240)"
export UNIT SCOPE REPEAT_H TEST DESC RESULT STATUS WHEN LOG
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT
python3 - > "$BODY" <<'PY'
import json, os
e = os.environ
more = f"journalctl {'--user ' if e['SCOPE'] == '--user' else ''}-u {e['UNIT']} -n 100"
text = f"""{e['UNIT']} failed on the lab server.

What:  {e['DESC'] or '-'}
When:  {e['WHEN'] or '-'}
How:   result {e['RESULT'] or '-'}, exit status {e['STATUS'] or '-'}

Last log lines:
{e['LOG'] or '(none)'}

More, on the server: {more}
While it keeps failing, this unit is mailed again at most every {e['REPEAT_H']} h. The daily health mail lists every failed unit.
"""
print(json.dumps({
    'from': e['ALERT_FROM'],
    'to': [a.strip() for a in e['ALERT_TO'].split(',') if a.strip()],
    'subject': ('[lab server] TEST: ' if e['TEST'] else '[lab server] ') + f"{e['UNIT']} failed",
    'text': text,
}))
PY
# The key goes to curl on stdin (--config -), never on its command line.
if printf 'header = "Authorization: Bearer %s"\nheader = "Content-Type: application/json"\n' "$RESEND_API_KEY" \
   | curl --fail --silent --show-error --max-time 30 --config - --data-binary "@$BODY" https://api.resend.com/emails > /dev/null; then
  [ -n "$TEST" ] || date '+%Y-%m-%dT%H:%M:%S%z' > "$SENT"
  echo "mailed: $UNIT failed${TEST:+ (test)}"
else
  echo "ERROR could not mail the failure of $UNIT"
  exit 1
fi
