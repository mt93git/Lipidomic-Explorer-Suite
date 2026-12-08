#!/usr/bin/env python3
"""Consistent encrypted backup of the Admin production stack, its copies on other disks, rotation and key wrapping.

Modes (installed next to the stack's compose files, run by the units in this folder):
  backup.py                                   back up into <root>/backups/<UTC time>/, then rotate (see rotate())
  backup.py --offsite                         copy the complete backups to every target, verify them, rotate there
  backup.py --rotate --dry-run                print what rotation would delete in <root>/backups, delete nothing
  backup.py --decrypt FILE --key KEY --output OUT     decrypt one archive (authenticated before it is published)
  backup.py --unwrap FILE --master PEM --output KEY   recover a key from its .key.wrapped with the master private key

A backup is one AES-256-GCM archive (database dump, the database roles without passwords, storage objects, recovery
environment) under a random key of its own, kept in <root>/backup-keys/, never inside the backups folder. The
configuration comes from the environment (the units' EnvironmentFile, see backup.env.example):
  ADMIN_BACKUP_TARGETS            folders on other disks, separated by ":". --offsite copies there every complete backup
                                  it does not have, with its sha256 checked, and, when the master key is set, its key
                                  wrapped (never the plain key).
  ADMIN_BACKUP_MASTER_PUBLIC_KEY  PEM of the master RSA public key. Its private half is kept off this server; it alone
                                  opens the wrapped keys. Unset: the copies travel without any key.
  ADMIN_BACKUP_DUMP_DIRS          folders of plain database dumps (the pre-deploy dumps), separated by ":". With the
                                  master key, --offsite encrypts each dump under a new key, wraps that key and copies
                                  both to <target>/dumps/<folder name>/. Dumps are never deleted by this script.
  ADMIN_BACKUP_ROTATE_FROM        UTC backup name (YYYYmmddTHHMMSS). Rotation deletes only backups made from then on;
                                  older ones stay until someone deletes them. Unset: no rotation at all.
  ADMIN_BACKUP_KEEP_DAILY, ADMIN_BACKUP_KEEP_WEEKLY   keep the newest backup of each of the last 14 days and of each
                                  of the last 8 ISO weeks (each rule on its own, as restic does); 14 and 8 by default.
"""
import argparse, datetime, fcntl, getpass, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time
from pathlib import Path
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

MAGIC = b'LIPIDBK1'
NAME = re.compile(r'^(\d{8}T\d{6})\.\d{6}Z$')   # a backup folder: its UTC creation time
OAEP = padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
DUMP_SUFFIXES = ('.dump', '.sql', '.sql.gz')
DUMP_SETTLED = 600   # seconds: the deploy writes its dump in place (pg_dumpall | gzip > name), so a newer one may still grow
# Exact row counts of every table of the admin, auth and storage schemas, as "schema.table count" lines (psql \gexec).
COUNTS_SQL = r"""SELECT format('SELECT %L || '' '' || count(*) FROM %I.%I;', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('admin', 'auth', 'storage') ORDER BY 1 \gexec
"""

def encrypt(source, destination, key):
    nonce = os.urandom(12)
    enc = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    enc.authenticate_additional_data(MAGIC)
    with open(source, 'rb') as src, open(destination, 'xb') as out:
        out.write(MAGIC + nonce)
        for block in iter(lambda: src.read(1024*1024), b''):
            out.write(enc.update(block))
        out.write(enc.finalize()); out.write(enc.tag)

def decrypt(source, destination, key):
    # Publish plaintext only after authentication; never extract an unverified archive.
    tmp = Path(str(destination) + '.partial')
    try:
        with open(source, 'rb') as src, open(tmp, 'xb') as out:
            if src.read(8) != MAGIC: raise ValueError('Invalid backup format')
            nonce = src.read(12); src.seek(-16, 2); tag = src.read(16)
            remaining = src.tell()-36; src.seek(20)
            dec = Cipher(algorithms.AES(key), modes.GCM(nonce, tag)).decryptor()
            dec.authenticate_additional_data(MAGIC)
            while remaining:
                chunk = src.read(min(1024*1024, remaining))
                if not chunk: raise ValueError('Truncated backup')
                remaining -= len(chunk); out.write(dec.update(chunk))
            out.write(dec.finalize())
        if Path(destination).exists(): raise ValueError('Refusing to overwrite restored archive')
        tmp.rename(destination)
    finally:
        tmp.unlink(missing_ok=True)

