"""Tests of github_checks.py on synthetic GitHub answers and the repository's own workflow (no network).
Run from this folder's parent: python3 -m unittest discover -s tests -v
"""
import io, json, sys, tempfile, unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
import github_checks as gc  # noqa: E402

SHA = '0123456789abcdef0123456789abcdef01234567'
REPO = 'https://github.com/example-org/example-repo'
WORKFLOW = HERE.parent.parent.parent/'.github'/'workflows'/'lab-checks.yml'
LAB = ['Nexo (vitest, tsc, build)', 'Admin (ingest build, tsc, vitest)', 'Admin database (PGlite migrations)',
       'Admin database (two-session scripts)', 'Admin database (migrations on the deployed image)', 'Git guardrails and R syntax']

def run(name, status='completed', conclusion='success', id=1):
    return {'id': id, 'name': name, 'status': status, 'conclusion': conclusion if status == 'completed' else None}

class RequiredJobs(unittest.TestCase):
    def test_reads_the_lab_workflow_job_names(self):
        self.assertEqual(sorted(gc.required_jobs(WORKFLOW.read_text())), sorted(LAB))

    def test_a_job_without_a_name_counts_by_its_id(self):
        text = 'name: x\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n  test:\n    name: Unit tests\n    steps: []\nother: 1\n'
        self.assertEqual(gc.required_jobs(text), ['build', 'Unit tests'])

    def test_comments_do_not_hide_jobs(self):
        text = 'jobs: # CI jobs\n  first:\n    name: First # shown name\n  second: # required test\n    runs-on: x\n# a comment\nother: 1\n'
        self.assertEqual(gc.required_jobs(text), ['First', 'second'])

class Verdict(unittest.TestCase):
    def test_all_lab_checks_passed(self):
        runs = [run(n, id=i) for i, n in enumerate(LAB)] + [run('Other app', conclusion='failure', id=99)]
        self.assertEqual(gc.verdict(runs, LAB), (0, f'ok: {len(LAB)} checks passed'))   # another app's check is not the lab's

    def test_another_check_finishing_first_is_not_enough(self):
        code, line = gc.verdict([run('Other app')], LAB)
        self.assertEqual(code, 3)
        self.assertIn('not started yet', line)

    def test_without_a_workflow_every_check_and_at_least_one(self):
        self.assertEqual(gc.verdict([], [])[0], 3)
        self.assertEqual(gc.verdict([run('A'), run('B', conclusion='failure', id=2)], []), (1, 'fail: B'))

    def test_running_waits_and_a_failure_is_judged_once_all_finished(self):
        self.assertEqual(gc.verdict([run(LAB[0], conclusion='failure'), run(LAB[1], status='in_progress', id=2)] + [run(n, id=9 + i) for i, n in enumerate(LAB[2:])], LAB)[0], 3)
        runs = [run(LAB[0], conclusion='failure'), run(LAB[1], conclusion='timed_out', id=2)] + [run(n, id=9 + i) for i, n in enumerate(LAB[2:])]
        self.assertEqual(gc.verdict(runs, LAB), (1, f'fail: {LAB[1]}, {LAB[0]}'))

    def test_only_the_latest_run_of_a_check_counts(self):
        runs = [run(n, id=10 + i) for i, n in enumerate(LAB)] + [run(LAB[0], conclusion='failure', id=1)]   # an older failed attempt
        self.assertEqual(gc.verdict(runs, LAB)[0], 0)

    def test_cancelled_waits(self):
        runs = [run(LAB[0], conclusion='cancelled')] + [run(n, id=9 + i) for i, n in enumerate(LAB[1:])]
        self.assertEqual(gc.verdict(runs, LAB)[0], 3)

