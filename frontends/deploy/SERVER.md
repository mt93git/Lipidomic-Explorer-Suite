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
| Clinical workbook sync, hourly at :17 | `admin-clinical-sync@.service`, `.timer` (same env files as the results check) | `clinical-sync/` |
| Gateway watch, every 5 minutes | `admin-gateway-watch.service`, `.timer`, `admin-gateway-watch.sh` (in `~/lab-deploy/bin/`) | `gateway-watch/` |
| Admin production backup, copies on other disks, monthly restore test | `lipidomic-admin-prod-backup`, `admin-backup-offsite`, `admin-backup-restore-test` | `admin-backup/` |
| Nexo collaboration backup, 03:40 | `nexo-collab-backup.service`, `.timer` (the script is `frontends/nexo-collab/scripts/backup.mjs`) | `nexo-collab-backup/` |
| Failure alerts and the daily health mail | `lab-unit-failed@.service`, `onfailure.conf`; `lab-health-mail.service`, `.timer` | `lab-alerts/`, `lab-health/` |

The clinical sync runs through Admin's `POST /api/cron/clinical-workbook`, which reads the workbook through the
signed-in Chrome of the server (`rtx-browser-session/README.md` says how to sign it in again).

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