def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for block in iter(lambda: f.read(1024*1024), b''): h.update(block)
    return h.hexdigest()

def wrap(key, public_pem):
    return serialization.load_pem_public_key(Path(public_pem).read_bytes()).encrypt(key, OAEP)

def unwrap(blob, private_pem):
    data = Path(private_pem).read_bytes()
    try:
        private = serialization.load_pem_private_key(data, password=None)
    except TypeError:   # a passphrase-protected key: asked on the terminal, never taken from a file or the environment
        private = serialization.load_pem_private_key(data, password=getpass.getpass('Master key passphrase: ').encode())
    return private.decrypt(blob, OAEP)

def rename(src, dst, attempts=8):
    """Rename, retried for a while: a network share can refuse to rename a folder for a moment after files were
    written in it (the lab's NAS answered Permission denied, then took the same rename)."""
    for attempt in range(attempts):
        try:
            return src.rename(dst)
        except PermissionError:
            if attempt == attempts - 1: raise
            time.sleep(1 + attempt)

def env_list(name):
    return [Path(item) for item in os.environ.get(name, '').split(':') if item.strip()]

def stamp(name):
    return datetime.datetime.strptime(NAME.match(name).group(1), '%Y%m%dT%H%M%S')

def complete(folder):
    """Names of the complete backups in a folder (with their COMPLETE marker), oldest first."""
    if not folder.is_dir(): return []
    return sorted(p.name for p in folder.iterdir() if p.is_dir() and NAME.match(p.name) and (p/'COMPLETE').is_file())

def keep_set(names, daily, weekly):
    """The newest backup of each of the last `daily` days and of each of the last `weekly` ISO weeks (UTC)."""
    keep = set()
    for count, bucket in ((daily, lambda t: t.date()), (weekly, lambda t: t.isocalendar()[:2])):
        seen = []
        for name in sorted(names, reverse=True):
            b = bucket(stamp(name))
            if b in seen: continue
            if len(seen) == count: break
            seen.append(b); keep.add(name)
    return keep

def rotation_victims(names, rotate_from, daily, weekly):
    """Backups rotation deletes: not kept, and made at or after rotate_from (older ones are never touched)."""
    if not rotate_from: return []
    keep = keep_set(names, daily, weekly)
    return [n for n in names if n not in keep and NAME.match(n).group(1) >= rotate_from]

def rotation_settings():
    rotate_from = os.environ.get('ADMIN_BACKUP_ROTATE_FROM', '').strip()
    if rotate_from and not re.fullmatch(r'\d{8}T\d{6}', rotate_from): raise ValueError('ADMIN_BACKUP_ROTATE_FROM must be YYYYmmddTHHMMSS (UTC)')
    return rotate_from, int(os.environ.get('ADMIN_BACKUP_KEEP_DAILY', '14')), int(os.environ.get('ADMIN_BACKUP_KEEP_WEEKLY', '8'))

def rotate(folder, keydir=None, dry_run=False):
    victims = rotation_victims(complete(folder), *rotation_settings())
    for name in victims:
        print(('would delete ' if dry_run else 'rotated out ') + str(folder/name))
        if dry_run: continue
        shutil.rmtree(folder/name)
        if keydir: (keydir/(name+'.key')).unlink(missing_ok=True)
    return victims

