#!/usr/bin/env python3
"""Daily health mail of the lab server: one email that says, for the Admin (with Nexo) and the Behaviour Atlas, when each
data source was last read well, when each backup was last made, what each environment runs, when the Atlas reader key
expires, and which of their units failed or were restarted. Each line is OK or CHECK; the subject counts the CHECKs.

Usage: health-mail.py [--print]     --print: write the mail to stdout and send nothing
Run daily by lab-health-mail.timer (through `sg docker`, for the Admin database). Mail settings: RESEND_API_KEY,
ALERT_FROM, ALERT_TO (../lab-alerts/env.example). It reads, never writes: the Admin production database in a READ ONLY
transaction (one count and two times), the Atlas database read-only, status files, backup folders and the journal.
The mail holds times, ages, counts, commit prefixes and unit names: no patient, sample, file or person name.
Exit 0 when the mail was sent (whatever it says), 1 when it could not be sent.
"""
import base64, datetime, json, os, re, subprocess, sys, tempfile
from pathlib import Path

HOME = Path.home()
NOW = datetime.datetime.now(datetime.timezone.utc)
ADMIN = HOME/'lipidomic-admin-prod'
ATLAS = HOME/'behaviour-atlas'   # the first instance; since 15-12-2026 the archive (atlas-archive.libreros-lab.com)
PROD_DB = 'lipidomic-admin-prod-db-1'
OURS = re.compile(r'^(lab-|admin-|lipidomic-|nexo-|atlas-|behaviour-atlas)')   # the units this mail is about
rows = []   # (section, item, value, ok)


