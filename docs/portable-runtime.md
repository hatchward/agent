# Portable runtime (contract 4)

Contract 4 (v0.11.0) is contract 3 with every command under
`/usr/local/bin/agent/` or `/usr/local/bin/hatchward/` and none at the old
`/usr/local/bin/hatchward-*` and `agent-*` names. A runner refuses an image
whose contract it doesn't run.

Contract-4 images expose an explicit `/usr/local/bin/hatchward/bootstrap`
entrypoint for the hosted runner. The standard image entrypoint still supports
its existing Linux firewall/provisioning mode. The portable mode requires a
Linux Docker engine (including the Linux VM provided by Docker Desktop on macOS)
with `/dev/fuse` and the default Docker security profile permitting FUSE mounts.
The native macOS runner talks to that engine through Docker exec streams.

The runner launches a read-only root, no network, no IPC shared-memory filesystem,
and a private Docker volume at `/hatchward-backing`. Startup requires only
SYS_ADMIN, CHOWN, SETUID, SETGID and SETPCAP. No host directory, Docker socket,
privileged mode, or unconfined profile is part of this contract.

`HATCHWARD_DISK_MIB` is the total size of an ext4 filesystem image, including
filesystem metadata. Workspace, home (including copied CLI installations), `/tmp`
and `/run` share this fixed capacity. Available payload space is smaller. The real Claude installation alone exceeds
256 MiB; provision at least 1 GiB for runtime validation and budget additional
space for the repository and toolchains. A full
filesystem fails writes; there is no unbounded or RAM-backed fallback. The
immutable root remains read-only and the backing image is root-only. FUSE mounts
use default_permissions,nosuid,nodev so kernel permission checks also protect
Unix socket path traversal. FUSE daemon, gateway, workload and final supervisor have empty
capability sets and no-new-privileges. The trusted bootstrap executes the dropped
supervisor before publishing readiness; neither image CMD nor imported code runs
during privileged setup. Every privileged helper pins a read-only system PATH,
uses absolute privilege-drop/interpreter paths, and ignores Python environment
configuration; agent-installed executables cannot shadow bootstrap tools during
channel replenishment.

The gateway runs as uid 10002, separately from workload uid 1000. It accepts only
loopback proxy and assignment action traffic. Host channel attachment requires
access to `/run/hatchward/bridge/control.sock` inside a private 0700 directory;
the workload cannot attach to it. Up to `org.hatchward.agent.slots` (48)
single-use Docker exec channels carry bytes to fixed host endpoints. The channel
starts with a P (proxy) or A (actions) dispatch byte, or C plus one endpoint index
byte for a companion endpoint (below), then
uses bounded D data frames and F half-close frames (one-byte kind, four-byte
big-endian length). Explicit half-close avoids Docker exec stdout waiting for
process exit before the peer can send its response. `/run/hatchward/actions.sock` points at the
public gateway socket; neither that socket nor the proxy supplies unrestricted
host networking.

After `/run/hatchward/ready` appears, `hatchward/configure` accepts stdin JSON
`{"ca":"public PEM CA","proxyUrl":"http://hatchward:token@127.0.0.1:3128","env":{}}`.
Empty CA and proxy enable networkless execution. Credential keys are restricted
to GitHub/Anthropic credential names and values must be the literal
`hatchward-proxy-managed`; real provider credentials remain on the host. The
only other keys are the routed repository and the output format (below), whose
values are real. It
creates a bounded CA bundle and protected runtime configuration. `hatchward/import`
extracts a stdin tar as the agent, without adopting archive owners or privileged
modes. `hatchward/run COMMAND...` accepts a JSON execution manifest on stdin,
prepares agent-owned Git configuration, and executes the inspected image CMD as
uid 1000 with empty capabilities. The runner removes the assignment container and
private volume on completion or cancellation. A gateway or FUSE child exit terminates
the supervisor so daemon failure cannot silently leave a usable sandbox; ordinary
adopted workload children are reaped without terminating the assignment.

## Declared secrets and companion endpoints (`org.hatchward.agent.features`)

Images labelled `org.hatchward.agent.features="declared-env,endpoints,ssh-client"`
accept two more `hatchward/configure` keys. Every other key is still rejected.