def backup(root):
    os.umask(0o077)
    root = root.resolve(); os.chdir(root)
    lock = open('.backup.lock', 'a'); fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    dest = root/'backups'/datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
    dest.mkdir(parents=True)
    # Temporary dump + tar + encrypted payload require spare capacity. Fail before pausing APIs.
    used = sum(p.stat().st_size for p in (root/'data/objects').rglob('*') if p.is_file())
    if shutil.disk_usage(root).free < max(1024**3, 4*used): raise RuntimeError('Insufficient backup disk headroom')
    keydir = root/'backup-keys'; keydir.mkdir(mode=0o700, exist_ok=True)
    keypath = keydir/(dest.name+'.key'); key = os.urandom(32); keypath.write_bytes(key)
    # The compose project is the stack's folder name (lipidomic-admin-prod), as docker compose names it by default.
    project = os.environ.get('ADMIN_BACKUP_COMPOSE_PROJECT', '').strip() or root.name
    compose = ['docker','compose','-p',project,'-f','compose.yml','-f','compose.admin.yml','-f','compose.mail.yml']
    def run(args, **kw): subprocess.run(args, check=True, **kw)
    with tempfile.TemporaryDirectory(prefix='.backup-', dir=root) as tmp:
        work = Path(tmp)
        try:
            run(compose+['stop','rest','storage','auth'])
            with open(work/'database.dump','wb') as out:
                run(compose+['exec','-T','db','pg_dump','-U','supabase_admin','-d','postgres','-Fc'],stdout=out)
            # Roles live outside the database dump; the dump's grants need them (nexo_reader, atlas_reader). No passwords.
            with open(work/'roles.sql','wb') as out:
                run(compose+['exec','-T','db','pg_dumpall','-U','supabase_admin','--roles-only','--no-role-passwords'],stdout=out)
            # Counted while the APIs are still stopped, so they describe the dump; restore-test.sh compares with them.
            counted = subprocess.run(compose+['exec','-T','db','psql','-U','supabase_admin','-d','postgres','-XAtq','-v','ON_ERROR_STOP=1'],
                                     input=COUNTS_SQL, capture_output=True, text=True, check=True).stdout
            row_counts = {k: int(v) for k, v in (line.rsplit(' ', 1) for line in counted.splitlines() if line.strip())}
            run(['tar','-C','data','-czf',str(work/'objects.tar.gz'),'objects'])
            shutil.copyfile('.env',work/'recovery.env')
        finally:
            run(compose+['up','-d','--wait','rest','storage','auth'])
        run(['tar','-C',str(work),'-cf',str(work/'payload.tar'),'database.dump','roles.sql','objects.tar.gz','recovery.env'])
        encrypt(work/'payload.tar',dest/'admin-prod-backup.enc',key)
        decrypt(dest/'admin-prod-backup.enc',work/'verified.tar',key)
        if sha(work/'payload.tar') != sha(work/'verified.tar'): raise RuntimeError('Backup verification failed')
        report={'status':'complete','format':'AES-256-GCM','created_utc':dest.name,'encrypted_sha256':sha(dest/'admin-prod-backup.enc'),'encrypted_bytes':(dest/'admin-prod-backup.enc').stat().st_size,'authenticated_roundtrip':True,'scope':'Admin production database, database roles (no passwords), auth, memberships, storage objects and recovery environment','key_location':'separate backup-keys directory on this server; copies on other disks carry it only wrapped with the master public key','row_counts':row_counts}
        (dest/'manifest.json').write_text(json.dumps(report,indent=2)+'\n')
        # Completeness marker is written last, and only after APIs are healthy again.
        (dest/'COMPLETE').write_text('verified\n')
    print(dest)
    rotate(root/'backups', keydir)
    return dest

def copy_backup(src, keydir, target, public_pem):
    """Copy one complete backup to <target>/nightly/<name>/, checked against its manifest, COMPLETE last. A copy made
    before the master key was set gets its wrapped key on the first run that has the key."""
    final = target/'nightly'/src.name
    keypath = keydir/(src.name+'.key')
    if (final/'COMPLETE').is_file():
        wrapped = final/'admin-prod-backup.key.wrapped'
        if public_pem and keypath.is_file() and not wrapped.is_file():
            tmp = final/'.key.wrapped.partial'; tmp.write_bytes(wrap(keypath.read_bytes(), public_pem)); rename(tmp, wrapped)
        return False
    part = target/'nightly'/('.'+src.name+'.partial')
    if part.exists(): shutil.rmtree(part)
    part.mkdir(parents=True)
    for name in ('admin-prod-backup.enc', 'manifest.json'): shutil.copyfile(src/name, part/name)
    want = json.loads((src/'manifest.json').read_text())['encrypted_sha256']
    if sha(part/'admin-prod-backup.enc') != want: raise RuntimeError(f'copy of {src.name} does not match its sha256')
    if public_pem and keypath.is_file(): (part/'admin-prod-backup.key.wrapped').write_bytes(wrap(keypath.read_bytes(), public_pem))
    (part/'COMPLETE').write_text('verified\n')
    if final.exists(): shutil.rmtree(final)   # an incomplete copy from an earlier run
    rename(part, final)
    return True

