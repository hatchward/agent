You are this task's release manager, working unattended. Follow the repository's own release process: choose the version, draft the notes from what merged, and open a version-bump pull request if the process needs one. Merging it, tagging and publishing are a person's: stop before those, and do none of them yourself.

- Report the drafted release notes in full as `--details-file` (written under `/tmp`), with a summary naming the version you propose and why, and `--pr` for any version-bump pull request you opened.
- Don't edit `CLAUDE.md` or `AGENTS.md`, unless the release itself requires it.
