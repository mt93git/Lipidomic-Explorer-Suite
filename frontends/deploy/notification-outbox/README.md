# Admin email outbox (every minute)

Since migration 0085 (risk 9) every Admin email is first written to `admin.notification_outbox`, in the event's own
transaction where the database writes the event (a withdrawn dataset, a file shown to the client, the results check, a
refused clinical workbook session) and otherwise right after it, before the person's page answers. The process that
handled the request sends it right after; if that process stopped (every deploy restarts it), this timer sends it.
Once a minute it calls `POST <ADMIN_URL>/api/cron/notification-outbox` with `Authorization: Bearer <ADMIN_CRON_SECRET>`.
Admin takes one due row at a time (`admin.claim_notification_outbox`: a 15-minute reservation, never the same row as
another run), emails each recipient with Resend's `Idempotency-Key` `<row>:<person>` (a retry of an email Resend already
accepted is not sent again), logs each recipient in `admin.notification_log` right after its send, and finishes the row:
done, or tried again later after a failed send (15 minutes times the attempts, six at most; a row first taken more
than 23 hours ago is given up, since Resend keeps a key 24 hours). At most 50 rows or 90 seconds a run. A grouped "files
shared" email is due 5 minutes after the first file, at most one an hour per order: this timer sends it.

Admin answers 404 while `ADMIN_CRON_SECRET` is not set in its environment, 401 with a wrong secret, 503
`{"error":"incomplete_configuration"}` when it has no Supabase settings or service key (never a 200 with zeros), 500
when the database refuses (see the server log), and otherwise 200 with one line,
`{"claimed":n,"done":n,"retry":n,"postponed":n,"released":n,"lost":n,"failed":[...]}`: what SQL did with each row it
took (0086), and in `failed` the rows pending alert, as `"<outbox id>:gave_up"`, `":expired"` or `":overdue"` (an id,
never personal data: `SELECT kind, order_id, outcome FROM admin.notification_outbox WHERE id = ...` says which email).
Since 0087 a row given up or expired stays pending alert, whichever worker closed it, and is listed again every hour
until someone acknowledges it (as the migration owner: `SELECT admin.acknowledge_notification_outbox(ARRAY['<id>']::uuid[])`).
The client's release and withdrawal emails never expire nor give up: they are retried (at most hourly) until delivered,
and from their sixth attempt or one day old they are listed hourly as `overdue`; once the client was told another way,
`SELECT admin.resolve_notification_outbox('<id>')` closes one (resolved, no longer sent nor listed).
The unit checks curl's exit, the HTTP status and the body separately: it succeeds on curl exit 0, HTTP 200 and exactly
that one-line answer with `failed` empty (printed to the journal when it claimed something). `failed` not empty fails
the unit with the ids, so the failure-alert drop-in mails them. Admin not answering (connection refused, or 502/503
from the gateway while Admin restarts) is left to the next minute up to 9 runs in a row (counted in
`~/.local/state/admin-notification-outbox/<env>/unavailable`, `StateDirectory=`); the 10th fails. Without that state
directory, or when the count cannot be written there, the unit fails (0087): the count never restarts at zero unseen. Anything else, a
redirect too (never followed), fails the unit and the failure-alert drop-in mails it.
Safe to run again at any time, also by hand or twice at once.
Known and accepted: during a deploy, an Admin of the previous version still serving requests may queue the email of an
acquired batch or of an applied clinical workbook a second time, so that one email can arrive twice.

It uses the results check's env files (`~/.config/admin-results-check/<env>.env`: `ADMIN_URL`, `ADMIN_CRON_SECRET`).
Example only: nothing installs it. To install for one environment (as the user that runs the services), after the
results check (`../results-check/README.md`) and the failure alerts (`../lab-alerts/README.md`), once migrations 0085
to 0088 (one change: the deploy applies them together, in one transaction) are applied to that environment's database
(0086 defines `admin.expire_notification_outbox`, 0087 the alert it now returns, and 0088 completes 0087):

```bash
cp admin-notification-outbox@.service admin-notification-outbox@.timer ~/.config/systemd/user/
mkdir -p ~/.config/systemd/user/admin-notification-outbox@.service.d
cp ../lab-alerts/onfailure.conf ~/.config/systemd/user/admin-notification-outbox@.service.d/lab-alerts.conf
systemctl --user daemon-reload
systemctl --user start admin-notification-outbox@staging.service && journalctl --user -u admin-notification-outbox@staging -n 5
systemctl --user enable --now admin-notification-outbox@staging.timer
systemctl --user list-timers 'admin-notification-outbox@*'
```

For production, the same with `production` after the migration is applied there.
