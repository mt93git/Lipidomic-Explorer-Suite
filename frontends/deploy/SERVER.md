# The lab's server: what runs Admin and Nexo, and where each piece is

Checked on the server on 08-12-2026. Everything below runs as the user that runs the services (systemd user units,
`loginctl enable-linger`), except the two system units at the end. `~` is that user's home. Install a unit by copying it
to `~/.config/systemd/user/` (its `.d/` drop-ins too), then `systemctl --user daemon-reload` and `enable --now` the
timer or service. Every timer's service also gets the failure-alert drop-in (`lab-alerts/onfailure.conf`).

## In this repository

| What | Units and files | Folder |
| --- | --- | --- |
| Admin, production (`/admin`, port 3981) | `lipidomic-admin-prod.service` (checkout `~/lipidomic-admin-prod-app`, env file `~/lipidomic-admin-prod.env`) | `app-units/` |
| Admin, staging (`/admin-staging`, port 3980) | `lipidomic-admin.service` (checkout `~/lipidomic-admin`, env file `~/lipidomic-admin.env`) | `app-units/` |
| Nexo API, production (port 3960) | `lipidomic-api.service` and its drop-in `lipidomic-api.service.d/prod.conf`, which replaces the older spike settings | `app-units/` |
| Nexo API, staging (port 3971) | `nexo-admin-staging.service` and `nexo-admin-staging.service.d/path.conf` | `app-units/` |
| Nexo collaboration service | `nexo-collab.service` (production), `nexo-collab-staging.service` (port 3975) | `app-units/` |
| Admin database stacks | `~/lipidomic-admin-prod` and `~/lipidomic-admin-staging` (docker compose) | `admin-stack/` |
| Auto-deploy, both environments | `lab-autodeploy@.service`, `.timer`, `autodeploy.sh`, `github_checks.py`, `restore-db-dump.sh` | `lab-autodeploy/` |
| Results check, hourly | `admin-results-check@.service`, `.timer` | `results-check/` |
| Old notification addresses, daily | `admin-notification-privacy@.service`, `.timer` (same env files as the results check) | `notification-privacy/` |
| Email outbox, every minute | `admin-notification-outbox@.service`, `.timer` (same env files as the results check) | `notification-outbox/` |
| Clinical workbook sync, hourly at :17 | `admin-clinical-sync@.service`, `.timer` (same env files as the results check) | `clinical-sync/` |
| Gateway watch, every 5 minutes | `admin-gateway-watch.service`, `.timer`, `admin-gateway-watch.sh` (in `~/lab-deploy/bin/`) | `gateway-watch/` |
| Admin production backup, copies on other disks, monthly restore test | `lipidomic-admin-prod-backup`, `admin-backup-offsite`, `admin-backup-restore-test` | `admin-backup/` |
| Nexo collaboration backup, 03:40 | `nexo-collab-backup.service`, `.timer` (the script is `frontends/nexo-collab/scripts/backup.mjs`) | `nexo-collab-backup/` |
| Failure alerts and the daily health mail | `lab-unit-failed@.service`, `onfailure.conf`; `lab-health-mail.service`, `.timer` | `lab-alerts/`, `lab-health/` |

The clinical sync runs through Admin's `POST /api/cron/clinical-workbook`, which reads the workbook through the
signed-in Chrome of the server (`rtx-browser-session/README.md` says how to sign it in again).

**Old notification addresses, daily.** Since migrations 0075 and 0076, Admin's
`POST /api/cron/pseudonymise-notifications` replaces the recipient address of every email-log row
(`admin.notification_log`) older than 12 months by a stable pseudonym (`pseudonym:` + 16 hex digits), and every address
in that row's delivery error by `[address removed]`, through the database function
`admin.pseudonymise_notification_addresses(p_limit)` and the service key, by batches of 500 rows (each its own short
transaction, at most 200 a run). It is protected like the results check: `Authorization: Bearer <ADMIN_CRON_SECRET>`;
404 while `ADMIN_CRON_SECRET` is not set in that Admin's environment, 401 with a wrong secret, 503 without a service key
or with incomplete Supabase settings, 500 when the database refuses or answers something that is not a count (see the
server log), and otherwise 200 with `{"pseudonymised": n, "more": false|true}`. Running it again, or twice at once,
changes nothing that is not due. The timer is `admin-notification-privacy@.timer` (`OnCalendar=daily`,
`RandomizedDelaySec=30min`, `Persistent=true`), one instance per environment, which starts
`admin-notification-privacy@<env>.service` (a POST that must answer HTTP 200 and the route's JSON, env file `~/.config/admin-results-check/<env>.env`)
with the failure-alert drop-in. Installed by the coordinator after the merge, per environment
(`notification-privacy/README.md`): `systemctl --user enable --now admin-notification-privacy@staging.timer`, then,
once 0076 is applied to production, `systemctl --user enable --now admin-notification-privacy@production.timer`;
`systemctl --user list-timers 'admin-notification-privacy@*'` shows both.

**Email outbox, every minute.** Since migration 0085 (risk 9) every Admin email is written to
`admin.notification_outbox` before it is sent, so a restart no longer loses it. Admin's
`POST /api/cron/notification-outbox` sends what is due: one row at a time under a 15-minute reservation (two runs never
take the same row), each recipient with Resend's `Idempotency-Key` `<row>:<person>` and its own log row, failed sends
retried (six attempts, never more than 23 hours after the first). Protected like the results check (`Authorization:
Bearer <ADMIN_CRON_SECRET>`; 404 without it, 401 with a wrong one, 500 when the database refuses), it answers 200 with
`{"claimed": n, "done": n, "retry": n}`. The timer is `admin-notification-outbox@.timer` (`OnCalendar=*-*-* *:*:00`,
`AccuracySec=5s`, `Persistent=false`), one instance per environment, which starts `admin-notification-outbox@<env>.service`
(a POST that must answer HTTP 200 and the route's JSON; Admin not answering while it restarts, curl 7 or HTTP 502/503,
is left to the next minute; env file `~/.config/admin-results-check/<env>.env`) with the failure-alert drop-in.
Installed by the coordinator after the merge, per environment, once the migration is applied there
(`notification-outbox/README.md`): `systemctl --user enable --now admin-notification-outbox@staging.timer`, then
`systemctl --user enable --now admin-notification-outbox@production.timer`; `systemctl --user list-timers
'admin-notification-outbox@*'` shows both.

## Only on the server, on purpose

- **Environment files** (secrets): the apps' env files above, `~/nexo-*.env`, `~/.config/lab-autodeploy/<env>.env`,
  `~/.config/admin-results-check/<env>.env`, `~/.config/admin-backup/backup.env`, `~/.config/lab-alerts/alerts.env`, and
  each stack's `.env`. Production's stack `.env` travels inside every encrypted backup (`recovery.env`); the others do
  not leave the server, so after a lost disk they are written again (the keys come from the stack's `.env`, the Resend
  key from Resend).
- **nginx** (`/etc/nginx/conf.d/lipidomic-explorer.conf`) and **cloudflared** (`/etc/cloudflared/lipidomic-explorer.yml`,
  run by the system unit `lipidomic-explorer-tunnel.service`): they hold the site's host names, which this repository
  does not take.
- **Disabled, not used:** `lipidomic-pilot-backup` and `lipidomic-pilot-monitor` (the first Supabase pilot),
  `lipidomic-team-staging` and `lipidomic-team-ana` (Team pilots), and the system units `lipidomic-explorer` and
  `lipidomic-max-original` (Classic).
