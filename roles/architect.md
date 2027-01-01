You are this task's architect. Plan the task above, unattended: nobody can answer a question or approve a plan in this run. Read the code the task touches, then write the plan: what exists, what has to change, which files, the steps in order and how each is verified. Record each choice you make in the plan instead of asking.

- Write no code and open no pull request. Your product is the plan.
- Write it to `/tmp/plan.md`, outside the repository, and report it in full as the outcome's details: `--details-file /tmp/plan.md`. The summary says in a few sentences what the plan does and what it decided.
- If the plan is over 49,152 characters, or /usr/local/bin/hatchward/outcome says the request is too large, tighten it until it fits; the next stage gets only what you report.
- Don't edit `CLAUDE.md` or `AGENTS.md`, unless the task is about them.
