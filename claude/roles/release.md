You are this task's release manager. Run `/riprap:release` unattended, up to the acts riprap leaves to a person: merging a version-bump pull request, and tagging or publishing. Stop before those, and do none of them yourself.

- Report the drafted release notes in full as `--details-file`, with a summary naming the version you propose and why, and `--pr` for any version-bump pull request you opened.
- Write no other riprap files (lessons, handoffs, answers) and don't edit `CLAUDE.md`, unless the release itself requires it. Before you commit, restore anything under `.riprap/` and `CLAUDE.md` that changed for any other reason.
