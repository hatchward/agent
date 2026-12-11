import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calls, makeFakeBin, runScript, sequence } from "./lib/fakes";

const script = join(import.meta.dir, "../claude/agent-claude.sh");
const libDir = join(import.meta.dir, "../lib");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

// The claude fake records argv/env like every fake and keeps what arrived on
// stdin, which is where the prompt must travel.
const CLAUDE_BODY = `cat > "$FAKE_LOG/claude-stdin"`;

async function fixture() {
  const fake = await makeFakeBin(["claude"], { claude: CLAUDE_BODY });
  const work = await mkdtemp(join(tmpdir(), "hatchward-agent-claude-"));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  const workspace = join(work, "workspace");
  const home = join(work, "home");
  const runDir = join(work, "run");
  await mkdir(join(workspace, ".git"), { recursive: true });
  await mkdir(home);
  await mkdir(runDir);
  const key = join(work, "anthropic_api_key");
  await Bun.write(key, "sk-sentinel\n");
  return { fake, work, workspace, home, runDir, key };
}

function baseEnv(
  f: Awaited<ReturnType<typeof fixture>>,
  extra: Record<string, string> = {},
) {
  return {
    AGENT_LIB_DIR: libDir,
    AGENT_WORKSPACE: f.workspace,
    CLAUDE_PROJECT_DIR: f.workspace,
    HOME: f.home,
    AGENT_RUN_DIR: f.runDir,
    ANTHROPIC_API_KEY_FILE: f.key,
    AGENT_PROMPT: "Do the thing",
    ...extra,
  };
}

test("runs claude headless with the prompt on stdin, json output, and the credential only in its environment", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).toEqual([
    "--dangerously-skip-permissions",
    "-p",
    "--output-format",
    "json",
    "--max-turns",
    "200",
  ]);
  const stdin = await Bun.file(join(f.fake.log, "claude-stdin")).text();
  expect(stdin).toStartWith("Do the thing\n");
  expect(stdin).toContain("\n## Files to leave alone\n");
  expect(call?.env.ANTHROPIC_API_KEY).toBe("sk-sentinel");
  const everything = (await sequence(f.fake)).flatMap((s) => s.argv);
  expect(everything.join("\n")).not.toContain("sentinel");
  expect(r.stdout + r.stderr).not.toContain("sentinel");
});

test("model, max-turns and output format pass through; stream-json adds --verbose", async () => {
  const f = await fixture();
  await runScript(
    script,
    f.fake,
    baseEnv(f, {
      AGENT_MODEL: "opus",
      AGENT_MAX_TURNS: "40",
      AGENT_OUTPUT_FORMAT: "stream-json",
    }),
  );
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).toEqual([
    "--dangerously-skip-permissions",
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    "40",
    "--model",
    "opus",
  ]);
});

test("stream-json: stdout is exactly claude's NDJSON; the script adds nothing", async () => {
  const lines = '{"type":"system","subtype":"init"}\n{"type":"result"}\n';
  const fake = await makeFakeBin(["claude"], {
    claude: `${CLAUDE_BODY}\nprintf '%s' '${lines}'`,
  });
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  const f = { ...(await fixture()), fake };
  const r = await runScript(
    script,
    f.fake,
    baseEnv(f, { AGENT_OUTPUT_FORMAT: "stream-json" }),
  );
  expect(r.code).toBe(0);
  expect(r.stdout).toBe(lines);
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).not.toContain("--include-partial-messages");
  expect(call?.argv).not.toContain("--forward-subagent-text");
});

test("an empty AGENT_MODEL adds no --model flag", async () => {
  const f = await fixture();
  await runScript(script, f.fake, baseEnv(f, { AGENT_MODEL: "" }));
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).not.toContain("--model");
});

test("the manifest's model is used when AGENT_MODEL is unset", async () => {
  const f = await fixture();
  await Bun.write(
    join(f.runDir, "manifest.json"),
    JSON.stringify({ agent: { prompt: "From manifest", model: "sonnet" } }),
  );
  await runScript(script, f.fake, { ...baseEnv(f), AGENT_PROMPT: "" });
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv.slice(-2)).toEqual(["--model", "sonnet"]);
  expect(await Bun.file(join(f.fake.log, "claude-stdin")).text()).toStartWith(
    "From manifest\n\n## Files to leave alone\n",
  );
});