class State(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.path = str(Path(self.tmp.name)/'github-checks.json')

    def test_a_failure_alerts_once_then_waits_quietly_and_a_rerun_clears_it(self):
        self.assertEqual(gc.with_state(1, 'fail: x', SHA, self.path, now=0)[0], 1)
        self.assertEqual(gc.with_state(1, 'fail: x', SHA, self.path, now=300)[0], 5)
        self.assertEqual(gc.with_state(0, 'ok', SHA, self.path, now=600)[0], 0)
        self.assertFalse(Path(self.path).exists())

    def test_a_long_wait_alerts_once(self):
        self.assertEqual(gc.with_state(3, 'wait: x', SHA, self.path, now=0, alert_after=7200)[0], 3)
        self.assertEqual(gc.with_state(3, 'wait: x', SHA, self.path, now=7000, alert_after=7200)[0], 3)
        code, line = gc.with_state(3, 'wait: x', SHA, self.path, now=7300, alert_after=7200)
        self.assertEqual(code, 4); self.assertIn('more than 2 h', line)
        self.assertEqual(gc.with_state(3, 'wait: x', SHA, self.path, now=7600, alert_after=7200)[0], 3)

    def test_a_new_commit_starts_afresh(self):
        gc.with_state(1, 'fail: x', SHA, self.path, now=0)
        self.assertEqual(gc.with_state(1, 'fail: y', 'f' * 40, self.path, now=10)[0], 1)

class Main(unittest.TestCase):
    def call(self, argv):
        out = io.StringIO()
        with redirect_stdout(out): code = gc.main(argv)
        return code, out.getvalue().strip()

    def test_reads_an_answer_and_the_workflow_from_files(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump({'check_runs': [run(n, id=i) for i, n in enumerate(LAB)]}, f)
        self.assertEqual(self.call([REPO, SHA, '--workflow', str(WORKFLOW), '--json', f.name]), (0, f'ok: {len(LAB)} checks passed'))
        Path(f.name).unlink()

    def test_a_requested_workflow_that_is_missing_or_names_no_job_waits(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump({'check_runs': [run('Other app')]}, f)
        with tempfile.NamedTemporaryFile('w', suffix='.yml', delete=False) as w:
            w.write('name: x\non: push\n')
        self.assertEqual(self.call([REPO, SHA, '--workflow', '/nonexistent/lab-checks.yml', '--json', f.name])[0], 3)
        code, line = self.call([REPO, SHA, '--workflow', w.name, '--json', f.name])
        self.assertEqual(code, 3); self.assertIn('names no job', line)
        Path(f.name).unlink(); Path(w.name).unlink()

    def test_github_not_readable_waits_with_the_http_status(self):
        error = gc.urllib.error.HTTPError('u', 403, 'rate limited', {}, None)
        with mock.patch.object(gc.urllib.request, 'urlopen', side_effect=error):
            self.assertEqual(self.call([REPO, SHA]), (3, 'wait: GitHub checks could not be read (HTTP 403)'))
        with mock.patch.object(gc.urllib.request, 'urlopen', side_effect=OSError('down')):
            self.assertEqual(self.call([REPO, SHA]), (3, 'wait: GitHub checks could not be read (OSError)'))

    def test_reads_every_page_of_the_latest_runs(self):
        pages = {1: [run(f'c{i}', id=i) for i in range(100)], 2: [run('c100', conclusion='failure', id=100)]}
        seen = []
        class Answer(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake(request, timeout):
            seen.append(request.full_url); page = int(request.full_url.rsplit('page=', 1)[1])
            return Answer(json.dumps({'total_count': 101, 'check_runs': pages[page]}).encode())
        with mock.patch.object(gc.urllib.request, 'urlopen', fake):
            self.assertEqual(self.call([REPO + '.git', SHA]), (1, 'fail: c100'))
        self.assertEqual(seen[0], f'https://api.github.com/repos/example-org/example-repo/commits/{SHA}/check-runs?filter=latest&per_page=100&page=1')
        self.assertEqual(len(seen), 2)

    def test_a_short_sha_or_another_host_is_not_asked(self):
        with mock.patch.object(gc.urllib.request, 'urlopen') as urlopen:
            self.assertEqual(self.call([REPO, SHA[:8]])[0], 3)
            self.assertEqual(self.call(['https://example.org/x/y', SHA])[0], 3)
        urlopen.assert_not_called()

if __name__ == '__main__':
    unittest.main()
