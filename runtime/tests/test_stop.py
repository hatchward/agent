import importlib.util
import json
from pathlib import Path
import signal
import tempfile
import unittest
from unittest import mock

# Never call module.stop() without a fake /proc: on Linux it would end every process of whoever
# runs the tests. smoke.sh runs the real one, in a container.
spec = importlib.util.spec_from_file_location('stop', Path(__file__).parents[1] / 'stop.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

AGENT, GATEWAY, ROOT = 1000, 10002, 0
SELF = 900


class FakeProc:
    """A /proc tree of {pid: (parent, user, state)} whose processes disappear once they are sent SIGKILL."""

    def __init__(self, root, processes):
        self.root = root
        self.processes = {1: (0, ROOT, 'S'), SELF: (0, AGENT, 'R'), **processes}
        self.killed = []
        for pid, (parent, user, state) in self.processes.items():
            (root / str(pid)).mkdir()
            (root / str(pid) / 'status').write_text(
                f'Name:\ta) (b\\nUid:\t0\nUmask:\t0022\nState:\t{state} (x)\nTgid:\t{pid}\nPid:\t{pid}\nPPid:\t{parent}\n'
                f'TracerPid:\t0\nUid:\t{user}\t{user}\t{user}\t{user}\nGid:\t{user}\t{user}\t{user}\t{user}\n')
        (root / 'self').mkdir()
        (root / '77777').mkdir()  # one that exited while we looked: no status to read

    def kill(self, pid, sig):
        self.killed.append((pid, sig))
        if pid not in self.processes:
            raise ProcessLookupError(pid)
        if self.processes[pid][1] != AGENT:
            raise PermissionError(pid)
        del self.processes[pid]
        (self.root / str(pid) / 'status').unlink()


class StopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.proc = Path(self.tmp.name)
        patcher = mock.patch.object(module, 'PROC', self.proc)
        patcher.start()
        self.addCleanup(patcher.stop)

    def stop(self, fake, kill=None):
        with mock.patch.object(module.os, 'kill', kill or fake.kill), \
                mock.patch.object(module.os, 'getpid', return_value=SELF), \
                mock.patch.object(module.os, 'getuid', return_value=AGENT), \
                mock.patch.object(module, 'WAIT_SECONDS', 0.05), mock.patch.object(module, 'POLL_SECONDS', 0.01):
            return module.stop()

    def test_ends_every_process_of_the_agents_user_and_nothing_else(self):
        # 41 is the agent, 42 its child, 43 a command in a session of its own whose parent has exited.
        fake = FakeProc(self.proc, {41: (0, AGENT, 'S'), 42: (41, AGENT, 'S'), 43: (1, AGENT, 'S'),
                                    70: (1, GATEWAY, 'S'), 71: (1, ROOT, 'S')})
        self.assertEqual(self.stop(fake), 0)
        self.assertEqual(sorted(fake.killed), [(pid, signal.SIGKILL) for pid in (41, 42, 43)])
        self.assertEqual(sorted(fake.processes), [1, 70, 71, SELF])

    def test_nothing_running_is_a_success(self):
        fake = FakeProc(self.proc, {})
        self.assertEqual(self.stop(fake), 0)
        self.assertEqual(fake.killed, [])

    def test_a_process_one_look_missed_is_still_found(self):
        looks = iter([[], [43], []])
        with mock.patch.object(module, 'look', lambda: next(looks)):
            self.assertEqual(module.others(), [43])

    def test_its_own_ancestors_and_the_unreaped_are_left_alone(self):
        fake = FakeProc(self.proc, {SELF: (800, AGENT, 'R'), 800: (700, AGENT, 'S'), 700: (0, AGENT, 'S'),
                                    43: (1, AGENT, 'Z')})
        self.assertEqual(self.stop(fake), 0)
        self.assertEqual(fake.killed, [])

    def test_exits_1_when_a_process_outlives_the_wait(self):
        fake = FakeProc(self.proc, {41: (0, AGENT, 'D')})
        for error in (None, PermissionError(41)):
            with self.subTest(error):
                kill = mock.Mock(side_effect=error)
                self.assertEqual(self.stop(fake, kill), 1)
                kill.assert_called_with(41, signal.SIGKILL)

    def test_waits_less_than_the_contracts_bound(self):
        fixture = json.loads((Path(__file__).parents[2] / 'tests/fixtures/contracts/runner-learn-interface.json')
                             .read_text())
        self.assertLess(module.WAIT_SECONDS, fixture['stop']['boundSeconds'])


if __name__ == '__main__':
    unittest.main()