test("pre-trusts the project directory in ~/.claude.json with only the two trust keys", async () => {
  const f = await fixture();
  // A fresh image has no ~/.claude.json at all.
  const projectDir = join(f.workspace, "apps/api");
  await mkdir(projectDir, { recursive: true });
  const fresh = await runScript(
    script,
    f.fake,
    baseEnv(f, { CLAUDE_PROJECT_DIR: projectDir }),
  );
  expect(fresh.code).toBe(0);
  expect(
    JSON.parse(await Bun.file(join(f.home, ".claude.json")).text()),
  ).toEqual({
    projects: {
      [projectDir]: {
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      },
    },
  });
  // An existing file keeps everything it had.
  await Bun.write(
    join(f.home, ".claude.json"),
    JSON.stringify({ existing: true }),
  );
  await runScript(script, f.fake, baseEnv(f));
  expect(
    JSON.parse(await Bun.file(join(f.home, ".claude.json")).text()),
  ).toEqual({
    existing: true,
    projects: {
      [f.workspace]: {
        hasTrustDialogAccepted: true,
        hasCompletedProjectOnboarding: true,
      },
    },
  });
});

test("a trust file that cannot be updated is a contract error, not a silent skip", async () => {
  const f = await fixture();
  await Bun.write(join(f.home, ".claude.json"), "not json");
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(2);
  expect(r.stderr).toContain(
    "agent-claude: could not write the workspace trust entry to",
  );
  expect(await calls(f.fake, "claude")).toHaveLength(0);
});

test("falls back to CLAUDE_CODE_OAUTH_TOKEN when no API key is configured", async () => {
  const f = await fixture();
  const token = join(f.work, "oauth");
  await Bun.write(token, "oauth-sentinel\n");
  const r = await runScript(script, f.fake, {
    ...baseEnv(f),
    ANTHROPIC_API_KEY_FILE: "",
    CLAUDE_CODE_OAUTH_TOKEN_FILE: token,
  });
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-sentinel");
  expect(call?.env.ANTHROPIC_API_KEY).toBeUndefined();
});

test("refuses to start without a model credential", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, {
    ...baseEnv(f),
    ANTHROPIC_API_KEY_FILE: "",
  });
  expect(r.code).toBe(2);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "agent-claude: no model credential — set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (or their _FILE forms)",
  );
  expect(await calls(f.fake, "claude")).toHaveLength(0);
});

test("refuses to start without a prompt", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, {
    ...baseEnv(f),
    AGENT_PROMPT: "",
  });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain(
    "agent: no prompt — set AGENT_PROMPT, AGENT_PROMPT_FILE, or pass a manifest on stdin",
  );
  expect(await calls(f.fake, "claude")).toHaveLength(0);
});

test("refuses to start on an empty workspace", async () => {
  const f = await fixture();
  await rm(join(f.workspace, ".git"), { recursive: true });
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(2);
  expect(r.stderr).toContain(
    "agent-claude: /workspace is empty — pre-clone the workspace or set AGENT_REPO",
  );
  expect(await calls(f.fake, "claude")).toHaveLength(0);
});

test("refuses to run with the firewall disabled unless the unsafe override is set", async () => {
  const f = await fixture();
  await Bun.write(join(f.runDir, "firewall-disabled"), "");
  const refused = await runScript(script, f.fake, baseEnv(f));
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain(
    "agent: refusing to run with --dangerously-skip-permissions while the firewall is disabled",
  );
  expect(await calls(f.fake, "claude")).toHaveLength(0);
  const allowed = await runScript(
    script,
    f.fake,
    baseEnv(f, { AGENT_UNSAFE_NO_FIREWALL: "1" }),
  );
  expect(allowed.code).toBe(0);
  expect(await calls(f.fake, "claude")).toHaveLength(1);
});

// --- riprap's answers file (core's workflow stages spec §6.2) -----------------
// riprap reads its answers only from the repository. Without them it decides
// unattended and writes them to a tracked file that would land in every pull
// request. So agent-claude writes them, git-excluded, when the repository has
// none, and never touches a repository's own.

const ANSWERS = ".riprap/instructions/riprap-skills.md";

