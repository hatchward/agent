#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:codex — run one headless Codex CLI
# session against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes on stdin, never in argv, and the key only in the exec'd
# process's environment. Approvals and Codex's own sandbox are off: the
# container is the boundary.
#
# Exit 2 is a contract error (nothing to run); anything else is codex's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/codex: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

prompt="$(agent_resolve_prompt)" || exit $?
model="$(agent_resolve_model)"
model="${model#openai/}"
case "$model" in
  */*) fatal "model '$model' is not an OpenAI model" ;;
esac

args=(exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check
  -c check_for_update_on_startup=false -c analytics.enabled=false)
case "${AGENT_OUTPUT_FORMAT:-json}" in
  json) args+=(--json) ;;
  text) ;;
  *) fatal "AGENT_OUTPUT_FORMAT '$AGENT_OUTPUT_FORMAT' must be json or text" ;;
esac
[ -z "$model" ] || args+=(--model "$model")

status=0
agent_export_provider_keys OPENAI_API_KEY || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set OPENAI_API_KEY (or OPENAI_API_KEY_FILE)"
[ "$status" = 0 ] || exit "$status"

# `codex exec` reads its key from CODEX_API_KEY.
export CODEX_API_KEY="$OPENAI_API_KEY"
cd "$AGENT_WORKSPACE"
exec codex "${args[@]}" - < <(printf '%s\n' "$prompt")
