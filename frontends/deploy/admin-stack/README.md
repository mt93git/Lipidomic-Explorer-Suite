# Admin database stack (Supabase, docker compose)

One stack per environment on the lab's server: `~/lipidomic-admin-prod` (compose project `lipidomic-admin-prod`, gateway
on `127.0.0.1:55544`) and `~/lipidomic-admin-staging` (`lipidomic-admin-staging`, gateway on `127.0.0.1:55444`). These
are production's files as they are on the server on 08-12-2026. Staging's differ in three places: the gateway port in
`compose.admin.yml` (55444), its own values in `compose.mail.yml`, and the link in `auth-email/recovery.html`, which goes
to `/admin-staging/reset-password` (production's goes to `/admin/reset-password`).

| File | What |
| --- | --- |
| `compose.yml` | Postgres (`supabase/postgres:17.6.1.136`), PostgREST, Storage (files under `data/objects`) and GoTrue, with their memory limits. Database files in `data/db`. |
| `compose.admin.yml` | Exposes the `admin` schema through PostgREST, turns on TOTP in GoTrue, and adds the nginx gateway that Admin talks to. |
| `compose.mail.yml` | GoTrue's password-recovery email through Resend (SMTP). The three `<…>` values are this site's: fill them in. |
| `gateway.conf` | The gateway: `/rest/v1/`, `/auth/v1/`, `/storage/v1/` and the email template. |
| `bootstrap.sql` | First start only: gives the service roles the database password. |
| `setup_env.py` | Writes a new `.env` with fresh credentials (refuses to overwrite one; prints none). |
| `auth-email/recovery.html` | The recovery email's template. |

The compose command (as in `../admin-backup/backup.py`):
`docker compose -p lipidomic-admin-prod -f compose.yml -f compose.admin.yml -f compose.mail.yml`.

## `.env` (mode 600, never in git)

`DB_PASSWORD`, `JWT_SECRET`, `ANON_KEY`, `SERVICE_KEY`, `REST_PORT`, `STORAGE_PORT`, `AUTH_PORT`, `RESEND_API_KEY`
and, on staging, `ADMIN_MAIL_FROM`. Both servers' `.env` also have a `GATEWAY_PORT` that no compose file reads: the
gateway's port is the one written in `compose.admin.yml`. Admin's own env file carries the same `ANON_KEY` and
`SERVICE_KEY` (as `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`).

**`setup_env.py` makes `ANON_KEY` and `SERVICE_KEY` valid for 365 days.** Production's expire on 11-11-2027 and
staging's on 08-11-2027 (read from their `exp` on 08-12-2026). Before then they need new keys signed with the same
`JWT_SECRET`, in the stack's `.env` and in Admin's env file, and a restart of both.

## A new stack

1. In an empty folder with these files: `python3 setup_env.py --rest <port> --storage <port>`, then add `AUTH_PORT` and
   `RESEND_API_KEY` to `.env`, write a free gateway port in `compose.admin.yml`, fill in the `<…>` values of
   `compose.mail.yml`, and put the stack's Admin base path in the link of `auth-email/recovery.html`.
2. `docker compose -p <project> -f compose.yml -f compose.admin.yml -f compose.mail.yml up -d --wait`.
3. Then either the database from a backup (`../admin-backup/README.md`, `../lab-autodeploy/RESTORE-DB.md`), or the
   migrations `db/admin/migrations/` in order, each in one transaction, as `../lab-autodeploy/autodeploy.sh` applies them.
