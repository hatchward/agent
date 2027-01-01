"""Unprivileged workload launch. All mutable files reside on the bounded volume."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

RUN = Path('/run/hatchward')
WORKSPACE = '/workspace'


class CloneError(Exception):
    """A clone failure, already reduced to one credential-free line."""


def clone_failure(repo, stderr, returncode, proxy):
    lines = [line.strip() for line in stderr.decode(errors='replace').splitlines() if line.strip()]
    errors = [line.split(':', 1)[1].strip() for line in lines if line.startswith(('fatal:', 'error:'))]
    # git's first fatal/error line names the cause; later ones are generic advice.
    cause = errors[0] if errors else (lines or [f'git exited with status {returncode}'])[-1]
    # The proxy URL carries the gateway token; strip it and any URL userinfo.
    password = urlsplit(proxy).password if proxy else None
    for secret in filter(None, (proxy, password)):
        cause = cause.replace(secret, '[redacted]')
    cause = re.sub(r'(://)[^/@\s]+@', r'\1[redacted]@', cause)
    return CloneError(f'clone of {repo} failed: {cause[:400]}')


def clone_repository(config, env):
    """Clone the routed repository into the empty workspace, as the standard entrypoint does."""
    repo = config['env'].get('AGENT_REPO')
    if not repo:
        return
    branch = config['env'].get('AGENT_BASE_BRANCH')
    env = dict(env, GIT_TERMINAL_PROMPT='0')
    clone = ['git', 'clone', '-q', *(['--branch', branch] if branch else []), '--',
             f'https://github.com/{repo}.git', WORKSPACE]
    submodules = ['git', '-C', WORKSPACE, 'submodule', '-q', 'update', '--init', '--recursive']
    for command in (clone, submodules):
        result = subprocess.run(command, env=env, stdin=subprocess.DEVNULL, capture_output=True)
        if result.returncode:
            raise clone_failure(repo, result.stderr, result.returncode, config['proxyUrl'])


def workload_env(config):
    """The environment of the agent's process: the image's, the run's settings, the proxy and its CA.

    hatchward/learn starts its agent with exactly this environment, and no other
    (workflow stages spec §6.3).
    """
    env = os.environ.copy()
    env.update(PATH='/home/agent/.local/share/mise/shims:/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME='/home/agent', AGENT_RUN_DIR=str(RUN), AGENT_WORKSPACE='/workspace',
               CLAUDE_PROJECT_DIR='/workspace', HATCHWARD_ASSIGNMENT_ACTION_SOCKET=str(RUN / 'actions.sock'))
    env.update(config['env'])
    proxy = config['proxyUrl']
    if proxy:
        ca = str(RUN / 'ca.pem')
        for key in ('HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'AGENT_PROXY_URL'):
            env[key] = proxy
        env.update(NO_PROXY='localhost,127.0.0.1,::1', no_proxy='localhost,127.0.0.1,::1',
                   NODE_USE_ENV_PROXY='1', CARGO_NET_GIT_FETCH_WITH_CLI='true', CLAUDE_CODE_CERT_STORE='system')
        for key in ('AGENT_CA_FILE', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE',
                    'GIT_SSL_CAINFO', 'REQUESTS_CA_BUNDLE', 'PIP_CERT', 'CARGO_HTTP_CAINFO',
                    'AWS_CA_BUNDLE', 'DENO_CERT'):
            env[key] = ca
    return env


def configure_git(env):
    """The agent's global git settings: the workspace, the identity, and gh as the credential helper."""
    for key, value in [('safe.directory', '/workspace'), ('user.name', 'hatchward-agent'),
                       ('user.email', 'agent@hatchward.invalid')]:
        subprocess.run(['git', 'config', '--global', '--replace-all', key, value], env=env, check=True)
    subprocess.run(['git', 'config', '--global', 'credential.helper', '!gh auth git-credential'], env=env, check=True)


LESSONS_SECONDS = 30
LESSONS_MAX_BYTES = 32 * 1024
DOCS_FILE = re.compile(r'[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*')
NAME = re.compile(r'[A-Za-z0-9_.-]+')


def valid_branch(branch, env=None):
    return (isinstance(branch, str) and 0 < len(branch) <= 255 and '\n' not in branch
            and subprocess.run(['git', 'check-ref-format', '--branch', branch], env=env,
                               stdin=subprocess.DEVNULL, capture_output=True).returncode == 0)


def valid_relative_file(path):
    return (isinstance(path, str) and len(path) <= 1024 and DOCS_FILE.fullmatch(path) is not None
            and all(part not in ('.', '..') for part in path.split('/')))


