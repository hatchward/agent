import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

// The role texts the Claude image ships for `## Your stage` (core's workflow
// stages spec §6.2). `custom` has none: the project's prompt says what to do.
const dir = join(import.meta.dir, "../claude/roles");
const text = (role: string) => Bun.file(join(dir, `${role}.md`)).text();

test("ships a text for each role but custom", async () => {
  expect((await readdir(dir)).sort()).toEqual([
    "architect.md",
    "developer.md",
    "release.md",
    "reviewer.md",
  ]);
});

test("each role names its riprap skill and forbids riprap writes and CLAUDE.md edits", async () => {
  for (const [role, skill] of [
    ["architect", "/riprap:architect"],
    ["developer", "/riprap:implement"],
    ["reviewer", "/riprap:review"],
    ["release", "/riprap:release"],
  ] as const) {
    const t = await text(role);
    expect(t).toContain(skill);
    expect(t).toContain("unattended");
    expect(t).toContain("riprap files (lessons, handoffs, answers)");
    expect(t).toContain("don't edit `CLAUDE.md`");
  }
});

test("the architect reports the plan as details and writes no code", async () => {
  const t = await text("architect");
  expect(t).toContain("Write no code and open no pull request.");
  expect(t).toContain("--details-file tmp/riprap/plan-<slug>.md");
});

test("the developer tells a fix pass by an open pull request from the branch, uses the branch, and never merges", async () => {
  const t = await text("developer");
  expect(t).toContain("gh pr list --head <branch> --state open");
  expect(t).toContain(
    "**An open pull request: a fix pass.** Don't run `/riprap:implement`",
  );
  expect(t).toContain("Use this task's branch");
  expect(t).toContain("Open a pull request whatever the size of the change.");
  expect(t).toContain("Never merge the pull request");
  expect(t).toContain(
    "Before every commit, restore anything under `.riprap/` and `CLAUDE.md`",
  );
});

test("the reviewer posts comment-type reviews only and maps riprap's three verdicts", async () => {
  const t = await text("reviewer");
  expect(t).toContain("comment-type review (`event: COMMENT`)");
  expect(t).toContain("`VERDICT: merge` is `ready_to_merge`");
  expect(t).toContain(
    "`VERDICT: merge after the blockers below` and `VERDICT: do not merge` are `changes_requested`",
  );
  expect(t).toContain("never merge");
});

test("the release role stops before riprap's human-only acts", async () => {
  const t = await text("release");
  expect(t).toContain("Stop before those, and do none of them yourself.");
});

// The role texts for the layers without riprap (OpenCode, Goose).
const shared = join(import.meta.dir, "../roles");
const sharedText = (role: string) =>
  Bun.file(join(shared, `${role}.md`)).text();

test("the shared roles cover the same roles and name no riprap skill", async () => {
  expect((await readdir(shared)).sort()).toEqual((await readdir(dir)).sort());
  for (const role of ["architect", "developer", "reviewer", "release"]) {
    const t = await sharedText(role);
    expect(t).not.toContain("/riprap:");
    expect(t).toContain("unattended");
    expect(t).toContain("Don't edit `CLAUDE.md` or `AGENTS.md`");
  }
});

test("the shared roles keep each stage's limits", async () => {
  expect(await sharedText("architect")).toContain(
    "Write no code and open no pull request.",
  );
  expect(await sharedText("architect")).toContain(
    "--details-file /tmp/plan.md",
  );
  expect(await sharedText("developer")).toContain(
    "gh pr list --head <branch> --state open",
  );
  expect(await sharedText("developer")).toContain(
    "Never merge the pull request",
  );
  expect(await sharedText("reviewer")).toContain(
    "comment-type review (`event: COMMENT`)",
  );
  expect(await sharedText("reviewer")).toContain("never merge");
  expect(await sharedText("release")).toContain("do none of them yourself");
});
