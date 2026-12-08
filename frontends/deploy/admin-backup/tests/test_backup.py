"""Tests of backup.py's rotation, copies on other disks and key wrapping, on temporary folders with synthetic archives.

Run from this folder's parent: python3 -m unittest discover -s tests -v   (needs the cryptography package)
No database, docker or network: the backup itself (pg_dump through docker compose) is not run here.
"""
import io, json, os, sys, tempfile, time, unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest import mock
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import backup  # noqa: E402

def names(*stamps):
    return [f'{s}.000000Z' for s in stamps]

def daily(start_day, count, hour='084500'):
    """Backup names for `count` consecutive days of December 2026 from start_day, at the nightly time (UTC)."""
    return names(*(f'202612{d:02d}T{hour}' for d in range(start_day, start_day + count)))

class Folders(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)/'stack'
        (self.root/'backups').mkdir(parents=True); (self.root/'backup-keys').mkdir()
        self.env = mock.patch.dict(os.environ, {k: '' for k in ('ADMIN_BACKUP_TARGETS', 'ADMIN_BACKUP_MASTER_PUBLIC_KEY', 'ADMIN_BACKUP_DUMP_DIRS', 'ADMIN_BACKUP_ROTATE_FROM')})
        self.env.start(); self.addCleanup(self.env.stop)
        private = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        self.private_pem = Path(self.tmp.name)/'master.pem'
        self.private_pem.write_bytes(private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        self.public_pem = Path(self.tmp.name)/'master.pub.pem'
        self.public_pem.write_bytes(private.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))

    def make_backup(self, name, payload=b'synthetic payload'):
        """A complete backup as backup() leaves it: archive, manifest, COMPLETE, and its key in backup-keys."""
        folder = self.root/'backups'/name; folder.mkdir()
        key = os.urandom(32); (self.root/'backup-keys'/(name+'.key')).write_bytes(key)
        plain = Path(self.tmp.name)/(name+'.tar'); plain.write_bytes(payload)
        backup.encrypt(plain, folder/'admin-prod-backup.enc', key)
        (folder/'manifest.json').write_text(json.dumps({'encrypted_sha256': backup.sha(folder/'admin-prod-backup.enc')}))
        (folder/'COMPLETE').write_text('verified\n')
        return key

    def quiet(self, fn, *args):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()): return fn(*args)

class Rotation(Folders):
    def test_keeps_the_last_14_days_and_8_weeks(self):
        all_names = daily(1, 31) + names('20261231T200000')   # two backups on the 31st: the newer one is kept
        keep = backup.keep_set(all_names, 14, 8)
        self.assertIn('20261231T200000.000000Z', keep)
        self.assertNotIn('20261231T084500.000000Z', keep)
        self.assertTrue(set(daily(18, 13)) <= keep)      # the 18th to the 30th, with the 31st: 14 days
        self.assertNotIn(daily(17, 1)[0], keep)          # the 17th (a Thursday) is not the newest of its week
        self.assertIn(daily(13, 1)[0], keep)             # the 13th, a Sunday, is the newest of its ISO week
        self.assertIn(daily(6, 1)[0], keep)              # the 6th, a Sunday: the newest of the 1st's week, within 8 weeks
        self.assertNotIn(daily(1, 1)[0], keep)           # the 1st (a Tuesday) is not
        self.assertEqual(len(keep), 16)                  # 14 days, plus the 13th and the 6th

    def test_never_deletes_backups_older_than_rotate_from(self):
        all_names = daily(1, 31)
        self.assertEqual(backup.rotation_victims(all_names, '', 14, 8), [])          # unset: no rotation at all
        victims = backup.rotation_victims(all_names, '20261210T000000', 14, 8)
        self.assertTrue(victims)
        self.assertTrue(all(v >= '20261210' for v in victims))
        self.assertNotIn(daily(2, 1)[0], victims)       # the 2nd would be rotated out, but it is older than the cutover

    def test_rotate_deletes_the_backup_and_its_key_only(self):
        for name in daily(1, 20): self.make_backup(name)
        incomplete = self.root/'backups'/daily(25, 1)[0]; incomplete.mkdir()          # no COMPLETE: never touched
        (self.root/'backups'/'manual-before-migration.dump').write_bytes(b'x')         # not a backup folder
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_ROTATE_FROM': '20261201T000000'}):
            dry = self.quiet(backup.rotate, self.root/'backups', None, True)
            self.assertTrue(all((self.root/'backups'/v).is_dir() for v in dry))
            victims = self.quiet(backup.rotate, self.root/'backups', self.root/'backup-keys')
        self.assertEqual(victims, dry)
        self.assertTrue(victims)
        for v in victims:
            self.assertFalse((self.root/'backups'/v).exists())
            self.assertFalse((self.root/'backup-keys'/(v+'.key')).exists())
        self.assertEqual(len(backup.complete(self.root/'backups')), 20 - len(victims))
        self.assertTrue(incomplete.is_dir())
        self.assertTrue((self.root/'backups'/'manual-before-migration.dump').is_file())

