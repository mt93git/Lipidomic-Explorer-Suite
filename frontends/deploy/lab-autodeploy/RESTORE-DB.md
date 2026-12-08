# Restoring an Admin database from its pre-migration dump

Before it applies new migrations, `autodeploy.sh` writes the whole database (`pg_dumpall | gzip`) to
`~/lab-deploy/db-backups/<env>-<time>-before-<sha>.sql.gz`, and next to it, as
`<env>-<time>-before-<sha>.migrations-applied` (the same name with `.migrations-applied` in place of `.sql.gz`), the list of
migrations that database had at that moment. A deploy's new migrations run in one transaction (one each only when the
database refuses to share it), so migrations that fail change nothing and need no restore. This page is for a
migration that ran and did something wrong.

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
2. **Keep the current state**, wrong as it is, while everything still runs (the backup stops the APIs for a moment and
   starts them again): `systemctl --user start lipidomic-admin-prod-backup.service` (on staging:
   `docker exec lipidomic-admin-staging-db-1 pg_dumpall -U postgres | gzip > ~/lab-deploy/db-backups/staging-<time>-replaced.sql.gz`).
3. **Stop deploys and the nightly backup, and hold the deploy lock.** Once step 2's backup has finished:
   `systemctl --user stop lab-autodeploy@production.timer lab-autodeploy@staging.timer lipidomic-admin-prod-backup.timer`
   (the backup restarts the APIs when it ends, so it must not run during the restore). Wait until
   `systemctl --user is-active lab-autodeploy@production.service lab-autodeploy@staging.service lipidomic-admin-prod-backup.service`
   shows no `active`, `activating` or `deactivating` (`inactive` or `failed` are both fine), then open a shell that holds
   the deploy lock for the rest of the steps (a deploy that starts meanwhile waits, then gives up): `flock ~/lab-deploy/lock bash`.
4. **Stop what writes.** In that shell: `systemctl --user stop <ADMIN_UNIT>` (the Admin), then
   `dc stop rest storage auth gateway`. `dc ps` must show only `db` running.
5. **A new, empty data folder.** `dc stop db`, `sudo mv data/db data/db.replaced-<time>` (never delete it), then
   `dc up -d --wait db`: the database starts from scratch with the stack's own settings.
6. **Restore into it.** The script takes only an Admin database container whose database was just created (no admin
   schema, no user, no stored file, no table of its own):
   ```bash
   bash ~/lab-deploy/restore-db-dump.sh ~/lab-deploy/db-backups/<dump>.sql.gz --into lipidomic-admin-prod-db-1
   ```
   It must end with `RESTORE OK`.
7. **The migrations list: decide, do not leave it implicit.** The auto-deploy applies every migration that is not in
   `~/lab-deploy/production/migrations-applied`, and the restored database no longer has the migrations of the deploy
   that made the dump. Two honest choices, decided with whoever writes the fix:
   - **The list of the dump** (`cp ~/lab-deploy/db-backups/<env>-<time>-before-<sha>.migrations-applied
     ~/lab-deploy/production/migrations-applied`): the list matches the database again, and the next deploy applies
     those migrations again, one by one, each committed before the next. Only when running them again is harmless to
     the restored data. Never for a migration that destroys data (drops or rewrites a column or rows): it would destroy
     it again before any later migration could correct it.
   - **Keep the current list**: those migrations will not run again, so the database stays without them, and the fix
     migration must bring whatever of them is still wanted. Write down that the list now names migrations the
     database does not have.
8. **Start again.** `dc up -d --wait rest storage auth gateway`, `systemctl --user start <ADMIN_UNIT>`. Check
   `curl -s http://127.0.0.1:<ADMIN_PORT>/admin/api/health` says `"status":"ok"`, and sign in. Leave the lock shell
   (`exit`).
9. **Deploys and the nightly backup again** once the fix is merged: `systemctl --user start lab-autodeploy@production.timer
   lab-autodeploy@staging.timer lipidomic-admin-prod-backup.timer`.

## What was tested

08-12-2026, on the lab's server, `restore-db-dump.sh` (steps 1 and 6's restore, into throwaway databases of the same
image): a staging dump (54 tables; 197 clients, 484 users) and production's dump from before the 0065 deploy (54
tables; 49 patients, 63 visits, 6 users) gave `RESTORE OK`, gunzip and psql ending with 0, with 35 statements refused and none unexpected (all
collisions with what a new database already has: roles, schemas, functions, event triggers, a publication). `--into`
refused the live staging database and a container of another Supabase project on the same server. Steps 2 to 5, 7 to 9
are the stack's usual commands; they were not run on a live stack. What the test found, and the steps follow:

- A just-created database has older `auth` and `storage` tables than the live one had (GoTrue and Storage add columns
  as they upgrade); restored over them, the dump's users did not load (0 of 484). The script drops those two schemas
  first, so the dump creates them as they were.
- Restoring only the `admin` schema over a live database does not work: Storage's access rules use admin functions
  (`is_study_files_path`), so they cannot be dropped and created again alone. Hence the whole database, into a new
  data folder.
