import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('stop', Path(__file__).parents[1] / 'stop.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def stat_line(pid, session, name='sleep'):
    # /proc/<pid>/stat: pid (comm) state ppid pgrp session ...; comm may hold spaces and ')'.
    return f'{pid} ({name}) S 1 {pid} {session} 0 -1 4194560 0 0 0 0 0 0 0 0 20 0\n'


class FakeProc:
    """A /proc tree whose processes disappear once they are sent SIGKILL."""

    def __init__(self, root, processes, own_session=999):
        self.root = root
        self.processes = dict(processes)
        self.killed = []
        self.own_session = own_session
        self.write()

    def write(self):
        for entry in self.root.iterdir():
            if entry.name.isdigit():
                (entry / 'stat').unlink()
                entry.rmdir()
        for pid, (session, name) in self.processes.items():
            (self.root / str(pid)).mkdir()
            (self.root / str(pid) / 'stat').write_text(stat_line(pid, session, name))
        (self.root / 'self').mkdir(exist_ok=True)

    def kill(self, pid, sig):
        self.killed.append((pid, sig))
        if pid not in self.processes:
            raise ProcessLookupError(pid)
        if sig == signal.SIGKILL:
            del self.processes[pid]
            self.write()


class StopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.run_dir = root / 'run'
        self.run_dir.mkdir()
        self.proc = root / 'proc'
        self.proc.mkdir()
        for name, value in (('RUN', self.run_dir), ('PROC', self.proc)):
            patcher = mock.patch.object(module, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def tearDown(self):
        self.tmp.cleanup()

    def stop(self, fake, sid_text, wait=0.2):
        if sid_text is not None:
            (self.run_dir / 'agent.sid').write_text(sid_text)
        with mock.patch.object(module.os, 'kill', fake.kill), \
                mock.patch.object(module.os, 'getsid', lambda pid: fake.own_session), \
                mock.patch.object(module, 'WAIT_SECONDS', wait), mock.patch.object(module, 'POLL_SECONDS', 0.01):
            return module.stop()

    def test_kills_every_process_in_the_agent_session_and_nothing_else(self):
        fake = FakeProc(self.proc, {41: (41, 'claude'), 42: (41, 'node'), 43: (41, 'a) (b'), 77: (70, 'gateway')})
        self.assertEqual(self.stop(fake, '41\n'), 0)
        self.assertEqual(sorted(pid for pid, sig in fake.killed if sig == signal.SIGKILL), [41, 42, 43])
        self.assertIn(77, fake.processes)

    def test_no_session_file_means_nothing_ran(self):
        fake = FakeProc(self.proc, {41: (41, 'claude')})
        self.assertEqual(self.stop(fake, None), 0)
        self.assertEqual(fake.killed, [])

    def test_refuses_a_session_that_is_not_the_agents(self):
        fake = FakeProc(self.proc, {1: (1, 'init'), 41: (41, 'claude')}, own_session=41)
        for text in ('1\n', '0\n', '-5\n', 'abc\n', '41 42\n', '', '41\n'):
            with self.subTest(text=text):
                self.assertEqual(self.stop(fake, text), 1)
        self.assertEqual(fake.killed, [])

    def test_a_session_file_that_is_not_a_regular_file_is_refused_without_blocking(self):
        sid = self.run_dir / 'agent.sid'
        os.mkfifo(sid)
        self.assertEqual(module.stop(), 1)
        sid.unlink()
        sid.symlink_to('/dev/zero')
        self.assertEqual(module.stop(), 1)
        sid.unlink()
        sid.write_text('41' + ' ' * 100 + '\n')
        self.assertEqual(module.stop(), 1)  # only 16 bytes are read: '41' and spaces is no session id

    def test_waits_less_than_the_contracts_bound(self):
        fixture = json.loads((Path(__file__).parents[2] / 'tests/fixtures/contracts/runner-learn-interface.json')
                             .read_text())
        self.assertLess(module.WAIT_SECONDS, fixture['stop']['boundSeconds'])

    def test_exits_1_when_a_process_outlives_the_wait(self):
        fake = FakeProc(self.proc, {41: (41, 'claude')})
        stubborn = mock.Mock(side_effect=lambda pid, sig: fake.killed.append((pid, sig)))
        (self.run_dir / 'agent.sid').write_text('41\n')
        with mock.patch.object(module.os, 'kill', stubborn), mock.patch.object(module.os, 'getsid', lambda pid: 999), \
                mock.patch.object(module, 'WAIT_SECONDS', 0.05), mock.patch.object(module, 'POLL_SECONDS', 0.01):
            self.assertEqual(module.stop(), 1)
        self.assertTrue(fake.killed)

    def test_a_process_the_kernel_will_not_let_it_signal_is_skipped(self):
        fake = FakeProc(self.proc, {41: (41, 'claude'), 50: (41, 'root-owned')})

        def kill(pid, sig):
            if pid == 50:
                raise PermissionError(pid)
            fake.kill(pid, sig)

        (self.run_dir / 'agent.sid').write_text('41\n')
        with mock.patch.object(module.os, 'kill', kill), mock.patch.object(module.os, 'getsid', lambda pid: 999), \
                mock.patch.object(module, 'WAIT_SECONDS', 0.05), mock.patch.object(module, 'POLL_SECONDS', 0.01):
            self.assertEqual(module.stop(), 1)
        self.assertNotIn(41, fake.processes)


@unittest.skipUnless(sys.platform.startswith('linux'), 'needs /proc')
class RealSessionTests(unittest.TestCase):
    def test_kills_a_real_session_with_its_grandchildren(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp)
            leader = subprocess.Popen(['sh', '-c', 'sleep 300 & sleep 300 & wait'], start_new_session=True)
            other = subprocess.Popen(['sleep', '300'], start_new_session=True)
            try:
                time.sleep(0.2)
                sid = os.getsid(leader.pid)
                (run / 'agent.sid').write_text(f'{sid}\n')
                with mock.patch.object(module, 'RUN', run):
                    self.assertEqual(module.stop(), 0)
                self.assertIsNotNone(leader.wait(timeout=5))
                self.assertIsNone(other.poll())
                self.assertEqual(module.session_members(sid), [])
            finally:
                other.kill()
                other.wait()
                leader.kill()


if __name__ == '__main__':
    unittest.main()
