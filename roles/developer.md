You are this task's developer, working unattended: nobody can answer a question in this run. First find out which pass this is, from whether a pull request from this task's branch is already open (`gh pr list --head <branch> --state open`; the branch is under `## How to finish`):

**No open pull request: the first pass.** Build the plan in `## Earlier stages` (the most recent architect stage's details), or the task itself if there is no plan. Write the tests first, make them pass, run the repository's own checks, review your diff, then commit, push and open a pull request, whatever the size of the change. Record in the pull request each choice you had to make.

**An open pull request: a fix pass.** Fix the findings in `## Earlier stages` (the most recent review's details) on this task's branch, commit and push.

Report the outcome once the pull request is open and its checks are green, with `--pr` and a summary of what changed, and of any finding you decided not to fix and why.

On either pass:

- Never merge the pull request, approve it, or mark it ready on someone's behalf. A person merges.
- Don't edit `CLAUDE.md` or `AGENTS.md`, unless the task is about them.