- **`declaredEnv`** (`declared-env`): a list of at most 16 `{"name", "sentinel"}`
  entries. `sentinel` is the declared secret's own sentinel,
  `hatchward-secret-<secret name>` (`^hatchward-secret-[a-z][a-z0-9_]{1,63}$`), unique
  across entries; it comes from the secret's name, not the env name, so
  `REGISTRY_TOKEN=hatchward-secret-npm_token` is valid. The host proxy swaps it for
  the value. `name` must match `^[A-Z][A-Z0-9_]{0,63}$` and
  must not be `PATH`, `HOME`, `USER`, `SHELL`, `NODE_OPTIONS`, `BASH_ENV`, `ENV`,
  `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, or start with `LD_`, `GIT_`,
  `AGENT_`, `HATCHWARD_`, `ANTHROPIC_`, `CLAUDE_`, `GH_`, `GITHUB_` or `SSH_`.
  Requires the proxy and CA.
- **`endpoints`** (`endpoints`): at most 32 entries
  `{"index", "name", "listen", "env"?, "sshHosts"?}`.
  - `index` is a unique byte (0–255): the runner's endpoint-table index.
  - `name` matches `^[a-z][a-z0-9-]{0,31}$` and is unique.
  - `listen` is `{"unix": NAME}` (same pattern; not `actions`, `reload` or `control`)
    or `{"tcp": PORT, "address"?: ADDR}`: port 1024–65535, address in `127.0.0.0/8`
    (default `127.0.0.1`), never `127.0.0.1:3128`, no two endpoints on one listener.
  - `env` (at most 8) holds values the runner generated from the listener, so each
    must equal the endpoint's own address, port, socket path
    (`/run/hatchward/NAME.sock`) or URL host (the address, or the percent-encoded
    socket path). Names follow the `declaredEnv` rules and are unique across `env`,
    `declaredEnv` and every endpoint. The one exception is `SSH_AUTH_SOCK`, accepted
    only on a Unix endpoint and only naming that endpoint's own socket.
  - `sshHosts` (`ssh-client`; at most 4, requires the proxy):
    `{"host", "port", "hostKeys"}` with a lowercase hostname, a port 1–65535 and 1–8
    pinned OpenSSH public keys.

With endpoints, `hatchward/configure` (uid 0, no capabilities) writes, into the
root-owned `/run/hatchward`:

- `endpoints.json` (`0444`): `{"endpoints": [{"index", "name", "unix" | "tcp" + "address"}]}`;
- for each Unix endpoint, a symlink `/run/hatchward/NAME.sock` →
  `/run/hatchward/gateway/NAME.sock`;
- with `sshHosts`, `ssh_config` and `known_hosts` (`0444`). Each host gets
  `ProxyCommand /usr/local/bin/hatchward/connect %h %p`, `UserKnownHostsFile
  /run/hatchward/known_hosts`, `StrictHostKeyChecking yes`, its `Port` when only one
  is pinned, and `IdentityAgent` when the endpoint is a Unix socket. The image's
  `/etc/ssh/ssh_config.d/hatchward.conf` includes it.

It then connects to `/run/hatchward/gateway/reload.sock` and waits up to 5 s for the
byte `1`. Anything else, or a timeout, exits non-zero, and `config.json` is not
written, so `hatchward/run` refuses to start. The gateway (uid 10002) answers each
`reload.sock` connection by re-reading `endpoints.json`, binding the listeners it has
not bound yet (Unix sockets `0666` under `/run/hatchward/gateway/`, TCP on the
loopback address), and replying `1`, or `0` if the table is missing or invalid, a
bind fails, or an already-bound index changed. Reload is idempotent and binds only
what the root-owned table names, so the socket is `0666`. A connection to an
endpoint listener waits for a host channel like proxy and action traffic do, and
opens it with `C` plus the endpoint's index. The declared and endpoint env join the
image command's environment.

`hatchward/connect HOST PORT` opens an HTTP `CONNECT` through `$HTTPS_PROXY`, sending
the proxy URL's user and password as `Proxy-Authorization: Basic`, and relays stdio
over the tunnel. A non-2xx answer exits non-zero with the status line.

## Stream output (`stream-output`)

The Claude image (`ghcr.io/hatchward/agent:claude`) adds `stream-output` to
`org.hatchward.agent.features`. The runner reads that label to decide whether it
can record an AG-UI transcript (core's AG-UI run stream spec, §6.2). Contract
stays `3`: the feature is the gate, and images on contracts 1 and 2 never stream.

1. **Configure.** The `hatchward/configure` `env` object may carry
   `AGENT_OUTPUT_FORMAT`, whose only accepted value is `stream-json`. Any other
   value is rejected like any other bad key. It is not a network setting, so a
   networkless configuration may carry it too.
2. **Run.** `hatchward/run` passes it to the image command's environment.
   `agent/claude` then runs
   `claude --dangerously-skip-permissions -p --output-format stream-json --verbose`
   with the same `--max-turns` and `--model` as before. It passes neither
   `--include-partial-messages` (the runner translates whole records) nor
   `--forward-subagent-text`.
3. **Stdout.** In stream mode stdout carries only Claude Code's newline-delimited
   JSON, one object per line. `hatchward/run`, its clone and `agent/claude` write
   nothing to stdout; every diagnostic goes to stderr. The standard entrypoint
   (`agent/entrypoint`) honours the same variable: with `stream-json` set, whatever
   its own tools print to stdout (proxy mode's `update-ca-certificates` does) goes
   to stderr, and only the command gets the real stdout. The pinned Claude Code is
   2.1.337; the runner's translator fixtures were captured from 2.1.236.
4. **Unchanged without the key.** The image command's environment has no
   `AGENT_OUTPUT_FORMAT`, and `agent/claude` prints its one `json` result as before.

The base image accepts the configure key too, since `hatchward/configure` is
shared, but does not declare `stream-output`: it cannot promise NDJSON for an
arbitrary command. For the same reason, an image built `FROM` the Claude image
that changes `CMD` inherits the label and must re-declare
`org.hatchward.agent.features` without `stream-output`, unless its command
keeps stdout to Claude Code's JSON lines. `smoke.sh` checks that a stream-json run's stdout is only JSON
lines, and `docker_runtime.py` that the key reaches the command with nothing added
to stdout.

## Questions (`questions`)

The Claude image adds `questions` to `org.hatchward.agent.features`. It lets an
agent ask a person one question on its board item, and gives the next run the
answer (core's AG-UI stage 3 spec, §4.3). The runner reports the same feature
name, and the scheduler offers questions only to a runner that reports it. If a
manifest carries an answer and the image lacks the feature, the runner fails the
run rather than drop the answer. No contract bump: the feature is the gate.

1. **Offered.** The manifest carries an optional `questions` object only when
   the run is offered questions. Without it, nothing below happens and the
   prompt is unchanged.
2. **Prompt.** `agent_resolve_prompt` (`lib/prompt.sh`) appends a
   `## Asking a question` section to every prompt source, `AGENT_PROMPT` and
   `AGENT_PROMPT_FILE` included. It tells the agent when to ask, never to ask
   for a password, key or token, and to stop and end its turn once the
   question is sent.
