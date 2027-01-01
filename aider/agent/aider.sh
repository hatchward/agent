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

outcome_name=.hatchward-outcome
[ "$workflow" = 0 ] || export AGENT_FINISH_FILE="$outcome_name"
prompt="$(agent_resolve_prompt)" || exit $?

status=0
agent_export_provider_keys || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set ANTHROPIC_API_KEY, OPENAI_API_KEY or OPENROUTER_API_KEY (or their _FILE forms)"
[ "$status" = 0 ] || exit "$status"

cd "$AGENT_WORKSPACE"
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
  rm -f "$outcome_name"
fi
start="$(git rev-parse --verify --quiet HEAD || true)"

exclude="$(git rev-parse --git-path info/exclude 2>/dev/null || true)"
if [ -n "$exclude" ]; then
  mkdir -p "$(dirname "$exclude")"
  printf '.aider*\n' >> "$exclude"
fi

args=(--message-file "$tmp/prompt" --yes-always --no-check-update --no-show-release-notes
  --analytics-disable --no-show-model-warnings --no-gitignore --no-suggest-shell-commands
  --no-detect-urls --no-pretty
  --input-history-file "$tmp/input-history" --chat-history-file "$tmp/chat-history")
[ "$workflow" = 0 ] || args+=(--no-auto-commits --no-dirty-commits)
[ -z "$model" ] || args+=(--model "$model")

status=0
aider "${args[@]}" < /dev/null 2>&1 | tee "$tmp/log" || status=$?
# Aider exits 0 when the provider refuses the call.
if [ "$status" = 0 ] && grep -qE '^litellm\.[A-Za-z]+Error' "$tmp/log"; then
  echo "agent/aider: the model provider returned an error" >&2
  status=1
fi
[ "$status" = 0 ] || exit "$status"
[ "$workflow" = 1 ] || exit 0

[ -f "$outcome_name" ] && [ ! -L "$outcome_name" ] || failed "Aider wrote no outcome to $outcome_name"
# shellcheck disable=SC2016 # the backquote is a literal character to delete
outcome="$(head -n 1 "$outcome_name" | tr -d '[:space:]`')"
summary="$(tail -n +2 "$outcome_name" | head -c 4000)"
rm -f "$outcome_name"
jq -e --arg name "$outcome" 'any(.workflow.outcomes[]; .name == $name)' "$manifest" >/dev/null 2>&1 ||
  failed "'$outcome' is not an outcome of this stage"
[ -n "${summary//[[:space:]]/}" ] || summary="Aider reported $outcome."

git add --all
if ! git diff --cached --quiet; then
  stage="$(jq -r '.workflow.stageName | gsub("[\\r\\n\\t]+"; " ")' "$manifest")"
  git commit --quiet -m "$stage: changes by Aider"
fi

open_pr() { gh pr list --head "$branch" --state open --json url --jq '.[0].url // empty'; }

url=""
if [ "$(git rev-parse --verify --quiet HEAD || true)" != "$start" ]; then
  git push --quiet origin "HEAD:refs/heads/$branch" || failed "could not push $branch"
  url="$(open_pr)" || failed "could not list pull requests"
  [ -n "$url" ] || url="$(gh pr create --head "$branch" --title "$(git log -1 --format=%s)" --body "$summary")" ||
    failed "could not open a pull request"
else
  url="$(open_pr 2>/dev/null || true)"
fi

report=("$outcome" --summary "$summary")
[ -z "$url" ] || report+=(--pr "$url")
"${AGENT_OUTCOME_BIN:-/usr/local/bin/hatchward/outcome}" "${report[@]}" || failed "could not report the outcome"
