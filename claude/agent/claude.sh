#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:claude — run one headless Claude Code
# session against /workspace and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# It resolves the prompt, model and credential through lib/prompt.sh (env,
# *_FILE, or the runner's manifest), pre-trusts the workspace so the repo's
# .claude/settings.json hooks fire in a run with no trust dialog, and execs
# claude with the prompt on stdin — never in argv — and the credential only in
# the exec'd process's environment.
#
# Exit 2 is a contract error (nothing to run); anything else is claude's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent-claude: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

# riprap's answers (workflow stages spec §6.2). riprap reads its answers only
# from the repository; without them it decides unattended and writes them to
# .riprap/instructions/riprap-skills.md, which would land in the pull request.
# So when the repository has no answers file, write one and exclude it through
# .git/info/exclude, which is local and never committed; and always exclude
# tmp/, where riprap keeps plans and handoffs. A repository's own answers file
# is never touched, and nothing is written through a symlink.
riprap_exclude() {
  local exclude="$1" entry="$2"
  grep -qxF -- "$entry" "$exclude" 2>/dev/null && return 0
  # A file without a final newline would otherwise run two entries together.
  [ ! -s "$exclude" ] || [ -z "$(tail -c 1 "$exclude")" ] || printf '\n' >> "$exclude"
  printf '%s\n' "$entry" >> "$exclude"
}
RIPRAP_ANSWERS_MARKER="Written by the Hatchward agent image for this run"
write_riprap_answers() {
  local ws="$AGENT_WORKSPACE" answers=".riprap/instructions/riprap-skills.md"
  local exclude base head branch branch_line plans_line manifest path
  exclude="$(git -C "$ws" rev-parse --git-path info/exclude 2>/dev/null)" || return 0
  case "$exclude" in /*) ;; *) exclude="$ws/$exclude" ;; esac
  [ ! -L "$exclude" ] || return 0
  mkdir -p "$(dirname "$exclude")"
  riprap_exclude "$exclude" "/tmp/"

  # A file the image wrote on an earlier run of a reused workspace is the
  # image's, and is rewritten: it may name another task's branch. Any other
  # file is the repository's own.
  if [ -e "$ws/$answers" ] && ! grep -qF "$RIPRAP_ANSWERS_MARKER" "$ws/$answers" 2>/dev/null; then
    return 0
  fi
  for path in "$ws/.riprap" "$ws/.riprap/instructions" "$ws/$answers"; do
    [ ! -L "$path" ] || return 0
  done

  manifest="$(agent_manifest_file)"
  branch=""
  if [ -s "$manifest" ]; then
    branch="$(jq -r '.workflow.branch // empty' "$manifest" 2>/dev/null || true)"
  fi
  # Only a plain branch name reaches the file: it is the scheduler's
  # hatchward/t-<hex> in practice, and nothing here vouches for anything else.
  if ! grep -Eqx '[A-Za-z0-9][A-Za-z0-9._/-]{0,254}' <<<"$branch" ||
    ! git check-ref-format --branch "$branch" >/dev/null 2>&1; then
    branch=""
  fi

  base="${AGENT_BASE_BRANCH:-}"
  if [ -z "$base" ]; then
    base="$(git -C "$ws" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    base="${base#origin/}"
  fi
  if [ -z "$base" ]; then
    # The checked-out branch, unless it is the task's own workflow branch: a
    # pre-cloned workspace may already be on it, and it is never the base.
    head="$(git -C "$ws" symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
    [ -z "$head" ] || [ "$head" = "$branch" ] || base="$head"
  fi
  [ -n "$base" ] || base="main"

  plans_line="- Where plans land: in the task itself"
  branch_line="- Branch naming: the repository's own convention, from the branches of its merged pull requests"
  if [ -n "$branch" ]; then
    plans_line="- Where plans land: in the task — the prompt's \`## Earlier stages\` section"
    branch_line="- Branch naming: \`$branch\` exactly — this task's workflow branch, for every stage and retry"
  fi

  mkdir -p "$ws/.riprap/instructions"
  cat > "$ws/$answers" <<EOF
# riprap skill answers

$RIPRAP_ANSWERS_MARKER and excluded from git:
the repository has no answers file of its own. Don't edit it.

## riprap:implement

- Base branch: \`$base\`
- Isolation: the current checkout — the run's container is the isolation
$plans_line
$branch_line
- Stack commands: the repository's own, from its README, CI workflows and package manifests

## riprap:architect

- Where plans land: \`tmp/riprap/plan-<slug>.md\`
- Tracker: none — the file is the record
- Design surface: none
- Base branch: \`$base\`

## riprap:review

- Base branch: \`$base\`
- Forge: \`gh\`, authenticated
- Where a review lands: a pull request comment
- Extra blast-radius paths: none
EOF
  riprap_exclude "$exclude" "/$answers"
}
# Not a reason to fail the run: without the file riprap still works, and the
# prompt's files section keeps its writes out of the commit.
write_riprap_answers || echo "agent-claude: could not write riprap's answers file; continuing without it" >&2

# The guardrails the repository runs itself (workflow stages spec §6.2):
# hatchward/guardrail skips the image's copy of these, because the riprap
# plugin runs the repository's. Decided once, here, before the agent starts,
# so a script the agent writes during the run can't switch one off: the agent
# can't change the environment claude and its hooks inherit.
guardrails_owned=""
for name in block-destructive-outside-cwd block-unreviewed-merge lint-secrets; do
  [ ! -x "${CLAUDE_PROJECT_DIR:-$AGENT_WORKSPACE}/bin/hooks/riprap/claude/$name.sh" ] ||
    guardrails_owned="$guardrails_owned $name"
done
export HATCHWARD_GUARDRAILS_REPO_OWNED="${guardrails_owned# }"

prompt="$(agent_resolve_prompt)" || exit $?
model="$(agent_resolve_model)"

# The credential is exported here, for the exec'd claude only: this shell is
# replaced by exec, so no other process ever inherits it.
if value="$(agent_resolve_secret ANTHROPIC_API_KEY)"; then
  export ANTHROPIC_API_KEY="$value"
elif value="$(agent_resolve_secret CLAUDE_CODE_OAUTH_TOKEN)"; then
  export CLAUDE_CODE_OAUTH_TOKEN="$value"
else
  fatal "no model credential — set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (or their _FILE forms)"
fi
unset value

# Pre-trust the project. Claude Code ignores an untrusted folder's
# .claude/settings.json, and a headless -p run has no dialog to accept it in.
# Only the two trust keys are written; nothing else about the project changes.
project_dir="${CLAUDE_PROJECT_DIR:-$AGENT_WORKSPACE}"
trust_file="$HOME/.claude.json"
[ -s "$trust_file" ] || echo '{}' > "$trust_file"
tmp="$(mktemp)"
if ! jq --arg dir "$project_dir" \
  '.projects[$dir].hasTrustDialogAccepted = true | .projects[$dir].hasCompletedProjectOnboarding = true' \
  "$trust_file" > "$tmp"; then
  fatal "could not write the workspace trust entry to $trust_file"
fi
mv "$tmp" "$trust_file"

format="${AGENT_OUTPUT_FORMAT:-json}"
args=(--dangerously-skip-permissions -p --output-format "$format")
[ "$format" != "stream-json" ] || args+=(--verbose)
args+=(--max-turns "${AGENT_MAX_TURNS:-200}")
[ -z "$model" ] || args+=(--model "$model")

exec claude "${args[@]}" < <(printf '%s\n' "$prompt")
