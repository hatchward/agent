#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:grok — run one headless Grok CLI
# session against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes in a private file, never in argv, and the key only in the
# exec'd process's environment. --yolo approves tool calls: the container is
# the boundary.
#
# Exit 2 is a contract error (nothing to run); anything else is grok's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/grok: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

prompt="$(agent_resolve_prompt)" || exit $?
model="$(agent_resolve_model)"
model="${model#xai/}"
case "$model" in
  */*) fatal "model '$model' is not an xAI model" ;;
esac

case "${AGENT_OUTPUT_FORMAT:-json}" in
  json) format=json ;;
  stream-json) format=streaming-json ;;
  text) format=plain ;;
  *) fatal "AGENT_OUTPUT_FORMAT '$AGENT_OUTPUT_FORMAT' must be json, stream-json or text" ;;
esac

status=0
agent_export_provider_keys XAI_API_KEY || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set XAI_API_KEY (or XAI_API_KEY_FILE)"
[ "$status" = 0 ] || exit "$status"

prompt_file="$(mktemp)"
printf '%s\n' "$prompt" > "$prompt_file"
args=(--prompt-file "$prompt_file" --yolo --no-auto-update --output-format "$format"
  --max-turns "${AGENT_MAX_TURNS:-200}")
[ -z "$model" ] || args+=(--model "$model")
cd "$AGENT_WORKSPACE"
exec grok "${args[@]}" < /dev/null
