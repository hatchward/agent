#!/usr/bin/env bash
# hatchward-outcome OUTCOME --summary TEXT [--pr URL] [--details-file PATH]
# — report the one outcome of this run's workflow stage (core's workflow
# stages spec §4.3, §6.2). `--summary -` reads the summary from stdin.
#
# The agent runs this. It sends one `outcome` action, a BoardActionRequestV1,
# to the runner's action socket: POST /v1/actions over the Unix socket named
# by HATCHWARD_ASSIGNMENT_ACTION_SOCKET, the same socket hatchward-ask uses.
# The runner scrubs the strings and forwards them. The scheduler records the
# outcome and, when the run ends, moves the board item where the stage says.
#
# The run must work a workflow stage: the manifest carries `workflow` only
# then, and its `outcomes` list the names this stage accepts. One outcome per
# run: the scheduler accepts an identical repeat and refuses a different one.
#
# The runner refuses a request body over 64 KiB. The fields' own limits don't
# guarantee that: 49,152 characters of details can take four bytes each. So
# the encoded request is measured before sending, and an oversized one is
# refused with the number of bytes to cut.
#
# HATCHWARD_OUTCOME_DRY_RUN=1 checks everything and prints the request
# instead of sending it.
#
# Exit 0: the runner accepted the outcome (202). The agent should stop.
# Exit 1: the runner refused it, or the socket could not be reached.
# Exit 2: a contract error, such as a usage error, no manifest, no workflow,
#         a name the stage doesn't offer, or a field or request over its
#         limit. Nothing is sent.
set -euo pipefail

AGENT_RUN_DIR="${AGENT_RUN_DIR:-/run/hatchward}"
manifest="$AGENT_RUN_DIR/manifest.json"
socket="${HATCHWARD_ASSIGNMENT_ACTION_SOCKET:-$AGENT_RUN_DIR/actions.sock}"
MAX_SUMMARY=4000
MAX_DETAILS=49152
MAX_REQUEST=65536
# The contract's patterns (core's integrations.schema.json, outcomeActionInput).
NAME_PATTERN='^[a-z][a-z0-9_]{0,39}$'
PR_PATTERN='^https://[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]/[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}/pull/[1-9][0-9]{0,9}$'
USAGE="usage: hatchward-outcome <outcome> --summary <text> [--pr <url>] [--details-file <path>]"

fatal() { echo "hatchward-outcome: $*" >&2; exit 2; }
usage() { fatal "$1"$'\n'"$USAGE"; }

name="" summary="" summary_set=0 pr="" details_file="" details_set=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --summary | --pr | --details-file)
      [ "$#" -ge 2 ] || usage "$1 needs a value"
      case "$1" in
        --summary) summary="$2" summary_set=1 ;;
        --pr) pr="$2" ;;
        --details-file) details_file="$2" details_set=1 ;;
      esac
      shift 2
      ;;
    -*) usage "unknown option $1" ;;
    *)
      [ -z "$name" ] || usage "give one outcome, not $name and $1"
      name="$1"
      shift
      ;;
  esac
done
[ -n "$name" ] || usage "name the outcome"
[ "$summary_set" = 1 ] || usage "--summary is required"

# User data never goes on jq's command line: Linux caps one argument at 128 KiB,
# and valid details can be larger than that once encoded. It goes through files.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
if [ "$summary" = "-" ]; then
  cat > "$work/summary"
else
  printf '%s' "$summary" > "$work/summary"
fi

[ -s "$manifest" ] || fatal "no execution manifest at $manifest"
jq -e '.workflow | objects' "$manifest" >/dev/null 2>&1 ||
  fatal "this run works no workflow stage; there is no outcome to report"

# jq's `$` also matches before a final newline, so a newline is refused first.
case "$name" in *$'\n'*) fatal "\"$name\" is not an outcome name" ;; esac
jq -en --arg n "$name" --arg p "$NAME_PATTERN" '$n | test($p)' >/dev/null ||
  fatal "\"$name\" is not an outcome name"
