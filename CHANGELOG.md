# Changelog

All notable changes to the agent images are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows
[Semantic Versioning](https://semver.org/). Each entry is condensed from that version's
`.github/releases/<tag>.md`, which the publish job turns into the GitHub release.

## [Unreleased]

## [0.12.0]

### Added
- `ghcr.io/hatchward/agent:opencode` (OpenCode 2.7.0) and `:goose` (Goose 1.64.0), each
  with a headless CMD that takes `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or
  `OPENROUTER_API_KEY`. Both declare `workflow-outcome`, with role texts that need no
  riprap.
- `:codex` (Codex CLI 0.180.0), `:grok` (Grok CLI 1.0.122), `:gemini` (Gemini CLI
  0.74.1) and `:aider` (Aider 0.86.2), each with a headless CMD and
  `workflow-outcome`. Aider runs no commands of its own, so its CMD pushes the
  branch, opens the pull request and reports the outcome.

### Security
- Learn: nothing on the vault's `hatchward/lessons` branch, which any run can write and nobody
  has approved, reaches the learn agent any more. It gets the approved lessons file alone, and
  the vault is never checked out or passed to Claude Code as a directory.

### Fixed
- Learn: a file or symlink in the wrong place in the vault no longer stops the code pull
  request, writes outside the vault, or reports `unchanged`.
- Learn: while other lessons wait for review, the file stays as it is and a run's new lessons
  follow in a block of their own, so two runs that learn at once keep both. A contested push
  is retried whatever the vault's repository is called.
- Learn: a slow code half leaves time for the lessons, and its result is written first. A
  `result.json` from before the step is removed.
- Learn: lessons past the 32 KiB a run reads are `push_failed`, not `pushed`.
- Learn: a symlink that leaves the checkout through another symlink is left out.
- `hatchward/stop` and `hatchward/learn` also end commands the agent left in sessions of their own.

## [0.11.0]

### Changed
- **Breaking:** every command is in `/usr/local/bin/agent/` or `/usr/local/bin/hatchward/`,
  off `PATH`, with nothing left at the old names. The image contract is 4. These images
  need a hatchward runner v0.20.0 or later, and that runner needs these images.
- `## How to finish` is the last section of the prompt.
- The agent runs in its own session, which `/usr/local/bin/hatchward/stop` ends.

### Added
- The learn step, `/usr/local/bin/hatchward/learn`, declared as `workflow-learn` on the
  Claude image. hatchward v0.20.0 doesn't use it yet.
- A stage's lessons file is quoted in the prompt as `## Lessons from earlier runs`.

## [0.10.0]

### Added
- The Claude image declares `workflow-outcome` in `org.hatchward.agent.features`,
  for core's workflow stages. A new `hatchward-outcome` helper in the base image
  posts one `outcome` action to the runner's action socket, checking the
  encoded request against the runner's 64 KiB limit and saying how much to cut.
  When the manifest carries `workflow`, `agent-claude`'s prompt gains
  `## Your stage` (with the role's text), `## Earlier stages` (earlier outcomes,
  quoted as data) and `## How to finish`. Contract stays 3.

### Changed
- Every Claude run now has riprap 0.14.1, installed as a user-scope Claude Code
  plugin from a local marketplace (nothing is fetched at run time): its
  session-start router and its skills are active whether or not the run works
  a workflow stage.
- Every Claude run now runs three of riprap's guardrails
  (`block-destructive-outside-cwd`, `block-unreviewed-merge`, `lint-secrets`)
  from managed settings, which a project can't override, unless the repository
  has its own copy of one. They can refuse what earlier runs allowed: a
  `gh pr merge` they can't verify, reading `.env`, or `rm -rf` outside the
  working directory. Images built `FROM` the Claude image inherit them.
- Every Claude run's prompt ends with a `## Files to leave alone` section, and
  `agent-claude` adds `/tmp/` to `.git/info/exclude` (a repository's own
  top-level `tmp/` is left out of the run's commits) and writes riprap's
  answers file, git-excluded, when the repository has none, so riprap's files
  and `CLAUDE.md` edits stay out of the run's commits.

## [0.9.0]

### Added
- The Claude image declares `questions` in `org.hatchward.agent.features`, for
  AG-UI stage 3's board questions. A new `hatchward-ask` helper in the base image
  posts one `ask` action to the runner's action socket. When the manifest carries
  `questions`, `agent-claude`'s prompt explains how to ask and that the agent
  must stop once it has. A `questions.answer` from an earlier run is quoted with
  each reply attributed to its GitHub login or Notion member. Without
  `questions` in the manifest nothing changes. Contract stays 3.

## [0.8.1]

### Fixed
- The Claude image pins Claude Code 2.1.337 (was 2.1.236). The API now rejects
  2.1.236 for current models, so every run on `claude-v0.8.0` failed. Contract
  stays 3.

## [0.8.0]

### Added
- The Claude image declares `stream-output` in `org.hatchward.agent.features`, and
  `hatchward-configure` accepts `AGENT_OUTPUT_FORMAT=stream-json` (no other value) in
  its `env`. `agent-claude` then runs Claude Code with `--output-format stream-json
  --verbose`, so stdout is only newline-delimited JSON, for the runner's AG-UI
  transcripts. With `AGENT_OUTPUT_FORMAT=stream-json`, the standard entrypoint
  also sends its own tools' stdout (proxy mode's `update-ca-certificates`) to stderr.
  Without the key nothing changes. Contract stays 3.

## [0.7.0]

### Added
- `hatchward-configure` accepts `declaredEnv`: declared-secret env names whose values
  are per-secret sentinels (`hatchward-secret-<secret name>`, unique per entry; the env
  name is chosen independently), refusing reserved names.
- Companion endpoints: `hatchward-configure` accepts `endpoints` (Unix or loopback
  TCP listeners, with runner-generated env values), writes `endpoints.json`, socket
  links and an SSH configuration pinned to host keys into `/run/hatchward`, and waits
  for the gateway's new `reload.sock` to bind them. Endpoint traffic opens a host
  channel of the new kind `C` plus an index byte.
- `openssh-client` and `hatchward-connect`, an HTTP `CONNECT` helper for
  `ProxyCommand` through `$HTTPS_PROXY`.
- Contract-3 images clone a routed repository: `AGENT_REPO` and `AGENT_BASE_BRANCH` in
  the configure `env` make `hatchward-run` clone it, with submodules, before the image
  command. Label `org.hatchward.agent.clone="1"`.
- Labels `org.hatchward.agent.features="declared-env,endpoints,ssh-client"` and
  `org.hatchward.agent.slots="48"`.

### Changed
- The gateway accepts up to 48 host helper slots (was 16). A runner never keeps more
  helpers than the slots label, so older runners' pools of 16 are unaffected.
- fuse2fs is built from e2fsprogs 1.47.4, so `O_TRUNC` truncates; trixie's 1.47.2 left
  stale bytes on overwrite.
- The bounded filesystem mounts with fuse2fs `fakeroot`, so git can write objects.
- Additive; configuration without the new keys behaves as in 0.6.0. Contract stays 3.

## [0.6.0]

### Added
- `AGENT_FIREWALL_REFRESH` (default `60`, `0` disables): a root-owned
  `agent-firewall-refresh` loop re-resolves the allowlisted hostnames for the life of
  the run and appends rules for new public addresses. It fixes intermittent timeouts to
  GitHub hosts whose DNS rotates through addresses outside GitHub's published ranges.
  Additive only, with the same non-public filter as at boot, and capped by
  `AGENT_FIREWALL_RULE_CAP` (default `2048`). GitHub's ranges are re-fetched every ten
  ticks with the stored ETag. Off in proxy mode.
- `agent-egress-check` (run as root): reports whether every address the allowlist
  resolves to right now is covered by a rule.
- Boot logs the address count from each allowlist source and the meta fetch outcome;
  `AGENT_VERBOSE=1` adds each resolved address.

### Changed
- `allow-ranges.d/github` snapshot refreshed from `api.github.com/meta`.
- Additive; no contract change. With `AGENT_FIREWALL_REFRESH=0` the firewall behaves as
  in 0.5.0.

## [0.5.0]

### Added
- `AGENT_SETUP` / `AGENT_SETUP_TIMEOUT`: run a project-declared setup command (such as
  `bin/setup`) after provisioning, as the agent, with no staged-secret variables in its
  environment. Failure or timeout exits `3`. Unset, the boot is unchanged. Additive; no
  contract change.

## [0.4.0]

### Changed
- Images move to `ghcr.io/hatchward/agent`; the source label, package name, and
  docs follow the repository's move to the hatchward organization. No contract change.

## [0.3.0]

### Added
- Portable image contract 3 for native macOS runners using Docker Desktop:
  bounded Docker exec transport for model proxy and assignment actions, fixed-size
  ext4/FUSE storage, and capability-free workloads with host-held credentials.
- Private control-socket enforcement, immutable privileged helper paths, runtime
  daemon supervision, and actual Docker isolation/concurrency/cleanup tests.

### Changed
- Contract-3 execution requires a matching runner and explicit image trust.
  Workspace, home, temporary files, and runtime state share the assignment disk
  ceiling; the Claude image needs at least 1 GiB plus repository/build capacity.

## [0.2.0] - unreleased

### Added
- Image contract 2: proxy mode. `AGENT_PROXY_URL` (+ `AGENT_CA_FILE`) routes every
  client — `git`, `gh`, the agent CLI, `mise`, `npm`, Node's `fetch` — through a
  runner-owned MITM proxy instead of the domain allowlist: the firewall drops to a
  single ACCEPT for the proxy address and rejects Docker's embedded DNS resolver
  outright, `agent-entrypoint` trusts the proxy's CA and exports the client env vars
  every provisioning step and the final command need, and `lib/prompt.sh` gains
  `agent_require_proxy_or_secret`, which accepts the runner's credential sentinel only
  when the firewall's own proxy-mode marker proves a real lockdown is in effect.
  `allow-domains.d/*` and `allow-ranges.d/*` are inert in this mode.
- `smoke.sh` case 9: a host-side MITM fake proxy exercises the full sentinel-to-header
  path for both the Anthropic API-key and OAuth-token sentinels, `gh`, `git`, `mise` and
  Node's `fetch`, alongside the proxy-mode firewall's DNS and IP-literal canaries.

## [0.1.0] - unreleased

### Added
- `ghcr.io/influpert/agent:base`: Debian trixie (digest-pinned), git + git-lfs, gh, jq,
  tini, mise, a uid-1000 `agent` user, the default-DROP egress firewall with a composable
  hostname allowlist and shipped GitHub ranges, secret staging as agent-owned files, two
  workspace provisioning modes, and a `setpriv` privilege drop to an empty capability set.
- `ghcr.io/influpert/agent:claude`: Claude Code 2.1.236 and the `agent-claude` CMD that runs
  one headless session with the prompt on stdin and the credential only in its process.
- `smoke.sh`, the fake-driven test suite, `ci.yml` (check, build + smoke, publish on `v*`
  tags) and `bin/release`.