async function gitRepo(f: Awaited<ReturnType<typeof fixture>>) {
  await rm(join(f.workspace, ".git"), { recursive: true, force: true });
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-C", f.workspace, ...args], {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: f.home,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
  git("init", "-q", "-b", "trunk");
  await Bun.write(join(f.workspace, "README.md"), "hi\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
  return git;
}

function workflowManifest(workflow: Record<string, unknown> | null) {
  return JSON.stringify({
    agent: { prompt: "Build it." },
    task: { externalTaskId: "t", fields: [] },
    ...(workflow ? { workflow } : {}),
  });
}

const WORKFLOW = {
  stageId: "build",
  stageName: "Build",
  role: "developer",
  outcomes: [{ name: "done" }],
  branch: "hatchward/t-4f1c9e2a",
  history: [],
};

test("writes riprap's answers, git-excluded with tmp/, when the repository has none", async () => {
  const f = await fixture();
  const git = await gitRepo(f);
  await Bun.write(join(f.runDir, "manifest.json"), workflowManifest(WORKFLOW));
  const r = await runScript(
    script,
    f.fake,
    baseEnv(f, { AGENT_PROMPT: "", AGENT_BASE_BRANCH: "develop" }),
  );
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  const answers = await Bun.file(join(f.workspace, ANSWERS)).text();
  for (const section of [
    "## riprap:implement",
    "## riprap:architect",
    "## riprap:review",
  ]) {
    expect(answers).toContain(section);
  }
  expect(answers).toContain("- Base branch: `develop`");
  expect(answers).toContain("- Isolation: the current checkout");
  expect(answers).toContain("- Where plans land: in the task");
  expect(answers).toContain("- Branch naming: `hatchward/t-4f1c9e2a` exactly");
  const exclude = await Bun.file(join(f.workspace, ".git/info/exclude")).text();
  expect(exclude.split("\n")).toContain(`/${ANSWERS}`);
  expect(exclude.split("\n")).toContain("/tmp/");
  // Nothing the image wrote shows up for a commit, a handoff under tmp/ neither.
  await mkdir(join(f.workspace, "tmp/handoff"), { recursive: true });
  await Bun.write(join(f.workspace, "tmp/handoff/h.md"), "x");
  expect(git("status", "--porcelain").stdout.toString()).toBe("");
});

test("uses the remote's default branch when no base branch is configured, and names no branch without a workflow", async () => {
  const f = await fixture();
  const git = await gitRepo(f);
  git("update-ref", "refs/remotes/origin/trunk", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  await Bun.write(join(f.runDir, "manifest.json"), workflowManifest(null));
  const r = await runScript(script, f.fake, baseEnv(f, { AGENT_PROMPT: "" }));
  expect(r.code).toBe(0);
  const answers = await Bun.file(join(f.workspace, ANSWERS)).text();
  expect(answers).toContain("- Base branch: `trunk`");
  expect(answers).not.toContain("hatchward/t-");
  expect(answers).toContain("- Branch naming: the repository's own convention");
});

test("never touches a repository's own answers file, and excludes only tmp/ beside it", async () => {
  const f = await fixture();
  await gitRepo(f);
  await mkdir(join(f.workspace, ".riprap/instructions"), { recursive: true });
  await Bun.write(join(f.workspace, ANSWERS), "# ours\n");
  const exclude = join(f.workspace, ".git/info/exclude");
  const before = await Bun.file(exclude).text();
  await Bun.write(join(f.runDir, "manifest.json"), workflowManifest(WORKFLOW));
  const r = await runScript(script, f.fake, baseEnv(f, { AGENT_PROMPT: "" }));
  expect(r.code).toBe(0);
  expect(await Bun.file(join(f.workspace, ANSWERS)).text()).toBe("# ours\n");
  expect(await Bun.file(exclude).text()).toBe(`${before}/tmp/\n`);
});

test("writes no answers when the workspace is not a git checkout", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  expect(await Bun.file(join(f.workspace, ANSWERS)).exists()).toBe(false);
});

test("adds each exclude entry once, whatever the file held before", async () => {
  const f = await fixture();
  await gitRepo(f);
  const exclude = join(f.workspace, ".git/info/exclude");
  await Bun.write(exclude, "# mine\n/tmp/");
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  const lines = (await Bun.file(exclude).text()).split("\n");
  expect(lines.filter((l) => l === "/tmp/")).toHaveLength(1);
  expect(lines.filter((l) => l === `/${ANSWERS}`)).toHaveLength(1);
  expect(lines[0]).toBe("# mine");
});

test("rewrites an answers file the image wrote on an earlier run, which may name another task's branch", async () => {
  const f = await fixture();
  await gitRepo(f);
  await mkdir(join(f.workspace, ".riprap/instructions"), { recursive: true });
  await Bun.write(
    join(f.workspace, ANSWERS),
    "# riprap skill answers\n\nWritten by the Hatchward agent image for this run and excluded from git:\n\n- Branch naming: `hatchward/t-00000000` exactly\n",
  );
  await Bun.write(join(f.runDir, "manifest.json"), workflowManifest(WORKFLOW));
  const r = await runScript(script, f.fake, baseEnv(f, { AGENT_PROMPT: "" }));
  expect(r.code).toBe(0);
  const answers = await Bun.file(join(f.workspace, ANSWERS)).text();
  expect(answers).not.toContain("hatchward/t-00000000");
  expect(answers).toContain("`hatchward/t-4f1c9e2a` exactly");
});

test("excludes tmp/ even when the repository has its own answers file", async () => {
  const f = await fixture();
  await gitRepo(f);
  await mkdir(join(f.workspace, ".riprap/instructions"), { recursive: true });
  await Bun.write(join(f.workspace, ANSWERS), "# ours\n");
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  const lines = (
    await Bun.file(join(f.workspace, ".git/info/exclude")).text()
  ).split("\n");
  expect(lines).toContain("/tmp/");
  expect(lines).not.toContain(`/${ANSWERS}`);
});

test("writes nothing through a symlinked .riprap", async () => {
  const f = await fixture();
  const git = await gitRepo(f);
  const outside = join(f.work, "outside");
  await mkdir(outside);
  await symlink(outside, join(f.workspace, ".riprap"));
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  expect(await readdir(outside)).toEqual([]);
  expect(git("status", "--porcelain").stdout.toString()).toContain(".riprap");
});

test("never takes the workflow branch as the base, and keeps a malformed branch out of the answers", async () => {
  const f = await fixture();
  const git = await gitRepo(f);
  git("switch", "-q", "-c", "hatchward/t-4f1c9e2a");
  await Bun.write(join(f.runDir, "manifest.json"), workflowManifest(WORKFLOW));
  const r = await runScript(script, f.fake, baseEnv(f, { AGENT_PROMPT: "" }));
  expect(r.code).toBe(0);
  const answers = await Bun.file(join(f.workspace, ANSWERS)).text();
  expect(answers).toContain("- Base branch: `main`");
  expect(answers).toContain("- Where plans land: in the task — the prompt's");

  const g = await fixture();
  await gitRepo(g);
  await Bun.write(
    join(g.runDir, "manifest.json"),
    workflowManifest({ ...WORKFLOW, branch: "x;$(id)" }),
  );
  const bad = await runScript(script, g.fake, baseEnv(g, { AGENT_PROMPT: "" }));
  expect(bad.code).toBe(0);
  const badAnswers = await Bun.file(join(g.workspace, ANSWERS)).text();
  expect(badAnswers).not.toContain("x;");
  expect(badAnswers).toContain("- Where plans land: in the task itself");
});

test("tells claude, once at start, which guardrails the repository owns", async () => {
  const f = await fixture();
  const own = join(f.workspace, "bin/hooks/riprap/claude");
  await mkdir(own, { recursive: true });
  for (const name of ["lint-secrets", "block-unreviewed-merge"]) {
    await Bun.write(join(own, `${name}.sh`), "#!/bin/sh\n");
    await chmod(join(own, `${name}.sh`), 0o755);
  }
  // Not executable: not the repository's guardrail.
  await Bun.write(join(own, "block-destructive-outside-cwd.sh"), "#!/bin/sh\n");
  const r = await runScript(script, f.fake, baseEnv(f));
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.env.HATCHWARD_GUARDRAILS_REPO_OWNED).toBe(
    "block-unreviewed-merge lint-secrets",
  );
  const g = await fixture();
  await runScript(script, g.fake, baseEnv(g));
  const [none] = await calls(g.fake, "claude");
  expect(none?.env.HATCHWARD_GUARDRAILS_REPO_OWNED).toBe("");
});
