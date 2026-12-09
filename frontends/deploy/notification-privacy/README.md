# Admin email log privacy (daily)

The email log (`admin.notification_log`, Notifications page) keeps no recipient address older than 12 months (0075,
review of 0075 in 0076). Once a day this timer calls `POST <ADMIN_URL>/api/cron/pseudonymise-notifications` with
`Authorization: Bearer <ADMIN_CRON_SECRET>`. Admin calls the database function
`admin.pseudonymise_notification_addresses(p_limit)` with its service key by batches of 500 rows, each batch its own
short transaction, the oldest rows first, at most 200 batches a run: every address of a row older than 12 months becomes
`pseudonym:` + 16 hex digits (stable per address), and every address in that row's delivery error becomes
`[address removed]`.

Admin answers 404 while `ADMIN_CRON_SECRET` is not set in its environment, 401 with a wrong secret, 503 when it has no
service key or its Supabase settings are incomplete, 503 in the demo (`ADMIN_MOCK=1`, which has no email log), 500
when the database refuses or answers something that is not a count, and otherwise 200 with
`{"pseudonymised": n, "more": false}` (`"more": true`: rows are still due, also rows another run holds; the next run
goes on and the server log says so). The unit succeeds only on HTTP 200 with exactly that answer; anything else, a
redirect too (it is never followed: the POST would not reach the cron), fails the unit and the failure-alert drop-in
mails it.

Safe to run again at any time, also by hand or twice at once: each run changes only what is due (rows already
pseudonymised are skipped, two runs at once never wait for each other or change one row twice), and a run with nothing
left answers `{"pseudonymised": 0, "more": false}`. `Persistent=true` runs a day the server missed at the next boot.

It uses the results check's env files (`~/.config/admin-results-check/<env>.env`: `ADMIN_URL`, `ADMIN_CRON_SECRET`).
Example only: nothing installs it. To install for one environment (as the user that runs the services), after the
results check (`../results-check/README.md`) and the failure alerts (`../lab-alerts/README.md`):

```bash
cp admin-notification-privacy@.service admin-notification-privacy@.timer ~/.config/systemd/user/
mkdir -p ~/.config/systemd/user/admin-notification-privacy@.service.d
cp ../lab-alerts/onfailure.conf ~/.config/systemd/user/admin-notification-privacy@.service.d/lab-alerts.conf
systemctl --user daemon-reload
systemctl --user start admin-notification-privacy@staging.service && journalctl --user -u admin-notification-privacy@staging -n 5
systemctl --user enable --now admin-notification-privacy@staging.timer
systemctl --user list-timers 'admin-notification-privacy@*'
```

For production, the same with `production` after migration 0076 is applied there; check the first run's journal line
(`{"pseudonymised": n, ...}`) before leaving it to the timer.
