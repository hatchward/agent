"""hatchward-stop: end the agent before the learn step (workflow stages spec §6.3).

Cancelling hatchward-run's `docker exec` kills only the host-side process; the
agent inside the container keeps running. hatchward-run starts the agent in a
session of its own and records the session id in /run/hatchward/agent.sid.
This sends SIGKILL to every process still in that session and waits, at most
WAIT_SECONDS, until none is left.

It runs as the agent's user (stop.sh), so the kernel lets it signal only the
agent's own processes: a forged agent.sid can't reach the bootstrap, the
gateway or anything else root or another user runs. An agent that deliberately
left its session survives this, as it could push elsewhere anyway (§8).

Exit 0: no agent process is left (or no agent ever started). Exit 1: the
session id is unusable, or a process is still there after WAIT_SECONDS.
"""
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time

RUN = Path('/run/hatchward')
PROC = Path('/proc')
WAIT_SECONDS = 8.0  # inside the contract's 10 s, which also covers the exec and Python starting
POLL_SECONDS = 0.1


def read_session():
    """The recorded session id, or None when no agent started. Raises ValueError when unusable."""
    # The agent can write the file it links to: no symlink chain, no FIFO, no device, and a short read.
    try:
        fd = os.open(RUN / 'agent.sid', os.O_RDONLY | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    except OSError as error:
        raise ValueError('agent.sid cannot be opened') from error
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('agent.sid is not a regular file')
        text = os.read(fd, 16).decode('ascii', errors='replace')
    finally:
        os.close(fd)
    if not re.fullmatch(r'[0-9]{1,10}\n?', text):
        raise ValueError('agent.sid is not a session id')
    sid = int(text)
    if sid <= 1:
        raise ValueError(f'refusing session {sid}')
    if sid == os.getsid(0):
        raise ValueError('agent.sid names hatchward-stop\'s own session')
    return sid


def session_members(sid):
    """Live processes in session `sid`. Zombies are gone already: they only wait to be reaped."""
    members = []
    for entry in PROC.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            stat = (entry / 'stat').read_text()
        except OSError:
            continue  # it exited while we looked
        # The command name is in parentheses and may itself hold spaces or ')'.
        fields = stat.rpartition(')')[2].split()
        if len(fields) >= 4 and fields[0] != 'Z' and fields[3] == str(sid):
            members.append(int(entry.name))
    return sorted(members)


def stop():
    try:
        sid = read_session()
    except ValueError as error:
        print(f'hatchward-stop: {error}', file=sys.stderr)
        return 1
    if sid is None:
        return 0
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        members = session_members(sid)
        if not members:
            return 0
        if time.monotonic() >= deadline:
            print(f'hatchward-stop: {len(members)} process(es) of session {sid} still running',
                  file=sys.stderr)
            return 1
        for pid in members:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass  # gone already, or not the agent's to signal
        time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    sys.exit(stop())
