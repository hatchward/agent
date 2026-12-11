#!/usr/bin/env bash
# hatchward-guardrail NAME — run one of riprap's guardrail hooks from the
# image (core's workflow stages spec §6.2). Called by Claude Code from the
# image's managed settings, /etc/claude-code/managed-settings.json, with the
# hook payload on stdin.
#
# The riprap plugin wires its guardrails through run-payload-hook, which runs
# the repository's own copy under bin/hooks/riprap/claude/ and does nothing
# when there is none. So in a repository that never ran /riprap:install, the
# merge gate would do nothing. The image ships three of the scripts, with the
# libraries they source, and this runs the image's copy:
#
#   block-destructive-outside-cwd, block-unreviewed-merge, lint-secrets
#
# When the repository has its own executable copy, the plugin already runs
# it, so this exits 0 and the hook runs once. Which copies the repository has
# is decided by agent-claude before the agent starts, in
# HATCHWARD_GUARDRAILS_REPO_OWNED (space-separated names), not here: a script
# the agent writes during the run must not switch the image's copy off.
# Unset, the image's copy always runs; running a guardrail twice is harmless.
#
# The hook's exit code and stderr reach Claude Code unaltered (exec): a
# guardrail blocks with exit 2. An unknown name exits 1, which Claude Code
# reports without blocking: a mistake here must not refuse every tool call.
set -euo pipefail

hooks_dir="${HATCHWARD_GUARDRAIL_DIR:-/usr/local/lib/hatchward/riprap-hooks}"
name="${1:-}"
case "$name" in
  block-destructive-outside-cwd | block-unreviewed-merge | lint-secrets) ;;
  *)
    echo "hatchward-guardrail: unknown guardrail \"$name\"" >&2
    exit 1
    ;;
esac
shift

case " ${HATCHWARD_GUARDRAILS_REPO_OWNED:-} " in
  *" $name "*) exit 0 ;;
esac

exec "$hooks_dir/claude/$name.sh" "$@"