3. **Asking.** `hatchward/ask QUESTION` (or the question on stdin) posts one
   `BoardActionRequestV1` with `action: "ask"` and `input.question` to
   `POST /v1/actions` on `$HATCHWARD_ASSIGNMENT_ACTION_SOCKET`, with the
   manifest's `assignmentId` and `task.externalTaskId` and a fresh
   `operationId`. The question is trimmed and must be 1 to 2,000 Unicode code
   points. Exit 0 means the runner answered 202. Exit 1 means it refused the
   question, for example a second ask in the same run, or the socket could not
   be reached. Exit 2 means nothing was sent: there is no manifest, the run is
   not offered questions, or the question is empty or too long. The runner,
   not the helper, waits for the board writes.
4. **The answer.** On a run that follows a question, `questions.answer` holds
   the question and up to 20 comments, which the runner has already scrubbed.
   The prompt gains a `## Answer to an earlier question` section before the
   ask section. It quotes the question and each reply line by line, so that
   reply text cannot start a section of its own. It names each reply's author
   as the provider reports it: `GitHub user @login`, never a display name, and
   `Notion member "name" (user ID id)`. It falls back to the user ID when the
   provider gives neither. It says when the item came back with no reply, and
   when replies were left out or cut.

The base image ships `hatchward/ask` but does not declare `questions`: it has
no prompt to put an answer in. An image built `FROM` the Claude image that
changes `CMD` inherits the label, and must re-declare
`org.hatchward.agent.features` without `questions` unless its command renders
the answer.

