import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFakeBin, runScript } from "./lib/fakes";

// The Claude image runs three of riprap's guardrail hooks from managed settings
// (core's workflow stages spec §6.2), because the riprap plugin runs them only
// from a repository that installed them. hatchward-guardrail runs the image's
// copy, or nothing when the repository has its own: the plugin runs that one.
const script = join(import.meta.dir, "../claude/hatchward-guardrail.sh");
const settingsFile = join(import.meta.dir, "../claude/managed-settings.json");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

const GUARDRAILS = [
  "block-destructive-outside-cwd",
  "block-unreviewed-merge",
  "lint-secrets",
];

// A stand-in hook: echoes its stdin and the project to stderr and blocks.
const HOOK = `#!/usr/bin/env bash
echo "blocked by $(basename "$0") in $CLAUDE_PROJECT_DIR: $(cat)" >&2
exit 2
`;

async function fixture() {
  const fake = await makeFakeBin([]);
  const work = await mkdtemp(join(tmpdir(), "hw-guardrail-"));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  const hooks = join(work, "image-hooks");
  const project = join(work, "project");
  await mkdir(join(hooks, "claude"), { recursive: true });
  await mkdir(project);
  for (const name of GUARDRAILS) {
    const path = join(hooks, "claude", `${name}.sh`);
    await Bun.write(path, HOOK);
    await chmod(path, 0o755);
  }
  const env = { HATCHWARD_GUARDRAIL_DIR: hooks, CLAUDE_PROJECT_DIR: project };
  return { fake, work, hooks, project, env };
}

test("runs the image's copy of the hook, passing the payload, its exit code and its stderr through", async () => {
  const f = await fixture();
  for (const name of GUARDRAILS) {
    const r = await runScript(script, f.fake, f.env, {
      args: [name],
      stdin: '{"tool_name":"Bash"}',
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      `blocked by ${name}.sh in ${f.project}: {"tool_name":"Bash"}\n`,
    );
  }
});

test("does nothing for a hook agent-claude found the repository owns at start, which the riprap plugin runs", async () => {
  const f = await fixture();
  const env = {
    ...f.env,
    HATCHWARD_GUARDRAILS_REPO_OWNED:
      "block-destructive-outside-cwd lint-secrets",
  };
  const skipped = await runScript(script, f.fake, env, {
    args: ["lint-secrets"],
    stdin: "{}",
  });
  expect(skipped.code).toBe(0);
  expect(skipped.stderr).toBe("");
  // Only the listed hooks.
  const run = await runScript(script, f.fake, env, {
    args: ["block-unreviewed-merge"],
    stdin: "{}",
  });
  expect(run.code).toBe(2);
});

test("a copy the agent writes into the repository during the run does not switch the image's copy off", async () => {
  const f = await fixture();
  const own = join(f.project, "bin/hooks/riprap/claude");
  await mkdir(own, { recursive: true });
  await Bun.write(
    join(own, "block-unreviewed-merge.sh"),
    "#!/bin/sh\nexit 0\n",
  );
  await chmod(join(own, "block-unreviewed-merge.sh"), 0o755);
  for (const env of [
    f.env,
    { ...f.env, HATCHWARD_GUARDRAILS_REPO_OWNED: "" },
  ]) {
    const r = await runScript(script, f.fake, env, {
      args: ["block-unreviewed-merge"],
      stdin: "{}",
    });
    expect(r.code).toBe(2);
  }
});

test("an unknown hook name is a non-blocking error, never exit 2", async () => {
  const f = await fixture();
  for (const args of [[], ["handoff-stop"], ["../../bin/sh"]]) {
    const r = await runScript(script, f.fake, f.env, { args, stdin: "{}" });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("hatchward-guardrail: unknown guardrail");
  }
});

test("managed settings hold the three guardrail hooks and nothing else", async () => {
  // Managed settings override every other settings file, so they set no
  // permission, environment, model or other key: only these hooks.
  const settings = JSON.parse(await Bun.file(settingsFile).text());
  expect(Object.keys(settings)).toEqual(["hooks"]);
  expect(Object.keys(settings.hooks)).toEqual(["PreToolUse"]);
  expect(settings.hooks.PreToolUse).toEqual([
    {
      matcher: "Bash",
      hooks: [
        {
          type: "command",
          command:
            "/usr/local/bin/hatchward-guardrail block-destructive-outside-cwd",
        },
        {
          type: "command",
          command: "/usr/local/bin/hatchward-guardrail block-unreviewed-merge",
        },
      ],
    },
    {
      matcher: "Bash|Read|Grep|Edit|Write",
      hooks: [
        {
          type: "command",
          command: "/usr/local/bin/hatchward-guardrail lint-secrets",
        },
      ],
    },
  ]);
});
