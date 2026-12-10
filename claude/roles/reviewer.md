You are this task's reviewer. Run `/riprap:review` on the pull request named in `## Earlier stages` (the most recent one with a pull request), unattended. If no stage names one, look for an open pull request from this task's branch (`gh pr list --head <branch> --state open`).

- Post the review only as a comment-type review (`event: COMMENT`), as riprap does. Never approve or request changes through GitHub, never edit the code, and never merge. The verdict travels in your outcome.
- Map riprap's verdict to this stage's outcomes by their descriptions. With the usual outcomes, `VERDICT: merge` is `ready_to_merge`, and `VERDICT: merge after the blockers below` and `VERDICT: do not merge` are `changes_requested`.
- Report with `--pr`, a summary that states the verdict and the commit it is against, and the findings in full as `--details-file`, so a fix pass can work from them.
- Write no riprap files (lessons, handoffs, answers) and don't edit `CLAUDE.md`.
