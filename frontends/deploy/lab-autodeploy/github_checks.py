#!/usr/bin/env python3
"""GitHub's checks of one commit, for autodeploy.sh, which deploys a commit only after they passed.

Usage: github_checks.py <repository URL> <sha> [--workflow FILE] [--state FILE] [--json FILE]
  --workflow  the commit's .github/workflows/lab-checks.yml: its jobs must all have a check run (a check from another
              app that finishes first does not count as the lab's checks). If the file is missing or names no job, it
              waits (and, past CHECKS_WAIT_ALERT_S, alerts) rather than deploy. Without --workflow: every check run of
              the commit, and at least one.
  --state     a small JSON file in the environment's state folder, so that a failure or a long wait is reported once
              (the run exits 1 and the failure alert emails it) and then waited on quietly; a later success clears it.
  --json      read the API answer from a file (tests).
Prints one line and exits with:
  0  "ok: …"     every required check passed (success, neutral or skipped): deploy
  3  "wait: …"   a required check has not started, is running or was cancelled, or GitHub could not be read: try again
  4  "wait: …"   the same, for longer than CHECKS_WAIT_ALERT_S (7200 s) for this commit, said once: alert, then 3
  1  "fail: …"   a required check failed, first time for this commit: alert
  5  "fail: …"   the same failure, already reported: wait quietly (a re-run that passes clears it)
Only the latest run of each check counts (GitHub's filter=latest, and the newest id per name). Public API, no token.
"""
import json, os, re, sys, time, urllib.error, urllib.request

PASS = {'success', 'neutral', 'skipped'}
WAIT = {'cancelled'}

def required_jobs(workflow_text):
    """Check names of a workflow's jobs: each job's `name:`, or its id when it has none (no matrix in lab-checks)."""
    names, in_jobs, job, job_name = [], False, None, None
    for line in workflow_text.splitlines():
        if re.match(r'^jobs:\s*(#.*)?$', line): in_jobs = True; continue
        if in_jobs and re.match(r'^[^\s#]', line): break
        if not in_jobs: continue
        m = re.match(r'^  ([A-Za-z0-9_-]+):\s*(#.*)?$', line)
        if m:
            if job: names.append(job_name or job)
            job, job_name = m.group(1), None
            continue
        m = re.match(r'^    name:\s*(.+?)\s*(#.*)?$', line)
        if m and job and job_name is None: job_name = m.group(1).strip('"\'')
    if job: names.append(job_name or job)
    return names

def latest(runs):
    by_name = {}
    for r in runs:
        name = r.get('name', '?')
        if name not in by_name or r.get('id', 0) > by_name[name].get('id', 0): by_name[name] = r
    return by_name

def verdict(runs, required=()):
    by_name = latest(runs)
    missing = sorted(set(required) - set(by_name))
    if not by_name or missing:
        return 3, 'wait: GitHub checks not started yet' + (f' ({", ".join(missing)})' if missing else '')
    considered = {n: r for n, r in by_name.items() if not required or n in required}
    running = sorted(n for n, r in considered.items() if r.get('status') != 'completed')
    if running: return 3, f'wait: GitHub checks still running ({", ".join(running)})'
    failed = sorted(n for n, r in considered.items() if r.get('conclusion') not in PASS | WAIT)
    if failed: return 1, f'fail: {", ".join(failed)}'
    cancelled = sorted(n for n, r in considered.items() if r.get('conclusion') in WAIT)
    if cancelled: return 3, f'wait: GitHub checks cancelled ({", ".join(cancelled)}); a newer commit or a re-run should follow'
    return 0, f'ok: {len(considered)} checks passed'

def fetch(repo, sha, pages=10):
    m = re.match(r'^https://github\.com/([^/]+)/([^/.]+?)(?:\.git)?/?$', repo)
    if not m or not re.fullmatch(r'[0-9a-f]{40}', sha): raise ValueError('need a https://github.com/<owner>/<repo> URL and a full commit sha')
    runs, total = [], None
    for page in range(1, pages + 1):
        url = f'https://api.github.com/repos/{m.group(1)}/{m.group(2)}/commits/{sha}/check-runs?filter=latest&per_page=100&page={page}'
        request = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'lab-autodeploy'})
        with urllib.request.urlopen(request, timeout=20) as response:
            answer = json.load(response)
        runs += answer.get('check_runs') or []
        total = answer.get('total_count', len(runs))
        if len(runs) >= total or not answer.get('check_runs'): break
    if total is not None and len(runs) < total: raise RuntimeError(f'only {len(runs)} of {total} check runs read')
    return runs

def with_state(code, line, sha, path, now=None, alert_after=None):
    """Turn a verdict into what autodeploy does, reporting a failure or a long wait once per commit."""
    if not path: return code, line
    now = time.time() if now is None else now
    alert_after = float(os.environ.get('CHECKS_WAIT_ALERT_S', 7200)) if alert_after is None else alert_after
    try: state = json.load(open(path))
    except (OSError, ValueError): state = {}
    if state.get('sha') != sha: state = {'sha': sha}
    if code == 0:
        try: os.unlink(path)
        except OSError: pass
        return code, line
    if code == 1:
        reported = state.get('failed_reported')
        state['failed_reported'] = True; code = 5 if reported else 1
    else:
        state.setdefault('waiting_since', now)
        if now - state['waiting_since'] > alert_after and not state.get('wait_reported'):
            state['wait_reported'] = True; code = 4
            line = f'{line} (waiting for more than {int(alert_after // 3600)} h)'
    tmp = f'{path}.tmp'
    with open(tmp, 'w') as f: json.dump(state, f)
    os.replace(tmp, path)
    return code, line

def main(argv):
    if len(argv) < 2: print('usage: github_checks.py <repository URL> <sha> [--workflow FILE] [--state FILE] [--json FILE]'); return 2
    repo, sha, opts = argv[0], argv[1], dict(zip(argv[2::2], argv[3::2]))
    required = []
    if opts.get('--workflow'):   # asked for: it must be there and name its jobs, or nothing is deployed
        required = required_jobs(open(opts['--workflow']).read()) if os.path.isfile(opts['--workflow']) else []
        if not required:
            code, line = with_state(3, "wait: the commit's lab workflow is missing or names no job", sha, opts.get('--state'))
            print(line); return code
    try:
        runs = (json.load(open(opts['--json'])).get('check_runs') or []) if opts.get('--json') else fetch(repo, sha)
        code, line = verdict(runs, required)
    except urllib.error.HTTPError as error:   # rate limit (403/429), not found, GitHub down: wait, never deploy unchecked
        code, line = 3, f'wait: GitHub checks could not be read (HTTP {error.code})'
    except Exception as error:
        code, line = 3, f'wait: GitHub checks could not be read ({type(error).__name__})'
    code, line = with_state(code, line, sha, opts.get('--state'))
    print(line)
    return code

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