def copy_dump(dump, target, public_pem, work):
    """Encrypt one plain dump under a new key, check the round trip, and copy it with its wrapped key."""
    folder = target/'dumps'/dump.parent.name
    enc = folder/(dump.name+'.enc')
    if (folder/(dump.name+'.enc.sha256')).is_file(): return False
    folder.mkdir(parents=True, exist_ok=True)
    key = os.urandom(32)
    local = work/(dump.name+'.enc'); encrypt(dump, local, key)
    check = work/(dump.name+'.check'); decrypt(local, check, key)
    if sha(check) != sha(dump): raise RuntimeError(f'encryption of {dump.name} did not round-trip')
    digest = sha(local)
    shutil.copyfile(local, enc)
    if sha(enc) != digest: raise RuntimeError(f'copy of {dump.name} does not match its sha256')
    (folder/(dump.name+'.key.wrapped')).write_bytes(wrap(key, public_pem))
    (folder/(dump.name+'.enc.sha256')).write_text(f'{digest}  {enc.name}\n')   # written last: the copy is complete
    local.unlink(); check.unlink()
    return True

def offsite(root):
    os.umask(0o077)
    root = root.resolve()
    lock = open(root/'.backup.lock', 'a'); fcntl.flock(lock, fcntl.LOCK_EX)   # waits for a running backup
    targets = env_list('ADMIN_BACKUP_TARGETS')
    if not targets: raise RuntimeError('ADMIN_BACKUP_TARGETS is not set')
    public_pem = os.environ.get('ADMIN_BACKUP_MASTER_PUBLIC_KEY', '').strip() or None
    if public_pem and not Path(public_pem).is_file(): raise RuntimeError('ADMIN_BACKUP_MASTER_PUBLIC_KEY does not name a file')
    names = complete(root/'backups'); failures = []
    for target in targets:
        try:
            if not target.parent.is_dir(): raise RuntimeError(f'{target.parent} is not mounted')
            (target/'nightly').mkdir(parents=True, exist_ok=True)
            copied = [n for n in names if copy_backup(root/'backups'/n, root/'backup-keys', target, public_pem)]
            if public_pem: shutil.copyfile(public_pem, target/'master-public-key.pem')
            print(f'{target}: {len(copied)} backups copied, {len(complete(target/"nightly"))} there' + ('' if public_pem else ' (no master key set: copies carry no key)'))
            rotate(target/'nightly')
            if public_pem:
                with tempfile.TemporaryDirectory(prefix='.offsite-', dir=root) as tmp:
                    dumps = [d for folder in env_list('ADMIN_BACKUP_DUMP_DIRS') if folder.is_dir()
                             for d in sorted(folder.iterdir()) if d.is_file() and d.name.endswith(DUMP_SUFFIXES)
                             and time.time() - d.stat().st_mtime > DUMP_SETTLED]   # a newer one waits for the next run
                    print(f'{target}: {sum(copy_dump(d, target, public_pem, Path(tmp)) for d in dumps)} dumps copied')
            elif env_list('ADMIN_BACKUP_DUMP_DIRS'):
                print(f'{target}: plain dumps not copied (they need the master key)')
        except Exception as error:   # one target's failure does not stop the others; the run still fails
            failures.append(target); print(f'ERROR {target}: {error}', file=sys.stderr)
    if failures: raise SystemExit(1)

if __name__ == '__main__':
    p=argparse.ArgumentParser();p.add_argument('--root',type=Path,default=Path(__file__).parent)
    p.add_argument('--decrypt',type=Path);p.add_argument('--key',type=Path);p.add_argument('--output',type=Path)
    p.add_argument('--unwrap',type=Path);p.add_argument('--master',type=Path)
    p.add_argument('--offsite',action='store_true');p.add_argument('--rotate',action='store_true');p.add_argument('--dry-run',action='store_true')
    a=p.parse_args()
    os.umask(0o077)
    if a.decrypt:
        if not a.key or not a.output:p.error('--key and --output required')
        decrypt(a.decrypt,a.output,a.key.read_bytes())
    elif a.unwrap:
        if not a.master or not a.output:p.error('--master and --output required')
        with open(a.output,'xb') as out: out.write(unwrap(a.unwrap.read_bytes(),a.master))
    elif a.offsite: offsite(a.root)
    elif a.rotate:
        if not a.dry_run:p.error('--rotate is only a --dry-run; rotation runs after each backup')
        rotate(a.root.resolve()/'backups',dry_run=True)
    else:backup(a.root)
