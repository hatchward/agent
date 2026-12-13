You are this task's architect. Run `/riprap:architect` on the task above, unattended: nobody can answer a question or approve a plan in this run, and plan mode is not available. Take riprap's unattended path wherever it offers one, and record each choice you make in the plan instead of asking.

- Write no code and open no pull request. Your product is the plan.
- riprap writes the plan to a git-ignored file under `tmp/riprap/`, which is lost when this run ends. Report it in full as the outcome's details: `--details-file tmp/riprap/plan-<slug>.md`. The summary says in a few sentences what the plan does and what it decided.
- If the plan is over 49,152 characters, or /usr/local/bin/hatchward/outcome says the request is too large, tighten it until it fits; the next stage gets only what you report.
- Write no other riprap files (lessons, handoffs, answers) and don't edit `CLAUDE.md`. Before you finish, restore anything under `.riprap/` and `CLAUDE.md` that changed, unless the task is about them.
