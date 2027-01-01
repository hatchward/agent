#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:gemini — run one headless Gemini CLI
# session against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes on stdin, never in argv, and the key only in the exec'd
# process's environment. Yolo mode approves tool calls: the container is the
# boundary.
#
# Exit 2 is a contract error (nothing to run); anything else is gemini's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/gemini: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

prompt="$(agent_resolve_prompt)" || exit $?
model="$(agent_resolve_model)"
model="${model#google/}"
model="${model#gemini/}"
case "$model" in
  */*) fatal "model '$model' is not a Gemini model" ;;
esac

format="${AGENT_OUTPUT_FORMAT:-json}"
case "$format" in
  json|text|stream-json) ;;
  *) fatal "AGENT_OUTPUT_FORMAT '$format' must be json, stream-json or text" ;;
esac

status=0
agent_export_provider_keys GEMINI_API_KEY || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set GEMINI_API_KEY (or GEMINI_API_KEY_FILE)"
[ "$status" = 0 ] || exit "$status"

# Headless mode refuses a folder nobody trusted; this one is the run's own.
export GEMINI_CLI_TRUST_WORKSPACE=true
args=(--approval-mode=yolo --output-format "$format")
[ -z "$model" ] || args+=(--model "$model")
cd "$AGENT_WORKSPACE"
exec gemini "${args[@]}" < <(printf '%s\n' "$prompt")
