# Restoring an Admin database from its pre-migration dump

Before it applies new migrations, `autodeploy.sh` writes the whole database (`pg_dumpall | gzip`) to
`~/lab-deploy/db-backups/<env>-<time>-before-<sha>.sql.gz`. Each migration runs in one transaction, so a migration that
fails changes nothing and needs no restore. This page is for a migration that ran and did something wrong.

**A restore puts the whole database back to the moment of the dump.** Everything written after it is lost: Admin edits,
new users and password changes, uploaded files' records. The person in charge of the lab decides it; write down what
was done after the dump before starting. Production's nightly encrypted backup (`../admin-backup`) is the other way back.

## Steps (for production; staging is the same with `staging` names)

The stack's folder is `~/lipidomic-admin-prod`; its compose command is
`docker compose -p lipidomic-admin-prod -f compose.yml -f compose.admin.yml -f compose.mail.yml` (written `dc` below).

1. **Test the dump.** It must end with `RESTORE OK` (a throwaway database; nothing live is touched):
   ```bash
   bash ~/lab-deploy/restore-db-dump.sh ~/lab-deploy/db-backups/<dump>.sql.gz
   ```
2. **Stop what writes.** `systemctl --user stop lab-autodeploy@production.timer`, then the Admin
   (`systemctl --user stop <ADMIN_UNIT>`), then `dc stop rest storage auth`.
3. **Keep the current state**, wrong as it is: `systemctl --user start lipidomic-admin-prod-backup.service` (or, on
   staging, `docker exec <db container> pg_dumpall -U postgres | gzip > ~/lab-deploy/db-backups/staging-<time>-replaced.sql.gz`).
4. **A new, empty data folder.** `dc stop db`, then `sudo mv data/db data/db.replaced-<time>` (never delete it), then
   `dc up -d --wait db`: the database starts from scratch with the stack's own settings.
5. **Restore into it.** The script refuses any database that already has an admin schema:
   ```bash
   bash ~/lab-deploy/restore-db-dump.sh ~/lab-deploy/db-backups/<dump>.sql.gz --into lipidomic-admin-prod-db-1
   ```
   It must end with `RESTORE OK`.
6. **The migrations list.** `~/lab-deploy/production/migrations-applied` still lists the migrations of the deploy that
   made the dump (its log, `~/lab-deploy/production/runs/<time>-<sha>/log.txt`, says `applying 00NN_…`). Leave them
   listed: the auto-deploy applies every migration that is not, so removing one would run it again. The fix goes in a
   new migration.
7. **Start again.** `dc up -d --wait rest storage auth`, `docker exec lipidomic-admin-prod-gateway-1 nginx -s reload`,
   `systemctl --user start <ADMIN_UNIT>`. Check `curl -s http://127.0.0.1:<ADMIN_PORT>/admin/api/health` says
   `"status":"ok"`, and sign in.
8. **Deploys again** once the fix is merged: `systemctl --user start lab-autodeploy@production.timer`.

## What was tested

08-12-2026, on the lab's server: steps 1 and 5's restore (the same script and commands, into throwaway databases of the
same image) with a staging dump (54 tables; 197 clients, 484 users) and with production's dump from before the
0065 deploy (54 tables; 49 patients, 63 visits, 6 users): `RESTORE OK`, every count equal to the dump. The guard
refused the live staging database. Steps 2 to 4, 7 and 8 are the stack's usual commands; they were not run on a live
stack. Two things the test found, and the steps above already follow:

- A just-created database has older `auth` and `storage` tables than the live one had (GoTrue and Storage add columns
  as they upgrade); restored over them, the dump's users did not load (0 of 484). The script drops those two schemas
  first, so the dump creates them as they were.
- Restoring only the `admin` schema over a live database does not work: Storage's access rules use admin functions
  (`is_study_files_path`), so they cannot be dropped and created again alone. Hence the whole database, into a new
  data folder.
