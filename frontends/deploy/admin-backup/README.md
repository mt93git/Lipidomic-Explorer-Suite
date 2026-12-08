# Admin production backup (nightly, copied to other disks, restore-tested monthly)

What runs on the lab's server, as the user that runs the Admin, from `~/lipidomic-admin-prod/` (the production stack's
folder, next to its compose files):

| Unit | When | What |
| --- | --- | --- |
| `lipidomic-admin-prod-backup` | 03:45 daily | `backup.py`: stops the REST, storage and auth containers for a few seconds, dumps the database, its roles (no passwords) and the row count of every table, packs them with the storage objects and the recovery environment, encrypts the pack under a new random key (AES-256-GCM), decrypts it again to check it, then rotates. |
| `admin-backup-offsite` | 04:30 daily | `backup.py --offsite`: copies every complete backup that a target does not have yet to each folder of `ADMIN_BACKUP_TARGETS`, checks the copy's sha256, adds the backup's key **wrapped** with the master public key, and rotates there. With the master key it also copies the deploy's pre-migration dumps, encrypted. |
| `admin-backup-restore-test` | the 1st, 05:15 | `restore-test.sh`: the newest copy in `ADMIN_RESTORE_FROM`, restored into a throwaway database container with no network, every table's row count compared with the backup's. |

Every unit fails (exit code not 0) when its job fails, so the server's failure alerts (`../lab-alerts`) email it.

## Where things are

- `~/lipidomic-admin-prod/backups/<UTC time>/`: `admin-prod-backup.enc`, `manifest.json` (sha256, size, row counts),
  `COMPLETE` (written last).
- `~/lipidomic-admin-prod/backup-keys/<UTC time>.key`: each backup's key, in its own folder, never copied anywhere.
- Each target: `nightly/<UTC time>/` (the same files, plus `admin-prod-backup.key.wrapped` when the master key is set),
  `dumps/<folder>/<dump>.enc` with its `.key.wrapped` and `.enc.sha256`, and `master-public-key.pem` (public: it says
  which private key opens the copies).
- The **master private key** is not on the server. Whoever keeps it can open every copy; without it, a copy on another
  disk cannot be opened once this server's `backup-keys` is gone.

## Rotation

Each folder (local and each target) keeps the newest backup of each of the last 14 days and of each of the last 8 ISO
weeks (each rule on its own, as restic's `--keep-daily 14 --keep-weekly 8`): about 16 backups covering 8 weeks.
Rotation deletes only complete backups made at or after `ADMIN_BACKUP_ROTATE_FROM`: backups made before that moment are
never deleted by the script. With it empty, nothing is ever deleted. The pre-migration dumps are never deleted either.
`python3 backup.py --rotate --dry-run` lists what the next run would delete.

## Install or update (from a merged commit of `lab/main`)

```bash
cp backup.py restore-test.sh ~/lipidomic-admin-prod/
mkdir -p ~/.config/admin-backup && cp -n backup.env.example ~/.config/admin-backup/backup.env && chmod 600 ~/.config/admin-backup/backup.env   # fill in
cp lipidomic-admin-prod-backup.service lipidomic-admin-prod-backup.timer admin-backup-offsite.* admin-backup-restore-test.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now admin-backup-offsite.timer admin-backup-restore-test.timer
systemctl --user start admin-backup-offsite.service && journalctl --user -u admin-backup-offsite -n 20
```

A network share as a target: a `noauto` line in `/etc/fstab` (on the lab's server, a Windows share mounted with
`drvfs` and the Windows session's saved credential), its mount point in `ADMIN_BACKUP_MOUNTS`, and a target one folder
inside the share (`<mount point>/<folder>/lipidomic-admin`), so that an unmounted share fails the copy instead of
filling the empty mount point:

```
\\<nas>\<share> /mnt/<name> drvfs rw,noauto,uid=<uid>,gid=<gid> 0 0
```

The master key pair is made once, on the computer of the person who keeps the private half, never on the server:

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out admin-backup-master.pem   # private: keep it safe
openssl pkey -in admin-backup-master.pem -pubout -out admin-backup-master.pub.pem           # public: to the server
```

## Restore

From a local backup: `restore-test.sh <backup folder>` shows that it opens and what it holds. A real restore uses the
same steps against a new stack: decrypt (`backup.py --decrypt`), unpack, apply `roles.sql`, `pg_restore --clean
--if-exists` into the new database, unpack `objects.tar.gz` into its storage folder, and take the settings from
`recovery.env`.

From a copy on another disk, when this server's keys are gone: recover the key with the master private key, then
the same steps.

```bash
python3 backup.py --unwrap <copy>/admin-prod-backup.key.wrapped --master admin-backup-master.pem --output backup.key
restore-test.sh <copy> backup.key
```

## Tests

```bash
cd frontends/deploy/admin-backup && python3 -m unittest discover -s tests -v
```
