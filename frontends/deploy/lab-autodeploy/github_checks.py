#!/usr/bin/env python3
"""GitHub's checks of one commit, for autodeploy.sh, which deploys a commit only after they passed.

Usage: github_checks.py <repository URL> <sha> [--json FILE]     (--json: read the API answer from a file, for tests)
Prints one line and exits with:
  0  "ok: N checks passed"        every check run finished as success, neutral or skipped
  3  "wait: <why>"                no check run yet, some still running, one cancelled (a newer push cancels the older
                                  run), or GitHub could not be read: autodeploy tries again on its next run
  1  "fail: <check names>"        one or more finished as failure, timed_out, action_required, startup_failure or stale
The repository is public: no token. .github/workflows/lab-checks.yml runs on every push to lab/main, so every commit
the auto-deploy sees (lab/main, and lab/production, which only takes lab/main's commits) has its check runs.
"""
import json, re, sys, urllib.request

PASS = {'success', 'neutral', 'skipped'}
WAIT = {'cancelled'}

def verdict(answer):
    runs = answer.get('check_runs') or []
    if not runs: return 3, 'wait: no GitHub check has started for this commit yet'
    running = sorted(r.get('name', '?') for r in runs if r.get('status') != 'completed')
    if running: return 3, f'wait: GitHub checks still running ({", ".join(running)})'
    failed = sorted(r.get('name', '?') for r in runs if r.get('conclusion') not in PASS | WAIT)
    if failed: return 1, f'fail: {", ".join(failed)}'
    cancelled = sorted(r.get('name', '?') for r in runs if r.get('conclusion') in WAIT)
    if cancelled: return 3, f'wait: GitHub checks cancelled ({", ".join(cancelled)}); a newer commit should replace this one'
    return 0, f'ok: {len(runs)} checks passed'

def fetch(repo, sha):
    m = re.match(r'^https://github\.com/([^/]+)/([^/.]+?)(?:\.git)?/?$', repo)
    if not m or not re.fullmatch(r'[0-9a-f]{40}', sha): raise ValueError('need a https://github.com/<owner>/<repo> URL and a full commit sha')
    url = f'https://api.github.com/repos/{m.group(1)}/{m.group(2)}/commits/{sha}/check-runs?per_page=100'
    request = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'lab-autodeploy'})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)

def main(argv):
    if len(argv) < 2: print('usage: github_checks.py <repository URL> <sha> [--json FILE]'); return 2
    try:
        answer = json.load(open(argv[3])) if len(argv) > 3 and argv[2] == '--json' else fetch(argv[0], argv[1])
    except Exception as error:   # GitHub down, rate limit, no network: wait, never deploy unchecked
        print(f'wait: GitHub checks could not be read ({type(error).__name__})'); return 3
    code, line = verdict(answer)
    print(line)
    return code

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
