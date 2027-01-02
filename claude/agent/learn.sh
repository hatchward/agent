#!/usr/bin/env bash
# agent/learn — the Claude image's learn agent (core's workflow stages spec
# §6.3). hatchward/learn runs it from /workspace, after hatchward/stop ended
# the run's agent, with the learn prompt on stdin: the project's learn prompt,
# then the fixed `## Where to write`. hatchward/learn owns the checkouts, the
# commits and the pushes; this only runs Claude Code.
#
# It resumes the run's own session (--continue from the workspace), so the
# agent looks back at what it actually did. When the run left no session, it
# starts a fresh one. It adds none of the run's platform sections: the outcome
# is reported already, and the learn step has no board actions. --add-dir
# names the code checkout alone: Claude Code loads skills, commands and agents
# from a directory it is given, and the lessons are a file to edit, no more.
#
# Exit 2 is a contract error (nothing to run); anything else is claude's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/learn: $*" >&2; exit 2; }

agent_require_firewall || exit $?

prompt="$(cat)"
[ -n "$prompt" ] || fatal "no prompt on stdin"
model="$(agent_resolve_model)"

if value="$(agent_resolve_secret ANTHROPIC_API_KEY)"; then
  export ANTHROPIC_API_KEY="$value"
elif value="$(agent_resolve_secret CLAUDE_CODE_OAUTH_TOKEN)"; then
  export CLAUDE_CODE_OAUTH_TOKEN="$value"
else
  fatal "no model credential — set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (or their _FILE forms)"
fi
unset value

format="${AGENT_OUTPUT_FORMAT:-json}"
args=(--dangerously-skip-permissions -p --output-format "$format")
[ "$format" != "stream-json" ] || args+=(--verbose)
args+=(--max-turns "${AGENT_MAX_TURNS:-200}")
[ -z "$model" ] || args+=(--model "$model")

# Claude Code keeps a project's sessions in ~/.claude/projects/<the project's
# path, each non-alphanumeric character a dash>/. The run's agent worked in
# the workspace, so its conversation is the latest one there.
project_dir="${CLAUDE_PROJECT_DIR:-$AGENT_WORKSPACE}"
sessions="$HOME/.claude/projects/$(printf '%s' "$project_dir" | tr -c 'A-Za-z0-9' '-')"
if [ -n "$(find "$sessions" -maxdepth 1 -name '*.jsonl' -print -quit 2>/dev/null)" ]; then
  args+=(--continue)
else
  echo "agent/learn: the run left no session; starting a fresh one" >&2
fi
code="${HATCHWARD_LEARN_CODE_DIR:-}"
[ -z "$code" ] || [ ! -d "$code" ] || args+=(--add-dir "$code")

cd "$project_dir"
exec claude "${args[@]}" < <(printf '%s\n' "$prompt")
