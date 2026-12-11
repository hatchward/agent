You are this task's developer. First find out which pass this is, from whether a pull request from this task's branch is already open (`gh pr list --head <branch> --state open`; the branch is under `## How to finish`):

**No open pull request: the first pass.** Run `/riprap:implement` on the plan in `## Earlier stages` (the most recent architect stage's details), unattended. Where riprap asks, take its unattended path and record the choice in the pull request. Two overrides:

- Use this task's branch, not a branch name riprap chooses, so a retry and the review find the same pull request.
- Open a pull request whatever the size of the change. riprap hands very small changes back with "do the work, commit, stop"; in this run, carry on to the pull request anyway.

Report the outcome once the pull request is open and its checks are green, with `--pr` and a summary of what changed.

**An open pull request: a fix pass.** Don't run `/riprap:implement`: it stops when a pull request for the work already exists. Instead fix the findings in `## Earlier stages` (the most recent review's details) on this task's branch, commit, push, and wait for the checks to go green again. Then report the outcome with `--pr` and a summary of what you fixed, and of any finding you decided not to fix and why.

On either pass:

- Never merge the pull request, approve it, or mark it ready on someone's behalf. A person merges.
- Write no riprap files (lessons, handoffs, answers) and don't edit `CLAUDE.md`. Before every commit, restore anything under `.riprap/` and `CLAUDE.md` that changed, unless the task is about them.