if ! jq -e --arg n "$name" 'any(.workflow.outcomes[]?; .name == $n)' "$manifest" >/dev/null; then
  fatal "$name is not one of this stage's outcomes: $(jq -r '[.workflow.outcomes[]?.name] | join(", ")' "$manifest")"
fi

# jq counts Unicode code points, as the contract's limits do. --rawfile, not
# -R: jq -R reads in 8 KiB chunks and replaces a multibyte character split
# across two chunks with U+FFFD, corrupting the text.
jq -n --rawfile s "$work/summary" '$s | gsub("^\\s+|\\s+$"; "")' > "$work/summary.json"
length="$(jq -r 'length' "$work/summary.json")"
[ "$length" -gt 0 ] || fatal "the summary is empty"
[ "$length" -le "$MAX_SUMMARY" ] ||
  fatal "the summary is $length characters; the limit is $MAX_SUMMARY"

if [ -n "$pr" ]; then
  pr_error="--pr must be a pull request URL, https://github.com/<owner>/<repo>/pull/<number>"
  case "$pr" in *$'\n'*) fatal "$pr_error" ;; esac
  jq -en --arg u "$pr" --arg p "$PR_PATTERN" '$u | test($p)' >/dev/null || fatal "$pr_error"
fi

details_args=(--argjson d null)
if [ "$details_set" = 1 ]; then
  [ -f "$details_file" ] && [ -r "$details_file" ] ||
    fatal "cannot read the details file $details_file"
  length="$(jq -n --rawfile d "$details_file" '$d | length')"
  [ "$length" -le "$MAX_DETAILS" ] ||
    fatal "the details are $length characters; the limit is $MAX_DETAILS"
  details_args=(--rawfile d "$details_file")
fi

operation_id="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen | tr '[:upper:]' '[:lower:]')"
# -j: no trailing newline, so the file is the body exactly as sent.
jq -j -c \
  --arg op "$operation_id" --arg n "$name" --arg pr "$pr" \
  --slurpfile s "$work/summary.json" "${details_args[@]}" '{
  contractVersion: "1",
  operationId: $op,
  assignmentId: .assignmentId,
  externalTaskId: .task.externalTaskId,
  action: "outcome",
  input: ({ outcome: $n, summary: $s[0] }
    + (if $pr == "" then {} else { pullRequestUrl: $pr } end)
    + (if $d == null then {} else { details: $d } end))
}' "$manifest" > "$work/request"
jq -e '(.assignmentId | strings) and (.externalTaskId | strings)' "$work/request" >/dev/null ||
  fatal "the manifest has no assignmentId or task.externalTaskId"

# This is the size the runner measures.
size="$(wc -c < "$work/request" | tr -d ' ')"
if [ "$size" -gt "$MAX_REQUEST" ]; then
  fatal "the encoded request is $size bytes; the runner accepts at most $MAX_REQUEST. Cut at least $((size - MAX_REQUEST)) bytes from the details or the summary and run it again. Nothing was sent."
fi

if [ "${HATCHWARD_OUTCOME_DRY_RUN:-0}" = "1" ]; then
  cat "$work/request"
  printf '\n'
  exit 0
fi

[ -S "$socket" ] || fatal "no action socket at $socket"

body="$work/reply"
status="$(curl -sS --unix-socket "$socket" --max-time 30 \
  -o "$body" -w '%{http_code}' \
  -H 'Content-Type: application/json' --data-binary @"$work/request" \
  http://actions/v1/actions)" || {
  echo "hatchward-outcome: could not reach the action socket; the outcome was not reported. Run the same command again." >&2
  exit 1
}

if [ "$status" != "202" ]; then
  reason="$(head -c 200 "$body" | tr -d '\r' | tr '\n' ' ' | sed 's/ *$//')"
  echo "hatchward-outcome: the runner refused the outcome (HTTP $status${reason:+: $reason}). Reporting the same outcome again is safe; a different one is refused once one is recorded." >&2
  exit 1
fi

echo "Outcome reported: $name. Hatchward moves the board item when this run ends. Stop now: make no more changes and end your turn."
