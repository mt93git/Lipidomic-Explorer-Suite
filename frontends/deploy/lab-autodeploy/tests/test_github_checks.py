"""Tests of github_checks.py on synthetic GitHub answers (no network).
Run from this folder's parent: python3 -m unittest discover -s tests -v
"""
import io, json, sys, tempfile, unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import github_checks as gc  # noqa: E402

SHA = '0123456789abcdef0123456789abcdef01234567'
REPO = 'https://github.com/example-org/example-repo'

def run(name, status='completed', conclusion='success'):
    return {'name': name, 'status': status, 'conclusion': conclusion if status == 'completed' else None}

class Verdict(unittest.TestCase):
    def test_all_passed(self):
        code, line = gc.verdict({'check_runs': [run('Nexo'), run('Admin'), run('R', conclusion='skipped'), run('x', conclusion='neutral')]})
        self.assertEqual((code, line), (0, 'ok: 4 checks passed'))

    def test_none_yet_or_running_waits(self):
        self.assertEqual(gc.verdict({'total_count': 0, 'check_runs': []})[0], 3)
        code, line = gc.verdict({'check_runs': [run('Nexo'), run('Admin database', status='in_progress'), run('Admin', status='queued')]})
        self.assertEqual(code, 3)
        self.assertEqual(line, 'wait: GitHub checks still running (Admin, Admin database)')

    def test_a_failure_fails_even_while_others_run_once_all_finished(self):
        code, line = gc.verdict({'check_runs': [run('Nexo', conclusion='failure'), run('Admin', conclusion='timed_out'), run('R')]})
        self.assertEqual((code, line), (1, 'fail: Admin, Nexo'))
        # still running: wait for the whole set before judging
        self.assertEqual(gc.verdict({'check_runs': [run('Nexo', conclusion='failure'), run('Admin', status='in_progress')]})[0], 3)

    def test_cancelled_waits_for_the_newer_commit(self):
        code, line = gc.verdict({'check_runs': [run('Nexo', conclusion='cancelled'), run('Admin')]})
        self.assertEqual(code, 3)
        self.assertIn('cancelled (Nexo)', line)

class Main(unittest.TestCase):
    def call(self, argv):
        out = io.StringIO()
        with redirect_stdout(out): code = gc.main(argv)
        return code, out.getvalue().strip()

    def test_reads_an_answer_from_a_file(self):
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump({'check_runs': [run('Nexo')]}, f)
        self.assertEqual(self.call([REPO, SHA, '--json', f.name]), (0, 'ok: 1 checks passed'))
        Path(f.name).unlink()

    def test_github_not_readable_waits_and_never_deploys(self):
        with mock.patch.object(gc.urllib.request, 'urlopen', side_effect=OSError('network unreachable')):
            self.assertEqual(self.call([REPO, SHA]), (3, 'wait: GitHub checks could not be read (OSError)'))

    def test_asks_the_commit_check_runs_endpoint(self):
        seen = {}
        class Answer(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *a): return False
        def fake(request, timeout):
            seen['url'], seen['ua'] = request.full_url, request.get_header('User-agent')
            return Answer(json.dumps({'check_runs': [run('Nexo')]}).encode())
        with mock.patch.object(gc.urllib.request, 'urlopen', fake):
            self.assertEqual(self.call([REPO + '.git', SHA])[0], 0)
        self.assertEqual(seen['url'], f'https://api.github.com/repos/example-org/example-repo/commits/{SHA}/check-runs?per_page=100')
        self.assertEqual(seen['ua'], 'lab-autodeploy')

    def test_a_short_sha_or_another_host_is_not_asked(self):
        with mock.patch.object(gc.urllib.request, 'urlopen') as urlopen:
            self.assertEqual(self.call([REPO, SHA[:8]])[0], 3)
            self.assertEqual(self.call(['https://example.org/x/y', SHA])[0], 3)
        urlopen.assert_not_called()

if __name__ == '__main__':
    unittest.main()