class Offsite(Folders):
    def test_copies_are_checked_and_carry_only_the_wrapped_key(self):
        name = daily(7, 1)[0]
        key = self.make_backup(name)
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_MASTER_PUBLIC_KEY': str(self.public_pem)}):
            self.quiet(backup.offsite, self.root)
            self.quiet(backup.offsite, self.root)   # a second run copies nothing again
        copy = target/'nightly'/name
        self.assertEqual(sorted(p.name for p in copy.iterdir()), ['COMPLETE', 'admin-prod-backup.enc', 'admin-prod-backup.key.wrapped', 'manifest.json'])
        self.assertEqual(backup.unwrap((copy/'admin-prod-backup.key.wrapped').read_bytes(), self.private_pem), key)
        self.assertNotIn(key, (copy/'admin-prod-backup.key.wrapped').read_bytes())
        restored = Path(self.tmp.name)/'restored.tar'
        backup.decrypt(copy/'admin-prod-backup.enc', restored, key)
        self.assertEqual(restored.read_bytes(), b'synthetic payload')
        self.assertEqual((target/'master-public-key.pem').read_bytes(), self.public_pem.read_bytes())
        self.assertFalse(any(p.suffix == '.key' for p in target.rglob('*')))

    def test_without_the_master_key_copies_travel_without_any_key(self):
        name = daily(7, 1)[0]; self.make_backup(name)
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target)}):
            self.quiet(backup.offsite, self.root)
        self.assertEqual(sorted(p.name for p in (target/'nightly'/name).iterdir()), ['COMPLETE', 'admin-prod-backup.enc', 'manifest.json'])

    def test_copies_made_before_the_master_key_get_their_wrapped_key_later(self):
        name = daily(7, 1)[0]; key = self.make_backup(name)
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target)}):
            self.quiet(backup.offsite, self.root)
        wrapped = target/'nightly'/name/'admin-prod-backup.key.wrapped'
        self.assertFalse(wrapped.exists())
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_MASTER_PUBLIC_KEY': str(self.public_pem)}):
            self.quiet(backup.offsite, self.root)
        self.assertEqual(backup.unwrap(wrapped.read_bytes(), self.private_pem), key)
        self.assertFalse(any(p.name.endswith('.partial') for p in target.rglob('*')))

    def test_a_rename_refused_for_a_moment_by_a_network_share_is_retried(self):
        # The lab's NAS refused some folder renames right after the files were written (Permission denied), then took them.
        name = daily(7, 1)[0]; self.make_backup(name)
        target = Path(self.tmp.name)/'share'/'admin-backups'; target.parent.mkdir()
        real, refused = Path.rename, []
        def flaky(src, dst):
            if src.name.endswith('.partial') and len(refused) < 2:
                refused.append(src.name); raise PermissionError(13, 'Permission denied')
            return real(src, dst)
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target)}), mock.patch.object(Path, 'rename', flaky), \
             mock.patch.object(backup.time, 'sleep') as slept:
            self.quiet(backup.offsite, self.root)
        self.assertEqual(len(refused), 2)
        self.assertEqual(slept.call_count, 2)
        self.assertEqual(backup.complete(target/'nightly'), [name])

    def test_a_rename_that_stays_refused_fails_the_target(self):
        name = daily(7, 1)[0]; self.make_backup(name)
        target = Path(self.tmp.name)/'share'/'admin-backups'; target.parent.mkdir()
        def refuse(src, dst): raise PermissionError(13, 'Permission denied')
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target)}), mock.patch.object(Path, 'rename', refuse), \
             mock.patch.object(backup.time, 'sleep'), self.assertRaises(SystemExit):
            self.quiet(backup.offsite, self.root)
        self.assertEqual(backup.complete(target/'nightly'), [])

    def test_a_copy_that_does_not_match_its_sha256_is_never_marked_complete(self):
        name = daily(7, 1)[0]; self.make_backup(name)
        (self.root/'backups'/name/'manifest.json').write_text(json.dumps({'encrypted_sha256': '0' * 64}))
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target)}), self.assertRaises(SystemExit):
            self.quiet(backup.offsite, self.root)
        self.assertEqual(backup.complete(target/'nightly'), [])

    def test_an_unmounted_target_fails_the_run_but_not_the_other_targets(self):
        name = daily(7, 1)[0]; self.make_backup(name)
        good = Path(self.tmp.name)/'disk-d'/'admin-backups'; good.parent.mkdir()
        missing = Path(self.tmp.name)/'not-mounted'/'admin-backups'
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': f'{missing}:{good}'}), self.assertRaises(SystemExit):
            self.quiet(backup.offsite, self.root)
        self.assertEqual(backup.complete(good/'nightly'), [name])
        self.assertFalse(missing.exists())

    def test_targets_rotate_on_their_own_after_the_cutover(self):
        for name in daily(1, 20): self.make_backup(name)
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_ROTATE_FROM': '20261201T000000'}):
            self.quiet(backup.offsite, self.root)
        there = backup.complete(target/'nightly')
        self.assertEqual(set(there), backup.keep_set(daily(1, 20), 14, 8))

    def test_a_dump_written_in_the_last_minutes_waits_for_the_next_run(self):
        # The deploy writes its pre-migration dump in place (pg_dumpall | gzip > name): a copy made meanwhile would be cut.
        dumps = Path(self.tmp.name)/'db-backups'; dumps.mkdir()
        (dumps/'production-20261208-before-0000000.sql.gz').write_bytes(b'still being written')
        (dumps/'staging-20261207-before-1111111.sql.gz').write_bytes(b'settled dump')
        settled = time.time() - 3600; os.utime(dumps/'staging-20261207-before-1111111.sql.gz', (settled, settled))
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        env = {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_DUMP_DIRS': str(dumps), 'ADMIN_BACKUP_MASTER_PUBLIC_KEY': str(self.public_pem)}
        with mock.patch.dict(os.environ, env):
            self.quiet(backup.offsite, self.root)
        copied = sorted(p.name for p in (target/'dumps'/'db-backups').iterdir())
        self.assertEqual(copied, ['staging-20261207-before-1111111.sql.gz.enc', 'staging-20261207-before-1111111.sql.gz.enc.sha256', 'staging-20261207-before-1111111.sql.gz.key.wrapped'])
        recent = time.time() - 3600; os.utime(dumps/'production-20261208-before-0000000.sql.gz', (recent, recent))
        with mock.patch.dict(os.environ, env):
            self.quiet(backup.offsite, self.root)   # the next run, once it has settled
        self.assertTrue((target/'dumps'/'db-backups'/'production-20261208-before-0000000.sql.gz.enc.sha256').is_file())

    def test_plain_dumps_are_encrypted_with_a_wrapped_key_and_only_with_the_master_key(self):
        dumps = Path(self.tmp.name)/'db-backups'; dumps.mkdir()
        (dumps/'staging-20261207-before-0000000.sql.gz').write_bytes(b'synthetic dump')
        settled = time.time() - 3600; os.utime(dumps/'staging-20261207-before-0000000.sql.gz', (settled, settled))
        (dumps/'notes.txt').write_text('not a dump')
        target = Path(self.tmp.name)/'disk-d'/'admin-backups'; target.parent.mkdir()
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_DUMP_DIRS': str(dumps)}):
            self.quiet(backup.offsite, self.root)
        self.assertFalse((target/'dumps').exists())
        with mock.patch.dict(os.environ, {'ADMIN_BACKUP_TARGETS': str(target), 'ADMIN_BACKUP_DUMP_DIRS': str(dumps), 'ADMIN_BACKUP_MASTER_PUBLIC_KEY': str(self.public_pem)}):
            self.quiet(backup.offsite, self.root)
        folder = target/'dumps'/'db-backups'
        self.assertEqual(sorted(p.name for p in folder.iterdir()), ['staging-20261207-before-0000000.sql.gz.enc', 'staging-20261207-before-0000000.sql.gz.enc.sha256', 'staging-20261207-before-0000000.sql.gz.key.wrapped'])
        key = backup.unwrap((folder/'staging-20261207-before-0000000.sql.gz.key.wrapped').read_bytes(), self.private_pem)
        out = Path(self.tmp.name)/'dump.out'
        backup.decrypt(folder/'staging-20261207-before-0000000.sql.gz.enc', out, key)
        self.assertEqual(out.read_bytes(), b'synthetic dump')
        self.assertEqual((dumps/'staging-20261207-before-0000000.sql.gz').read_bytes(), b'synthetic dump')   # the source stays

if __name__ == '__main__':
    unittest.main()
