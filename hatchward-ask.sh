#!/usr/bin/env bash
# hatchward-ask QUESTION... — ask a person one question on the run's board item
# (core's AG-UI stage 3 spec §4.1, §4.3). With no arguments, the question is
# read from stdin.
#
# The agent runs this. It sends one `ask` action, a BoardActionRequestV1, to
# the runner's action socket: POST /v1/actions over the Unix socket named by
# HATCHWARD_ASSIGNMENT_ACTION_SOCKET. The runner scrubs the question and
# forwards it. The scheduler posts it as a comment, moves the item to the
# board's "needs input" state, and a later run gets the answer in its manifest.
# The runner, not this helper, waits for those board writes.
#
# The run must be offered questions: the manifest carries `questions` only
# then. One question per run; the scheduler refuses a second.
#
# Exit 0: the runner accepted the question (202). The agent should stop.
# Exit 1: the runner refused it, or the socket could not be reached.
# Exit 2: a contract error, such as no manifest, questions not offered, or a
#         question that is empty or longer than 2,000 characters. Nothing is sent.
set -euo pipefail

AGENT_RUN_DIR="${AGENT_RUN_DIR:-/run/hatchward}"
manifest="$AGENT_RUN_DIR/manifest.json"
socket="${HATCHWARD_ASSIGNMENT_ACTION_SOCKET:-$AGENT_RUN_DIR/actions.sock}"
MAX_QUESTION=2000

fatal() { echo "hatchward-ask: $*" >&2; exit 2; }

if [ "$#" -gt 0 ]; then
  question="$*"
else
  [ ! -t 0 ] || fatal "usage: hatchward-ask QUESTION (or the question on stdin)"
  question="$(cat)"
fi

[ -s "$manifest" ] || fatal "no execution manifest at $manifest"
jq -e '.questions | objects' "$manifest" >/dev/null 2>&1 ||
  fatal "this run is not offered questions; carry on without asking"

# jq counts Unicode code points, as the contract's 2,000 limit does.
length="$(jq -rn --arg q "$question" '$q | gsub("^\\s+|\\s+$"; "") | length')"
[ "$length" -gt 0 ] || fatal "the question is empty"
[ "$length" -le "$MAX_QUESTION" ] ||
  fatal "the question is $length characters; the limit is $MAX_QUESTION"

[ -S "$socket" ] || fatal "no action socket at $socket"

operation_id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen | tr '[:upper:]' '[:lower:]')"
request="$(jq -c --arg op "$operation_id" --arg q "$question" '{
  contractVersion: "1",
  operationId: $op,
  assignmentId: .assignmentId,
  externalTaskId: .task.externalTaskId,
  action: "ask",
  input: { question: ($q | gsub("^\\s+|\\s+$"; "")) }
}' "$manifest")"
jq -e '(.assignmentId | strings) and (.externalTaskId | strings)' <<<"$request" >/dev/null ||
  fatal "the manifest has no assignmentId or task.externalTaskId"

body="$(mktemp)"
trap 'rm -f "$body"' EXIT
status="$(curl -sS --unix-socket "$socket" --max-time 30 \
  -o "$body" -w '%{http_code}' \
  -H 'Content-Type: application/json' --data-binary @- \
  http://actions/v1/actions <<<"$request")" || {
  echo "hatchward-ask: could not reach the action socket; the question was not asked" >&2
  exit 1
}

if [ "$status" != "202" ]; then
  reason="$(head -c 200 "$body" | tr -d '\r' | tr '\n' ' ' | sed 's/ *$//')"
  echo "hatchward-ask: the runner refused the question (HTTP $status${reason:+: $reason}). A run can ask only once. Carry on without asking." >&2
  exit 1
fi

echo "Question sent. Hatchward posts it on the board item and moves the item to wait for an answer. Stop now: make no more changes and end your turn. A later run continues with the answer."
