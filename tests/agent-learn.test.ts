import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calls, makeFakeBin, runScript, sequence } from "./lib/fakes";

// agent-learn is the Claude image's learn agent: hatchward-learn runs it with
// the learn prompt (the project's, then "Where to write") on stdin, from
// /workspace, after the run's agent was stopped (workflow stages spec §6.3).
const script = join(import.meta.dir, "../claude/agent-learn.sh");
const libDir = join(import.meta.dir, "../lib");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

const CLAUDE_BODY = `cat > "$FAKE_LOG/claude-stdin"`;
const PROMPT =
  "Look back at this run.\n\n## Where to write\n\nLessons for the next run of Build go in the file `$HATCHWARD_LESSONS_FILE`.\n";

async function fixture() {
  const fake = await makeFakeBin(["claude"], { claude: CLAUDE_BODY });
  const work = await mkdtemp(join(tmpdir(), "hatchward-agent-learn-"));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  const workspace = join(work, "workspace");
  const home = join(work, "home");
  const runDir = join(work, "run");
  const code = join(work, "learn", "code");
  const docs = join(work, "learn", "docs");
  for (const dir of [workspace, home, runDir, code, docs]) {
    await mkdir(dir, { recursive: true });
  }
  await Bun.write(
    join(runDir, "manifest.json"),
    JSON.stringify({
      agent: { prompt: "Run prompt", model: "claude-opus-4-1" },
    }),
  );
  const key = join(work, "anthropic_api_key");
  await Bun.write(key, "sk-sentinel\n");
  return { fake, work, workspace, home, runDir, code, docs, key };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function env(f: Fixture, extra: Record<string, string> = {}) {
  return {
    AGENT_LIB_DIR: libDir,
    AGENT_WORKSPACE: f.workspace,
    CLAUDE_PROJECT_DIR: f.workspace,
    HOME: f.home,
    AGENT_RUN_DIR: f.runDir,
    ANTHROPIC_API_KEY_FILE: f.key,
    HATCHWARD_LEARN_CODE_DIR: f.code,
    HATCHWARD_LEARN_DOCS_DIR: f.docs,
    HATCHWARD_LESSONS_FILE: join(f.docs, "build.md"),
    ...extra,
  };
}

// Claude Code keeps a project's sessions under ~/.claude/projects/<the path,
// every non-alphanumeric character a dash>/<session>.jsonl.
async function runSession(f: Fixture) {
  const dir = join(
    f.home,
    ".claude",
    "projects",
    f.workspace.replace(/[^A-Za-z0-9]/g, "-"),
  );
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "0b9c.jsonl"), "{}\n");
}

test("resumes the run's own session with the learn prompt alone on stdin, and may edit both checkouts", async () => {
  const f = await fixture();
  await runSession(f);
  const r = await runScript(script, f.fake, env(f), { stdin: PROMPT });
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).toEqual([
    "--dangerously-skip-permissions",
    "-p",
    "--output-format",
    "json",
    "--max-turns",
    "200",
    "--model",
    "claude-opus-4-1",
    "--continue",
    "--add-dir",
    f.code,
    "--add-dir",
    f.docs,
  ]);
  const stdin = await Bun.file(join(f.fake.log, "claude-stdin")).text();
  expect(stdin).toBe(PROMPT);
  expect(call?.env.ANTHROPIC_API_KEY).toBe("sk-sentinel");
  const everything = (await sequence(f.fake)).flatMap((s) => s.argv);
  expect(everything.join("\n")).not.toContain("sentinel");
});

test("starts a fresh session when the run left none, and adds only the checkouts that exist", async () => {
  const f = await fixture();
  const r = await runScript(
    script,
    f.fake,
    env(f, { HATCHWARD_LEARN_CODE_DIR: "", HATCHWARD_LEARN_DOCS_DIR: "" }),
    { stdin: PROMPT },
  );
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv).not.toContain("--continue");
  expect(call?.argv).not.toContain("--add-dir");
});

test("never adds the run's platform sections: no How to finish, no files section", async () => {
  const f = await fixture();
  await Bun.write(
    join(f.runDir, "manifest.json"),
    JSON.stringify({
      agent: { prompt: "Run prompt" },
      workflow: {
        stageId: "build",
        stageName: "Build",
        role: "developer",
        outcomes: [{ name: "done" }],
        branch: "hatchward/t-4f1c9e2a",
        history: [],
      },
      questions: {},
    }),
  );
  const r = await runScript(script, f.fake, env(f), { stdin: PROMPT });
  expect(r.code).toBe(0);
  const stdin = await Bun.file(join(f.fake.log, "claude-stdin")).text();
  expect(stdin).toBe(PROMPT);
});

test("uses the run's output format and the stream-json verbose flag", async () => {
  const f = await fixture();
  const r = await runScript(
    script,
    f.fake,
    env(f, { AGENT_OUTPUT_FORMAT: "stream-json" }),
    { stdin: PROMPT },
  );
  expect(r.code).toBe(0);
  const [call] = await calls(f.fake, "claude");
  expect(call?.argv.slice(0, 5)).toEqual([
    "--dangerously-skip-permissions",
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
  ]);
});

test("exits 2 without running claude when there is no prompt or no credential", async () => {
  const f = await fixture();
  const empty = await runScript(script, f.fake, env(f), { stdin: "" });
  expect(empty.code).toBe(2);
  expect(empty.stderr).toContain("agent-learn: no prompt on stdin");
  const noKey = await runScript(
    script,
    f.fake,
    env(f, { ANTHROPIC_API_KEY_FILE: join(f.work, "absent") }),
    { stdin: PROMPT },
  );
  expect(noKey.code).toBe(2);
  expect(noKey.stderr).toContain("agent-learn: no model credential");
  expect(await calls(f.fake, "claude")).toEqual([]);
});