def working_atlas():
    """The Atlas instance the registry sync runs for (its unit's WorkingDirectory is <instance>/app): since 15-12-2026
    the renamed instance, the lab's working atlas. Falls back to ATLAS if systemd does not say."""
    try:
        wd = subprocess.run(['systemctl', 'show', 'atlas-registry-sync.service', '-p', 'WorkingDirectory', '--value'],
                            capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        wd = ''
    root = Path(wd).parent if wd.endswith('/app') else ATLAS
    return root if (root/'data'/'atlas.sqlite').exists() else ATLAS

WORK = working_atlas()
WORK_NAME = 'Atlas' if WORK == ATLAS else f'Atlas, {WORK.name.removeprefix("behaviour-atlas-")}'

def add(section, item, value, ok=True): rows.append((section, item, value, ok))

def ago(t):
    if t is None: return 'never'
    s = (NOW - t).total_seconds()
    return f'{int(s // 60)} min ago' if s < 5400 else f'{s / 3600:.1f} h ago' if s < 172800 else f'{s / 86400:.1f} days ago'

def when(t):
    return 'never' if t is None else f'{t.astimezone().strftime("%Y-%m-%d %H:%M")} ({ago(t)})'

def fresh(t, hours): return t is not None and NOW - t <= datetime.timedelta(hours=hours)

def run(args, **kw):
    return subprocess.run(args, capture_output=True, text=True, timeout=120, **kw)

def env_file(path):
    """NAME=value lines of a systemd environment file (quotes removed), {} when it is missing."""
    out = {}
    if path.is_file():
        for line in path.read_text().splitlines():
            m = re.match(r'^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$', line)
            if m: out[m.group(1)] = m.group(2).strip().strip('"').strip("'")
    return out

def journal_last(unit, pattern, user=False, since='-40d'):
    """Time of the newest journal line of a unit that matches the pattern (a regular expression), or None."""
    r = run(['journalctl'] + (['--user'] if user else []) + ['-u', unit, '--since', since, '-g', pattern, '-n', '1', '-o', 'json', '--no-pager'])
    line = r.stdout.strip().splitlines()[-1:] if r.stdout.strip() else []
    return datetime.datetime.fromtimestamp(int(json.loads(line[0])['__REALTIME_TIMESTAMP']) / 1e6, datetime.timezone.utc) if line else None

def journal_count(unit, pattern, user=False, since='-24h'):
    r = run(['journalctl'] + (['--user'] if user else []) + ['-u', unit, '--since', since, '-g', pattern, '-o', 'cat', '--no-pager'])
    return len([l for l in r.stdout.splitlines() if l.strip()])

def mtime(p): return datetime.datetime.fromtimestamp(p.stat().st_mtime, datetime.timezone.utc)

def newest(folder, pattern):
    files = sorted(folder.glob(pattern), key=lambda p: p.stat().st_mtime) if folder.is_dir() else []
    return (mtime(files[-1]) if files else None), len(files)

def newest_backup(folder):
    """Time of the newest complete Admin backup folder (UTC name, COMPLETE marker) and how many there are."""
    names = sorted(p.name for p in folder.glob('20*Z') if (p/'COMPLETE').is_file()) if folder.is_dir() else []
    t = datetime.datetime.strptime(names[-1][:15], '%Y%m%dT%H%M%S').replace(tzinfo=datetime.timezone.utc) if names else None
    return t, len(names), (folder/names[-1] if names else None)

def check(section, item, fn):
    try:
        fn()
    except Exception as error:   # one unreadable source is a CHECK line, not a missing mail
        add(section, item, f'could not read ({type(error).__name__}: {str(error)[:120]})', False)

# ---- sources
def clinical():
    sql = ("BEGIN TRANSACTION READ ONLY;\n"
           "SELECT count(*), coalesce(to_char(min(s.checked_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS'), ''), "
           "coalesce(to_char(max(s.refused_since) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS'), '') "
           "FROM admin.client_clinical_source c LEFT JOIN admin.client_clinical_sync s USING (client_id) WHERE c.enabled;\nROLLBACK;\n")
    r = run(['docker', 'exec', '-i', PROD_DB, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-XAtq', '-F', '|', '-v', 'ON_ERROR_STOP=1'], input=sql)
    if r.returncode: raise RuntimeError(r.stderr.strip()[:120])
    count, checked, refused = r.stdout.strip().splitlines()[-1].split('|')
    t = datetime.datetime.fromisoformat(checked).replace(tzinfo=datetime.timezone.utc) if checked else None
    if int(count) == 0: return add('Sources', 'Clinical workbook (Admin)', 'no source is on')
    note = f'; session refused since {when(datetime.datetime.fromisoformat(refused).replace(tzinfo=datetime.timezone.utc))}' if refused else ''
    add('Sources', 'Clinical workbook (Admin)', f'last good read {when(t)}, {count} source(s) on{note}', fresh(t, 2) and not refused)

def patient_db():
    t = journal_last('behaviour-atlas-patient-db.service', 'patient database (imported|unchanged)')
    add('Sources', "Patient database (Atlas)", f'last good read {when(t)} (runs every 30 min, 07:00 to 23:30)', fresh(t, 2))

def registry():
    r = run(['sqlite3', '-readonly', str(WORK/'data'/'atlas.sqlite'), 'select read_at, coalesce(failure, "") from registry_meta;'])
    if r.returncode: raise RuntimeError(r.stderr.strip()[:120])
    read_at, failure = r.stdout.strip().split('|', 1)
    t = datetime.datetime.fromisoformat(read_at.replace('Z', '+00:00')) if read_at else None
    add('Sources', f'Sample registry from the Admin ({WORK_NAME})', f'last good read {when(t)}' + (f'; last failure: {failure[:80]}' if failure else ''), fresh(t, 1) and not failure)

def listing():
    t = journal_last('behaviour-atlas-movie-watcher.service', '"m":"listed"')
    add('Sources', 'OneDrive movie folder (Atlas watcher)', f'last good listing {when(t)} (runs every hour)', fresh(t, 80))

# ---- backups
def admin_backups():
    t, n, last = newest_backup(ADMIN/'backups')
    add('Backups', 'Admin production, on the server', f'newest {when(t)}, {n} complete', fresh(t, 26))
    settings = env_file(HOME/'.config'/'admin-backup'/'backup.env')
    targets = [Path(x) for x in settings.get('ADMIN_BACKUP_TARGETS', '').split(':') if x.strip()]
    if not targets: add('Backups', 'Admin production, other disks', 'no target set: copies exist only on the server disk', False)
    for target in targets:
        t, n, last = newest_backup(target/'nightly')
        wrapped = bool(last and (last/'admin-prod-backup.key.wrapped').is_file())
        add('Backups', f'Admin production, copy on {target}', f'newest {when(t)}, {n} complete' + ('' if wrapped else '; its key is not wrapped (no master key set)'), fresh(t, 26) and wrapped)
    t = journal_last('admin-backup-restore-test.service', 'RESTORE OK', user=True)
    add('Backups', 'Admin restore test (monthly)', f'last pass {when(t)}', fresh(t, 24 * 35))
    t, n = newest(HOME/'lab-deploy'/'db-backups', '*.sql.gz')
    add('Backups', 'Admin pre-deploy dumps', f'newest {when(t)}, {n} on the server')

def one_backup(item, folder, pattern):
    t, n = newest(folder, pattern)
    add('Backups', item, f'newest {when(t)}, {n} kept', fresh(t, 26))

def other_backups():
    for item, folder, pattern in (
        ('Nexo collaboration', HOME/'backups'/'nexo-collab-daily', '*'),
        ('Atlas archive (main), on the server', ATLAS/'data'/'backups'/'daily', 'atlas-*.sqlite'),
        ('Atlas archive (main), copy on disk D', Path('/mnt/d/behaviour-atlas-backups'), 'atlas-*.sqlite'),
        ('Atlas renamed instance, on the server', HOME/'behaviour-atlas-renamed'/'data'/'backups'/'daily', 'atlas-*.sqlite'),
        ('Atlas renamed instance, copy on disk D', Path('/mnt/d/behaviour-atlas-renamed-backups'), 'atlas-*.sqlite'),
        ('Mouse Atlas, copy on disk D', Path('/mnt/d/mouse-atlas-backups'), 'atlas-*.sqlite'),
    ):
        check('Backups', item, lambda: one_backup(item, folder, pattern))   # check() calls it at once

# ---- deploys
def admin_deploys():
    for env in ('staging', 'production'):
        s = json.loads((HOME/'lab-deploy'/env/'status.json').read_text())
        t = datetime.datetime.fromisoformat(s['time']) if s.get('time') else None
        add('Deploys', f'Admin and Nexo {env}', f"{s.get('state')}: {s.get('step', '')} ({str(s.get('commit', ''))[:8]}, {when(t)})",
            s.get('state') not in ('failed', 'broken', 'rolled-back'))

def one_atlas_deploy(item, root):
    d = env_file(root/'DEPLOYED.txt')
    # The newest deploy or rollback line (the log also holds restore test notes written by hand, RUNBOOK section 7).
    history = [l for l in (root/'deploy-history.log').read_text().splitlines() if re.search(r'\s(deploy|rollback)\s', l)]
    last = history[-1] if history else ''
    add('Deploys', item, f"{d.get('sha', '')[:8]} since {d.get('updated_at', '?')}; last deploy run: {' '.join(last.split()[:2])} {'OK' if ' OK' in last else last.split()[-1] if last else '?'}",
        ' OK' in last)

def atlas_deploy():
    instances = [(WORK_NAME, WORK)] + ([('Atlas archive (main)', ATLAS)] if WORK != ATLAS else [])
    for item, root in instances:
        check('Deploys', item, lambda: one_atlas_deploy(item, root))   # check() calls it at once

# ---- keys and units
def atlas_key():
    path = Path(env_file(WORK/'atlas.env').get('ATLAS_REGISTRY_JWT_FILE') or WORK/'registry-reader.jwt')
    payload = path.read_text().strip().split('.')[1]
    exp = datetime.datetime.fromtimestamp(json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))['exp'], datetime.timezone.utc)
    days = (exp - NOW).days
    add('Keys', f'Atlas reader key (atlas_reader, {WORK.name})', f'expires {exp.astimezone().strftime("%Y-%m-%d")}, in {days} days', days > 30)

def units():
    failed = []
    for scope in (['--user'], []):
        r = run(['systemctl'] + scope + ['list-units', '--failed', '--plain', '--no-legend'])
        failed += [line.split()[0] for line in r.stdout.splitlines() if line.strip() and OURS.match(line.split()[0])]
    add('Units', 'Failed now', ', '.join(failed) if failed else 'none', not failed)
    w = sum(journal_count(u, 'UNHEALTHY') for u in ('behaviour-atlas-watchdog.service', 'behaviour-atlas-renamed-watchdog.service',
                                                     'atlas-watchdog@mouse-atlas.service'))
    g = journal_count('admin-gateway-watch.service', 'reloading nginx', user=True)
    add('Units', 'Restarts in the last 24 h', f'Atlas watchdog {w}, Admin gateway reloads {g}', w == 0 and g == 0)

for section, item, fn in (('Sources', 'Clinical workbook (Admin)', clinical), ('Sources', 'Patient database (Atlas)', patient_db),
                          ('Sources', 'Sample registry (Atlas)', registry), ('Sources', 'OneDrive movie folder (Atlas)', listing),
                          ('Backups', 'Admin production', admin_backups), ('Backups', 'Other backups', other_backups),
                          ('Deploys', 'Admin and Nexo', admin_deploys), ('Deploys', 'Atlas', atlas_deploy),
                          ('Keys', 'Atlas reader key', atlas_key), ('Units', 'Units', units)):
    check(section, item, fn)

bad = sum(1 for r in rows if not r[3])
day = NOW.astimezone().strftime('%Y-%m-%d')
subject = f'Lab server health {day}: ' + ('all good' if not bad else f'{bad} to check')
lines = [subject, '']
for section in dict.fromkeys(r[0] for r in rows):
    lines.append(section.upper())
    lines += [f"  {'OK   ' if ok else 'CHECK'}  {item}: {value}" for s, item, value, ok in rows if s == section]
    lines.append('')
lines.append('Immediate alerts come from each unit\'s OnFailure=; this mail is the daily summary. Thresholds: sources 2 h '
             '(registry 1 h, watcher 80 h), backups 26 h, restore test 35 days, reader key 30 days.')
text = '\n'.join(lines) + '\n'

if '--print' in sys.argv[1:]:
    print(text); sys.exit(0)
e = os.environ
missing = [k for k in ('RESEND_API_KEY', 'ALERT_FROM', 'ALERT_TO') if not e.get(k)]
if missing: sys.exit(f'not set: {", ".join(missing)}')
with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as body:
    json.dump({'from': e['ALERT_FROM'], 'to': [a.strip() for a in e['ALERT_TO'].split(',') if a.strip()], 'subject': subject, 'text': text}, body)
try:
    # The key goes to curl on stdin (--config -), never on its command line.
    r = run(['curl', '--fail', '--silent', '--show-error', '--max-time', '30', '--config', '-', '--data-binary', f'@{body.name}', 'https://api.resend.com/emails'],
            input=f'header = "Authorization: Bearer {e["RESEND_API_KEY"]}"\nheader = "Content-Type: application/json"\n')
finally:
    os.unlink(body.name)
if r.returncode: sys.exit(f'ERROR the health mail could not be sent: {r.stderr.strip()[:200]}')
print(f'sent: {subject}')