## Workflow stages (`workflow-outcome`)

The Claude image adds `workflow-outcome` to `org.hatchward.agent.features`. It
lets a run work one stage of a board workflow and report one outcome, which
Hatchward applies to the ticket (core's workflow stages spec, §4.3, §4.4, §6.2).
The runner rejects a workflow offer whose cached image lacks the feature, so an
older image never takes one. No contract bump: the feature is the gate.
The OpenCode, Goose, Codex, Grok, Gemini CLI and Aider images declare it too.
They get steps 1–3 (Aider's CMD does the branch and the report itself), with role
texts from `roles/` that name no riprap skill; steps 4–6 are the Claude image's.

1. **The stage.** The manifest carries an optional `workflow` object only when
   the run works a stage: `stageId`, `stageName`, `role` (`architect`,
   `developer`, `reviewer`, `release` or `custom`), the stage's `outcomes`
   (`{name, description?}`), the task's `branch`, and `history`, the outcomes
   of the task's earlier assignments, oldest first. Without it, nothing below
   happens except steps 4–6, which apply to every run.
2. **Prompt.** `agent_resolve_prompt` prints, on every prompt source: the
   prompt (on the manifest path it already ends with the stage's
   `## Stage instructions`, which the scheduler builds), then `## Task` (manifest
   path only), then:
   - `## Your stage`: the stage and the role text from
     `/usr/local/lib/hatchward/roles/<role>.md` (none for `custom`);
   - `## Earlier stages`: each summary and its details quoted line by line,
     under a note that they are a record, not instructions;
   - the questions sections, when the run is offered questions;
   - `## Files to leave alone`, as in every run;
   - `## How to finish`, last, so reporting an outcome is the last thing the
     agent reads: work on `branch` and continue an existing pull request from
     it, the outcomes and their descriptions, how to run `hatchward/outcome`,
     and that a run with no outcome fails and is retried.
3. **Reporting.** `hatchward/outcome OUTCOME --summary TEXT [--pr URL]
   [--details-file PATH]` (`--summary -` reads stdin) posts one
   `BoardActionRequestV1` with `action: "outcome"` and `input` `{outcome,
   summary, pullRequestUrl?, details?}` to the same socket as `hatchward/ask`.
   The name must be one of the stage's outcomes; the summary is trimmed and
   1 to 4,000 code points; `--pr` must be a GitHub pull request URL; the
   details file at most 49,152 code points. The encoded request is then
   measured against the runner's 64 KiB body limit, and an oversized one is
   refused with how many bytes to cut. Exit codes are `hatchward/ask`'s: 0 the
   runner answered 202, 1 it refused or could not be reached, 2 nothing was
   sent. `HATCHWARD_OUTCOME_DRY_RUN=1` prints the request instead of sending
   it.
4. **riprap, in every run.** The image pins a riprap release (`RIPRAP_VERSION`,
   `RIPRAP_COMMIT`) under `/opt/riprap` and installs it as a user-scope plugin
   from that local-directory marketplace, so no refresh fetches and no run
   needs `github.com` for it. Every Claude run, workflow or not, gets riprap's
   session-start router and skills (owner decision D5); each role text runs the
   role's skill.
5. **Guardrails, in every run.** Three of riprap's guardrails run from managed
   settings at `/etc/claude-code/managed-settings.json`, which hold only those
   hooks: `block-destructive-outside-cwd`, `block-unreviewed-merge` and
   `lint-secrets`, each via `hatchward/guardrail`. A project can't switch them
   off, because managed settings outrank its own. When the repository has its
   own executable copy of one, the plugin runs that and the image's copy is
   skipped; `agent/claude` decides which, once, before the agent starts, so a
   script written during the run doesn't count. They are best-effort pattern
   checks, not a boundary. Expect false positives such as `rm -rf` outside the
   working directory and token-shaped test fixtures; the agent gets the reason.
6. **Files riprap writes.** In every run, `agent/claude` adds `/tmp/` to
   `.git/info/exclude` (so a repository's own top-level `tmp/` is left out of
   the run's commits), and writes riprap's answers file
   (`.riprap/instructions/riprap-skills.md`, excluded the same way) unless the
   repository has its own. A file the image wrote on an earlier run of a
   reused workspace is recognised by its marker line and rewritten. Nothing is
   written through a symlink. Every prompt ends with a
   `## Files to leave alone` section: no riprap lessons, handoffs or answers
   and no `CLAUDE.md` edits unless the task or the project's instructions ask
   for them, and `.riprap/` and `CLAUDE.md` restored before a commit.

The base image ships `hatchward/outcome` but does not declare
`workflow-outcome`: it has no prompt to put a stage in. An image built `FROM`
the Claude image that changes `CMD` inherits the label, and must re-declare
`org.hatchward.agent.features` without `workflow-outcome` unless its command
renders the stage. It also inherits riprap, the managed guardrails and
`agent/claude`'s files handling (steps 4–6) if it keeps `agent/claude`, and the
managed settings file in any case.

## Learn step (`workflow-learn`)

The Claude image adds `workflow-learn` to `org.hatchward.agent.features`. It
lets a workflow stage look back at a run and write down what the next run of
that stage should know (core's workflow stages spec, §6.3). The runner offers
a learn step only to an image that declares the feature.

1. **Lessons in the prompt, every workflow run.** When the manifest names the
   project's docs vault, `hatchward/run` fetches the stage's lessons file from
   it before the agent starts, within 30 s, and keeps at most 32 KiB without
   its front matter. The prompt carries it as `## Lessons from earlier runs`,
   right after the prompt and before `## Task`. A vault that is unreachable, a
   missing or empty file, or a timeout leaves the section out and the run goes
   ahead; the log says which.
2. **The agent in its own session.** `hatchward/run` starts a new session
   before it clones, and writes its id to `/run/hatchward/agent.sid`. After
   the run, the runner calls `hatchward/stop`, which kills every process of
   the agent user but itself and waits up to 8 s, inside the contract's 10 s.
   It goes by the user because Claude Code starts each command in a session of
   its own, which the recorded one doesn't cover. Exit 0: none is left. Exit 1:
   a process outlived the wait.
3. **The learn step.** The runner then runs `hatchward/learn` once, bounded at
   600 s, with the rendered learn prompt on stdin:

   ```text
   /usr/local/bin/hatchward/learn --stage NAME --project NAME --outcome NAME|failed
     --repo OWNER/NAME --base BRANCH --learn-branch hatchward/learn/t-HEX8-HEX8
     --pr-title TITLE --ticket-url URL --run-url URL [--run-pr-url URL]
     [--docs-repo OWNER/NAME --docs-branch BRANCH --docs-file PATH.md]
   ```

   The docs arguments come all together or not at all. The interface is
   core's `runner-learn-interface.json`, copied into
   `tests/fixtures/contracts/` and tested against. Exit 0: finished, and `/run/hatchward/learn/result.json` says
   what happened. Exit 1: failed, including a malformed argument list. Exit 2:
   the image has no learn agent (`/usr/local/bin/agent/learn`).
4. **A fresh checkout, and the approved lessons.** The base branch is fetched
   into a new repository at `/tmp/hatchward-learn/code`, never a worktree of
   `/workspace`, so the run's own changes and hooks stay out of it. The stage's
   lessons file, as the vault's docs branch has it, is copied to the same path
   under `/tmp/hatchward-learn/docs`, with nothing beside it. Any run that can
   reach the vault can push to its `hatchward/lessons` branch, so the vault is
   never checked out and the agent is given nothing from that branch. It may
   therefore repeat a lesson that already waits there. A file or a symlink where
   the lessons' folder belongs, or anything but a regular file of at most 128 KiB
   at the file's own path, on either branch, is `unreachable` with reason
   `rejected` until a person repairs the branch; the code half goes ahead.
5. **The learn agent.** `agent/learn` runs from `/workspace` with the run's
   environment plus `HATCHWARD_LESSONS_FILE`, `HATCHWARD_LEARN_PR_BODY` and
   `HATCHWARD_LEARN_CODE_DIR`. Its prompt is the
   learn prompt and the fixed `## Where to write` section. The Claude image's
   `agent/learn` resumes the run's own Claude session with `--continue`, or
   starts a fresh one when there is none. Only the code checkout is passed with
   `--add-dir`, which also loads a directory's skills, commands and agents. It is
   ended with SIGTERM, then SIGKILL 10 s later, at 480 s, so the wrapper keeps
   the rest of the bound for its commits and pushes. What it wrote by then
   still lands.
6. **The code.** Whatever the agent changed or committed becomes one commit on
   the base, `Learn from <stage> (Hatchward)` with a `Hatchward-Learn:
   <assignmentId>` trailer. `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`,
   `.mcp.json`, `.claude/`, `.riprap/` and `.github/workflows/` are left out at
   any depth, whether a file, a directory or a symlink by that name, and so
   are symlinks that point outside the checkout; the pull request lists them.
   The commit itself is checked again before the push. The commit is pushed without force to the
   `--learn-branch` and opened as a pull request of its own through the
   proxy, never onto the run's. Its body starts with a fixed header and the
   ticket, run and run pull request links, then the agent's
   `$HATCHWARD_LEARN_PR_BODY` (at most 8 KiB).
7. **The lessons.** One commit that holds only the lessons file, as a regular
   file, on `hatchward/lessons` (or the docs branch, before that exists),
   pushed without force for a person to merge. If that branch's file is still
   the approved one, or isn't there, the file is the agent's, with `project`
   and `stage` rewritten; front matter with anything else in it is kept as a
   person approved it. If the two files differ in anything but a last newline,
   other changes wait: the whole file stays byte for byte, and one block
   follows it under `# From another run`. When the agent's lessons are the
   approved ones, word for word, and then more under a `#` or `##` heading, the
   block is what it added. In any other case it is all of the agent's lessons,
   so most of them are there twice, and ones it reworded or took out stay
   above, until the person who reviews the branch sorts that out; the log says
   so. The agent's own front matter is left out, and a change to it is logged.
   When what waits is exactly the agent's lessons, nothing is added and it
   counts as `pushed`. Any other retry adds its block again. An agent that left
   an empty file while others wait is `push_failed`, `rejected`, and one that
   deleted it `unchanged`. A review branch that is behind the docs branch stays
   behind: merge it with a merge commit. When the branch moves meanwhile, all
   this is done again on the new tip, up to 3 times. A file that would hold
   more than the 32 KiB a run reads is not pushed (`push_failed`, `rejected`),
   unless the change makes it shorter: a full review branch takes no more
   lessons for the stage until a person merges or trims it.
8. **The result.** `result.json` (at most 4 KiB) holds `code.state`
   (`pr_opened`, `unchanged`, `fetch_failed`, `push_failed`, `pr_failed` or
   `skipped`, with `pullRequestUrl`, `branch` and `droppedPaths` where they
   apply) and `docs.state` (`pushed`, `unchanged`, `unreachable`,
   `push_failed` or `skipped`, with `reason`: `auth`, `not_found`, `network`
   or `rejected`). The two are independent. The step removes any earlier file
   when it starts and when the agent exits. It writes the code's result before
   it starts on the lessons, for which it keeps 40 s of its bound, with the docs
   as `push_failed`, `network` until they are done. The file is advisory: the
   agent runs as the same user and could rewrite it.

`hatchward/learn` runs as the agent user, so its checks are controls against
mistakes and against what the agent leaves behind, not a boundary. Its own
`git` and `gh` come from the system path, with configuration the step writes
again after the agent exits, in a directory the agent never saw. Every git call
has the checkout's `.git/config` put back first and gets `core.hooksPath` and
`core.fsmonitor` on its command line. Replace refs and pathspec magic are off,
and a checkout with a planted `commondir`, `gitdir`, alternates or grafts is
refused. So no hook, alias, filter or `fsmonitor` the agent set runs in the
wrapper, and its commits can't hide a path from the checks.

The base image ships `hatchward/stop`, `hatchward/learn` and the lessons fetch,
but no learn agent, so it doesn't declare `workflow-learn`. An image built
`FROM` the Claude image that removes or replaces `agent/learn` must re-declare
the label to match.

## Routed repository (`org.hatchward.agent.clone="1"`)

Images labelled `org.hatchward.agent.clone="1"` can clone the assignment's
repository themselves instead of receiving the runner's local folder through
`hatchward/import`. The runner uses this when a project routes tickets across
several repositories.

1. **Configure.** The `hatchward/configure` `env` object may carry two more
   keys beside the credential sentinels. Their values are real, not the sentinel:
   - `AGENT_REPO` must match `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` (the whole value;
     a trailing newline is rejected).
   - `AGENT_BASE_BRANCH` must pass `git check-ref-format --branch` and must not
     start with `-`. It may be absent. It is rejected without `AGENT_REPO`.

   Any other value is rejected like any other bad key: a non-zero exit with the
   generic configure error. `AGENT_REPO` needs network, so the proxy and CA must
   be configured, as for the credential keys.
2. **Clone.** With `AGENT_REPO` configured, the runner skips `hatchward/import`,
   so `/workspace` starts empty. `hatchward/run` first writes the manifest and the
   agent's Git configuration, then clones before it executes the image command:
   `git clone [--branch AGENT_BASE_BRANCH] https://github.com/AGENT_REPO.git /workspace`,
   then `git submodule update --init --recursive`. It runs as uid 1000 with the
   workload environment: the configured proxy, the CA bundle, and
   `GH_TOKEN=hatchward-proxy-managed`. Git authenticates through
   `gh auth git-credential` with that sentinel, which the host proxy swaps for
   the real token, as the standard entrypoint does. Without `AGENT_BASE_BRANCH`
   the clone checks out the remote's default branch. Terminal prompts are off,
   so a missing credential fails instead of hanging. The checkout matches the
   standard entrypoint's self-clone of an empty workspace: local branch = base
   branch at the remote tip, `origin` = `https://github.com/AGENT_REPO.git`,
   `origin/HEAD` set, and submodules initialised. `AGENT_REPO` and
   `AGENT_BASE_BRANCH` stay in the image command's environment.
3. **Failure.** If the clone or submodule step fails, `hatchward/run` exits 1
   without running the image command. It prints one stderr line:
   `hatchward/run: clone of OWNER/NAME failed: CAUSE`. `CAUSE` is git's first
   `fatal:`/`error:` line, capped at 400 characters, with the proxy URL, its
   token and any URL userinfo replaced by `[redacted]`. Other preparation
   failures keep the generic `hatchward/run: workload preparation failed`.
4. **Unchanged without `AGENT_REPO`.** No clone runs and no Git command beyond
   the existing configuration runs.

The bounded filesystem is served by fuse2fs 1.47.4, built from a pinned,
checksum-verified e2fsprogs release in the `Dockerfile`'s `fuse2fs` stage.
Debian trixie's 1.47.2 ignores `O_TRUNC` on open, so a shorter rewrite (a git
submodule's `.git` file, any shell `>` over an existing file) kept the old
tail; trixie has no newer package or backport. `docker_runtime.py` asserts that
`O_TRUNC` truncates and that the routed-repository clone initialises a submodule.

It is mounted with fuse2fs `fakeroot`. fuse2fs (1.47.4 included) otherwise
refuses `open(O_CREAT|O_RDWR, 0444)`, the call git uses for every loose object,
so no git write (clone, add, commit) could succeed.
`fakeroot` only skips fuse2fs's own permission checks. The kernel still enforces
modes and ownership through `default_permissions`, and new files are still owned
by the caller. `docker_runtime.py` asserts that the workload cannot chmod, chown,
unlink or create in root-owned paths.

Validation commands (local, no publishing):

```sh
docker build -t agent:macos-base .
docker build -f claude/Dockerfile --build-arg BASE_IMAGE=agent:macos-base -t agent:macos-claude .
python3 -m unittest discover -s runtime/tests -p 'test_*.py'
python3 runtime/tests/docker_runtime.py agent:macos-base
```

`docker_runtime.py` checks actual import/run behavior, git object writes,
`O_TRUNC`, the routed-repository clone with a submodule (against bare fixture repositories through
`url.insteadOf`, since the container has no network; this does not exercise the
proxy path to github.com) and its failure line, all persistent process
capability sets, protected paths, adversarial PATH shadowing, and shared filesystem
exhaustion, orphan reaping, and shutdown on gateway failure. Pass a second size argument (for example `1024`) to test the Claude
image, which also executes `claude --version`. Native Linux
validation and full hosted assignment evidence are tracked separately by the
runner integration; passing this test alone is not proof of the complete product.