def failure_class(stderr):
    """A class for a failed git or GitHub call, never the provider's own text."""
    text = stderr.decode(errors='replace') if isinstance(stderr, bytes) else stderr
    # git names the repository's URL, and the repository may be called proxy-docs or permissions.
    lowered = re.sub(r'[a-z][a-z0-9+.-]*://[^\s\'"]*', '', text.lower())
    if any(s in lowered for s in ('not found', "couldn't find remote ref", 'does not appear to be a git repository')):
        return 'not_found'
    if any(s in lowered for s in ('authentication', 'permission', ' 401', ' 403', 'could not read username')):
        return 'auth'
    if any(s in lowered for s in ('could not resolve', 'failed to connect', 'timed out', 'connection',
                                  'unable to access', 'proxy')):
        return 'network'
    return 'rejected'


def strip_front_matter(text):
    if text.startswith('---\n'):
        end = text.find('\n---\n', 3)
        if end != -1:
            return text[end + 5:]
        if text.endswith('\n---'):
            return ''
    return text


def fetch_lessons(manifest, env):
    """Write the stage's merged lessons to workload/lessons.md for the prompt (spec §6.3, O3).

    Only with workflow.learn.docs in the manifest. The fetch is shallow, bounded
    at LESSONS_SECONDS, and never fails the run: a missing file or an
    unreachable vault means no lessons section, and one log line says which.
    """
    learn = (manifest.get('workflow') or {}).get('learn') if isinstance(manifest, dict) else None
    docs = learn.get('docs') if isinstance(learn, dict) else None
    if not isinstance(docs, dict):
        return
    owner, name, branch, file = (docs.get(k) for k in ('owner', 'name', 'branch', 'file'))
    if not (isinstance(owner, str) and NAME.fullmatch(owner) and isinstance(name, str) and NAME.fullmatch(name)
            and valid_branch(branch, env) and valid_relative_file(file)):
        print('hatchward/run: no lessons: the manifest\'s docs vault is invalid', file=sys.stderr)
        return
    deadline = time.monotonic() + LESSONS_SECONDS
    git_env = dict(env, GIT_TERMINAL_PROMPT='0')
    with tempfile.TemporaryDirectory(prefix='hatchward-lessons-') as tmp:
        steps = (['git', 'init', '-q', tmp],
                 ['git', '-C', tmp, 'fetch', '-q', '--depth', '1', '--no-tags', '--',
                  f'https://github.com/{owner}/{name}.git', f'refs/heads/{branch}'],
                 ['git', '-C', tmp, 'show', f'FETCH_HEAD:{file}'])
        for step in steps:
            remaining = deadline - time.monotonic()
            try:
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(step, LESSONS_SECONDS)
                result = subprocess.run(step, env=git_env, stdin=subprocess.DEVNULL, capture_output=True,
                                        timeout=remaining)
            except subprocess.TimeoutExpired:
                print(f'hatchward/run: no lessons: the docs vault did not answer within {LESSONS_SECONDS} s',
                      file=sys.stderr)
                return
            if result.returncode:
                if step[3] == 'show':
                    print(f'hatchward/run: no lessons: {file} is not on {branch}', file=sys.stderr)
                else:
                    print(f'hatchward/run: no lessons: the docs vault is unreachable ({failure_class(result.stderr)})',
                          file=sys.stderr)
                return
    body = strip_front_matter(result.stdout.decode('utf-8', errors='replace'))
    body = body.encode()[:LESSONS_MAX_BYTES].decode('utf-8', errors='ignore').strip()
    if not body:
        print(f'hatchward/run: no lessons: {file} is empty', file=sys.stderr)
        return
    (RUN / 'workload/lessons.md').write_text(body + '\n')


def start_session():
    """Put the agent in a session of its own and record its id (workflow stages spec §6.3).

    hatchward/stop ends that session, and what left it, before the learn step. setsid() fails for a
    process group leader; then a child takes the session, and this process only
    waits for it and passes its status on.
    """
    try:
        os.setsid()
    except PermissionError:
        child = os.fork()
        if child:
            _, status = os.waitpid(child, 0)
            os._exit(os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
        os.setsid()
    (RUN / 'workload/agent.sid').write_text(f'{os.getsid(0)}\n')


def main():
    if len(sys.argv) < 2:
        raise ValueError('image command is missing')
    config = json.loads((RUN / 'config.json').read_text())
    manifest = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
    if len(manifest) > 16 * 1024 * 1024:
        raise ValueError('manifest exceeds 16 MiB')
    json.loads(manifest)
    path = RUN / 'workload/manifest.json'
    with path.open('xb') as output:
        output.write(manifest)
    path.chmod(0o600)
    # Before the clone and the lessons fetch, so hatchward/stop also ends a run cancelled during them.
    start_session()
    env = workload_env(config)
    configure_git(env)
    clone_repository(config, env)
    fetch_lessons(json.loads(manifest), env)
    os.chdir(WORKSPACE)
    fd = os.open('/dev/null', os.O_RDONLY)
    os.dup2(fd, 0)
    os.close(fd)
    os.execvpe(sys.argv[1], sys.argv[1:], env)


def cli():
    try:
        main()
    except CloneError as error:
        sys.exit(f'hatchward/run: {error}')
    except Exception:
        sys.exit('hatchward/run: workload preparation failed')


if __name__ == '__main__':
    cli()
