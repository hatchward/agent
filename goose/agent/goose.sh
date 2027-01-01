#!/usr/bin/env bash
# Default CMD of ghcr.io/hatchward/agent:goose — run one headless Goose session
# against the project directory and exit with its status.
#
# agent/entrypoint has already applied the firewall, provisioned the workspace,
# staged secrets as files and dropped privileges: this runs as the agent user.
# The prompt goes on stdin, never in argv, and the provider keys only in the
# exec'd process's environment. GOOSE_MODE=auto approves tool calls: the
# container is the boundary.
#
# Exit 2 is a contract error (nothing to run); anything else is goose's own.
set -euo pipefail

AGENT_LIB_DIR="${AGENT_LIB_DIR:-/usr/local/lib/hatchward}"
AGENT_WORKSPACE="${AGENT_WORKSPACE:-/workspace}"
# shellcheck source=../../lib/prompt.sh
# shellcheck disable=SC1091 # resolved at runtime from AGENT_LIB_DIR
. "$AGENT_LIB_DIR/prompt.sh"

fatal() { echo "agent/goose: $*" >&2; exit 2; }

agent_require_firewall || exit $?

if [ -z "$(find "$AGENT_WORKSPACE" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
  fatal "/workspace is empty — pre-clone the workspace or set AGENT_REPO"
fi

prompt="$(agent_resolve_prompt)" || exit $?

# Goose takes the provider apart from the model. With GOOSE_PROVIDER set the
# model name is passed whole; without it, the model is provider/model, split at
# the first slash.
model="$(agent_resolve_model)"
model="${model:-${GOOSE_MODEL:-}}"
provider="${GOOSE_PROVIDER:-}"
if [ -z "$provider" ]; then
  case "$model" in
    ?*/?*) provider="${model%%/*}"; model="${model#*/}" ;;
    *) fatal "no provider — set AGENT_MODEL to provider/model, or set GOOSE_PROVIDER and a model" ;;
  esac
fi
[ -n "$model" ] || fatal "no model — set AGENT_MODEL or GOOSE_MODEL"

format="${AGENT_OUTPUT_FORMAT:-json}"
case "$format" in
  json|text|stream-json) ;;
  *) fatal "AGENT_OUTPUT_FORMAT '$format' must be json, stream-json or text" ;;
esac

status=0
agent_export_provider_keys || status=$?
[ "$status" != 1 ] ||
  fatal "no model credential — set ANTHROPIC_API_KEY, OPENAI_API_KEY or OPENROUTER_API_KEY (or their _FILE forms)"
[ "$status" = 0 ] || exit "$status"

export GOOSE_MODE=auto
exec goose run -i - --no-session -q --output-format "$format" \
  --max-turns "${AGENT_MAX_TURNS:-200}" --provider "$provider" --model "$model" \
  < <(printf '%s\n' "$prompt")
