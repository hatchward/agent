#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:opencode — run one headless OpenCode
# session against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes on stdin, never in argv, and the provider keys only in the
# exec'd process's environment. --auto approves permission requests: the
# container is the boundary.
#
# Exit 2 is a contract error (nothing to run); anything else is opencode's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/opencode: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

prompt="$(agent_resolve_prompt)" || exit $?
model="$(agent_resolve_model)"
case "$model" in
  ''|?*/?*) ;;
  *) fatal "model '$model' must be provider/model, e.g. anthropic/<model>" ;;
esac

case "${AGENT_OUTPUT_FORMAT:-json}" in
  json) format=json ;;
  text) format=default ;;
  *) fatal "AGENT_OUTPUT_FORMAT '$AGENT_OUTPUT_FORMAT' must be json or text" ;;
esac

status=0
agent_export_provider_keys || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set ANTHROPIC_API_KEY, OPENAI_API_KEY or OPENROUTER_API_KEY (or their _FILE forms)"
[ "$status" = 0 ] || exit "$status"

args=(run --standalone --auto --format "$format")
[ -z "$model" ] || args+=(--model "$model")

exec opencode "${args[@]}" < <(printf '%s\n' "$prompt")
