"""hatchward/stop: end the agent before the learn step (workflow stages spec §6.3).

Cancelling hatchward/run's `docker exec` kills only the host-side process; the
agent inside the container keeps running. hatchward/run starts the agent in a
session of its own and records it in /run/hatchward/agent.sid, but that session
is not all of it: Claude Code starts each command in a new session, and one the
agent left in the background has no live ancestor to find it by. So this goes
by the user. In the container only the agent's side runs as the agent's user:
the supervisor, the gateway and the filesystem have users of their own, and the
runner's other commands as this user have ended. It sends SIGKILL to every
process of this user but itself, and waits, at most WAIT_SECONDS, until none is
left. That covers the recorded session, whatever agent.sid says by now: the
agent can write it.

It runs as the agent's user (stop.sh), so the kernel lets it signal nothing else.

Exit 0: no agent process is left (or no agent ever started). Exit 1: one is
still there after WAIT_SECONDS.
"""
import os
from pathlib import Path
import signal
import sys
import time

PROC = Path('/proc')
WAIT_SECONDS = 8.0  # inside the contract's 10 s, which also covers the exec and Python starting
POLL_SECONDS = 0.1


def status(pid):
    """(state, parent, real user) of a process, or None when it has gone."""
    try:
        lines = (PROC / str(pid) / 'status').read_text(errors='replace').splitlines()
    except OSError:
        return None
    # Name: is the first line, and the kernel escapes a newline in it, so it can't pass for another.
    fields = dict(line.split(':', 1) for line in lines if ':' in line)
    try:
        return fields['State'].split()[0], int(fields['PPid']), int(fields['Uid'].split()[0])
    except (KeyError, IndexError, ValueError):
        return None


def others():
    """Live processes of this user, other than this one and its ancestors.

    None only when three looks in a row see none: a process that forks and exits while we look
    hides its child from that one.
    """
    return next(filter(None, (look() for _ in range(3))), [])


def look():
    """One pass over /proc. Zombies are gone already: they only wait to be reaped."""
    own, pid = set(), os.getpid()
    while pid > 0 and pid not in own:
        own.add(pid)
        found = status(pid)
        pid = found[1] if found else 0
    members = []
    for entry in PROC.iterdir():
        if not entry.name.isdigit() or int(entry.name) in own:
            continue
        found = status(entry.name)
        if found and found[0] not in 'ZX' and found[2] == os.getuid():
            members.append(int(entry.name))
    return sorted(members)


def stop():
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        members = others()
        if not members:
            return 0
        if time.monotonic() >= deadline:
            print(f'hatchward/stop: {len(members)} process(es) of the agent still running', file=sys.stderr)
            return 1
        for pid in members:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass  # gone already, or not the agent's to signal
        time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    sys.exit(stop())
