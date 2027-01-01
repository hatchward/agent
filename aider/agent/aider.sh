#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:aider — run one headless Aider session
# against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes in a private file, never in argv, and the provider keys only
# in Aider's environment.
#
# Aider edits files and runs no commands of its own accord, so on a workflow
# stage this script does what the other harnesses' agents do themselves: it
# takes the stage's branch, and afterwards commits, pushes, opens the pull
# request and reports the outcome Aider wrote to a file.
#
# Exit 2 is a contract error (nothing to run); 1 is a failed run.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/aider: $*" >&2; exit 2; }
failed() { echo "agent/aider: $*" >&2; exit 1; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

model="$(agent_resolve_model)"
manifest="$(agent_manifest_file)"
workflow=0
if [ -s "$manifest" ] && jq -e '.workflow | objects' "$manifest" >/dev/null 2>&1; then
  workflow=1
fi

# Aider cannot read a pull request, run what it reviews or hand a plan on, so an
# outcome from it on those stages would be a guess.
if [ "$workflow" = 1 ]; then
  role="$(jq -r '.workflow.role // "custom"' "$manifest")"
  case "$role" in
    developer | custom) ;;
    *) fatal "Aider works developer and custom stages, not $role" ;;
  esac
fi

outcome_name=.hatchward-outcome
[ "$workflow" = 0 ] || export AGENT_FINISH_FILE="$outcome_name"
prompt="$(agent_resolve_prompt)" || exit $?

status=0
agent_export_provider_keys || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set ANTHROPIC_API_KEY, OPENAI_API_KEY or OPENROUTER_API_KEY (or their _FILE forms)"
[ "$status" = 0 ] || exit "$status"

# The entrypoint starts in AGENT_WORKDIR's subproject; stay there.
case "$PWD/" in
  "$AGENT_WORKSPACE"/*) ;;
  *) cd "$AGENT_WORKSPACE" ;;
esac
tmp="$(mktemp -d)"
printf '%s\n' "$prompt" > "$tmp/prompt"

branch=""
if [ "$workflow" = 1 ]; then
  branch="$(jq -r '.workflow.branch // empty' "$manifest")"
  git check-ref-format --branch "$branch" >/dev/null 2>&1 || fatal "the workflow stage names no usable branch"
  # A later stage, or a retry, continues the task's branch.
  if git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
    git fetch --quiet origin "$branch"
    git checkout --quiet -B "$branch" FETCH_HEAD
  else
    git checkout --quiet -B "$branch"
  fi
fi

exclude="$(git rev-parse --git-path info/exclude 2>/dev/null || true)"
if [ -n "$exclude" ]; then
  mkdir -p "$(dirname "$exclude")"
  printf '\n.aider*\n/tmp/\n' >> "$exclude"
fi

# What was untracked before Aider ran (a provided workspace's .env, setup
# output) is not this run's work and is never committed.
root="$AGENT_WORKSPACE"
keep=()
if [ "$workflow" = 1 ]; then
  root="$(git rev-parse --show-toplevel)"
  [ -n "$root" ] || root="$AGENT_WORKSPACE"
  rm -f "$root/$outcome_name"
  while IFS= read -r -d '' path; do
    keep+=(":(top,exclude,literal)$path")
  done < <(git ls-files --others --exclude-standard --full-name -z -- :/)
fi
start="$(git rev-parse --verify --quiet HEAD || true)"

args=(--message-file "$tmp/prompt" --yes-always --no-check-update --no-show-release-notes
  --analytics-disable --no-show-model-warnings --no-gitignore --no-suggest-shell-commands
  --no-detect-urls --no-pretty
  --input-history-file "$tmp/input-history" --chat-history-file "$tmp/chat-history")
[ "$workflow" = 0 ] || args+=(--no-auto-commits --no-dirty-commits)
[ -z "$model" ] || args+=(--model "$model")

status=0
aider "${args[@]}" < /dev/null 2>&1 | tee "$tmp/log" || status=$?
# Aider exits 0 when the provider refuses the call. A workflow run is judged by
# its outcome file below, so an error Aider retried past discards no work.
if [ "$status" = 0 ] && [ "$workflow" = 0 ] && grep -qE '^litellm\.[A-Za-z]+Error' "$tmp/log" &&
  [ "$(git rev-parse --verify --quiet HEAD || true)" = "$start" ]; then
  echo "agent/aider: the model provider returned an error" >&2
  status=1
fi
[ "$status" = 0 ] || exit "$status"
[ "$workflow" = 1 ] || exit 0

file="$root/$outcome_name"
[ -f "$file" ] && [ ! -L "$file" ] || failed "Aider wrote no outcome to $outcome_name"
# shellcheck disable=SC2016 # the backquote is a literal character to delete
outcome="$(head -n 1 "$file" | tr -d '[:space:]`')"
summary="$(tail -n +2 "$file" | head -c 4000)"
rm -f "$file"
jq -e --arg name "$outcome" 'any(.workflow.outcomes[]; .name == $name)' "$manifest" >/dev/null 2>&1 ||
  failed "'$outcome' is not an outcome of this stage"
[ -n "${summary//[[:space:]]/}" ] || summary="Aider reported $outcome."

git add --all -- :/ ${keep[@]+"${keep[@]}"}
if ! git diff --cached --quiet; then
  stage="$(jq -r '.workflow.stageName | gsub("[\\r\\n\\t]+"; " ")' "$manifest")"
  git commit --quiet -m "$stage: changes by Aider"
fi

# The base the task branch is for; unset means the repository's default.
base="${AGENT_BASE_BRANCH:-}"
[ -n "$base" ] || base="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD | sed 's|^origin/||')" || base=""

url="$(gh pr list --head "$branch" --state open --json url --jq '.[0].url // empty')" ||
  failed "could not list pull requests"
moved=0
[ "$(git rev-parse --verify --quiet HEAD || true)" = "$start" ] || moved=1
# Commits beyond the base need a pull request, whether this run made them or an
# earlier one whose pull request never opened.
ahead="$moved"
if [ -z "$url" ] && [ -n "$base" ] && git fetch --quiet origin "$base"; then
  ahead=0
  [ "$(git rev-list --count FETCH_HEAD..HEAD)" = 0 ] || ahead=1
fi

if [ "$moved" = 1 ] || { [ -z "$url" ] && [ "$ahead" = 1 ]; }; then
  git push --quiet origin "HEAD:refs/heads/$branch" || failed "could not push $branch"
fi
if [ -z "$url" ] && [ "$ahead" = 1 ]; then
  url="$(gh pr create --head "$branch" ${base:+--base "$base"} --title "$(git log -1 --format=%s)" --body "$summary")" ||
    failed "could not open a pull request"
fi

report=("$outcome" --summary "$summary")
[ -z "$url" ] || report+=(--pr "$url")
"${AGENT_OUTCOME_BIN:-/usr/local/bin/hatchward/outcome}" "${report[@]}" || failed "could not report the outcome"
