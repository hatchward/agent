import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calls, makeFakeBin, runScript } from "./lib/fakes";

// The CMD scripts of the harness layers other than Claude's.
const libDir = join(import.meta.dir, "../lib");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

async function fixture(
  name: "opencode" | "goose" | "codex" | "grok" | "gemini",
) {
  const fake = await makeFakeBin([name], {
    [name]: `cat > "$FAKE_LOG/stdin"`,
  });
  const work = await mkdtemp(join(tmpdir(), `hatchward-agent-${name}-`));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  const workspace = join(work, "workspace");
  const runDir = join(work, "run");
  await mkdir(join(workspace, ".git"), { recursive: true });
  await mkdir(runDir);
  const key = join(work, "key");
  await Bun.write(key, "sk-sentinel\n");
  const env: Record<string, string> = {
    AGENT_LIB_DIR: libDir,
    AGENT_WORKSPACE: workspace,
    AGENT_RUN_DIR: runDir,
    ANTHROPIC_API_KEY_FILE: key,
    AGENT_PROMPT: "Do the thing",
    AGENT_MODEL: "anthropic/some-model",
  };
  const run = (extra: Record<string, string> = {}) =>
    runScript(join(import.meta.dir, `../${name}/agent/${name}.sh`), fake, {
      ...env,
      ...extra,
    });
  const launches = () => calls(fake, name);
  const stdin = () => Bun.file(join(fake.log, "stdin")).text();
  return { run, launches, stdin, runDir, workspace, key };
}

for (const name of ["opencode", "goose"] as const) {
  describe(`agent/${name}`, () => {
    test("sends the prompt on stdin and the key only in the environment", async () => {
      const f = await fixture(name);
      const r = await f.run();
      expect(r.code).toBe(0);
      const [call] = await f.launches();
      expect(await f.stdin()).toStartWith("Do the thing\n");
      expect(call?.env.ANTHROPIC_API_KEY).toBe("sk-sentinel");
      expect(call?.env.OPENAI_API_KEY).toBeUndefined();
      expect(call?.argv.join("\n")).not.toContain("sentinel");
      expect(call?.argv.join("\n")).not.toContain("Do the thing");
      expect(r.stdout + r.stderr).not.toContain("sentinel");
    });

    test("exports every configured provider key", async () => {
      const f = await fixture(name);
      await f.run({ OPENAI_API_KEY: "a", OPENROUTER_API_KEY_FILE: f.key });
      const [call] = await f.launches();
      expect(call?.env.OPENAI_API_KEY).toBe("a");
      expect(call?.env.OPENROUTER_API_KEY).toBe("sk-sentinel");
    });

    test("refuses to start without a provider key", async () => {
      const f = await fixture(name);
      const r = await f.run({ ANTHROPIC_API_KEY_FILE: "" });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`agent/${name}: no model credential`);
      expect(await f.launches()).toHaveLength(0);
    });

    test("refuses the proxy sentinel when no proxy is active", async () => {
      const f = await fixture(name);
      const r = await f.run({ OPENAI_API_KEY: "hatchward-proxy-managed" });
      expect(r.code).toBe(2);
      expect(await f.launches()).toHaveLength(0);
    });

    test("refuses an empty workspace, a missing prompt and a disabled firewall", async () => {
      const f = await fixture(name);
      expect((await f.run({ AGENT_PROMPT: "" })).code).toBe(2);
      await Bun.write(join(f.runDir, "firewall-disabled"), "");
      expect((await f.run()).code).toBe(2);
      await rm(join(f.runDir, "firewall-disabled"));
      await rm(join(f.workspace, ".git"), { recursive: true });
      expect((await f.run()).code).toBe(2);
      expect(await f.launches()).toHaveLength(0);
    });

    test("refuses an unknown output format", async () => {
      const f = await fixture(name);
      const r = await f.run({ AGENT_OUTPUT_FORMAT: "xml" });
      expect(r.code).toBe(2);
      expect(await f.launches()).toHaveLength(0);
    });
  });
}

describe("agent/opencode arguments", () => {
  test("runs standalone and unattended with the model", async () => {
    const f = await fixture("opencode");
    await f.run();
    const [call] = await f.launches();
    expect(call?.argv).toEqual([
      "run",
      "--standalone",
      "--auto",
      "--format",
      "json",
      "--model",
      "anthropic/some-model",
    ]);
  });

  test("text output is OpenCode's default format; no model adds no flag", async () => {
    const f = await fixture("opencode");
    await f.run({ AGENT_OUTPUT_FORMAT: "text", AGENT_MODEL: "" });
    const [call] = await f.launches();
    expect(call?.argv).toEqual([
      "run",
      "--standalone",
      "--auto",
      "--format",
      "default",
    ]);
  });

  test("a model without a provider is a contract error", async () => {
    const f = await fixture("opencode");
    const r = await f.run({ AGENT_MODEL: "opus" });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("provider/model");
    expect(await f.launches()).toHaveLength(0);
  });
});

describe("agent/goose arguments", () => {
  const head = ["run", "-i", "-", "--no-session", "-q", "--output-format"];

  test("splits provider/model at the first slash", async () => {
    const f = await fixture("goose");
    await f.run({ AGENT_MODEL: "openrouter/vendor/some-model" });
    const [call] = await f.launches();
    expect(call?.argv).toEqual([
      ...head,
      "json",
      "--max-turns",
      "200",
      "--provider",
      "openrouter",
      "--model",
      "vendor/some-model",
    ]);
    expect(call?.env.GOOSE_MODE).toBe("auto");
  });

  test("GOOSE_PROVIDER keeps the model name whole", async () => {
    const f = await fixture("goose");
    await f.run({
      GOOSE_PROVIDER: "openrouter",
      AGENT_MODEL: "vendor/some-model",
      AGENT_MAX_TURNS: "40",
    });
    const [call] = await f.launches();
    expect(call?.argv.slice(-6)).toEqual([
      "--max-turns",
      "40",
      "--provider",
      "openrouter",
      "--model",
      "vendor/some-model",
    ]);
  });

  test("GOOSE_MODEL is used when no other model is set", async () => {
    const f = await fixture("goose");
    await f.run({
      AGENT_MODEL: "",
      GOOSE_PROVIDER: "anthropic",
      GOOSE_MODEL: "some-model",
    });
    const [call] = await f.launches();
    expect(call?.argv.slice(-2)).toEqual(["--model", "some-model"]);
  });

  test("no provider is a contract error", async () => {
    const f = await fixture("goose");
    for (const model of ["", "opus"]) {
      const r = await f.run({ AGENT_MODEL: model });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("agent/goose:");
    }
    expect(await f.launches()).toHaveLength(0);
  });
});

const SINGLE = [
  { name: "codex", env: "OPENAI_API_KEY", model: "openai/some-model" },
  { name: "grok", env: "XAI_API_KEY", model: "xai/some-model" },
  { name: "gemini", env: "GEMINI_API_KEY", model: "google/some-model" },
] as const;

for (const { name, env, model } of SINGLE) {
  describe(`agent/${name}`, () => {
    const start = async (extra: Record<string, string> = {}) => {
      const f = await fixture(name);
      const r = await f.run({
        [`${env}_FILE`]: f.key,
        AGENT_MODEL: model,
        ...extra,
      });
      return { f, r, call: (await f.launches())[0] };
    };

    test("keeps the prompt and the key out of argv, and strips its provider prefix", async () => {
      const { r, call } = await start();
      expect(r.code).toBe(0);
      expect(call?.env[env]).toBe("sk-sentinel");
      expect(call?.argv).toContain("some-model");
      expect(call?.argv.join("\n")).not.toContain("sentinel");
      expect(call?.argv.join("\n")).not.toContain("Do the thing");
      expect(r.stdout + r.stderr).not.toContain("sentinel");
    });

    test("refuses to start without its own key", async () => {
      const { f, r } = await start({ [`${env}_FILE`]: "" });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`agent/${name}: no model credential`);
      expect(await f.launches()).toHaveLength(0);
    });

    test("refuses another provider's model and an unknown output format", async () => {
      for (const extra of <Record<string, string>[]>[
        { AGENT_MODEL: "anthropic/some-model" },
        { AGENT_OUTPUT_FORMAT: "xml" },
      ]) {
        const { f, r } = await start(extra);
        expect(r.code).toBe(2);
        expect(await f.launches()).toHaveLength(0);
      }
    });
  });
}

test("agent/codex runs exec unattended, reads stdin and uses CODEX_API_KEY", async () => {
  const f = await fixture("codex");
  await f.run({ OPENAI_API_KEY: "a", AGENT_MODEL: "" });
  const [call] = await f.launches();
  expect(call?.argv[0]).toBe("exec");
  expect(call?.argv).toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(call?.argv.slice(-1)).toEqual(["-"]);
  expect(call?.env.CODEX_API_KEY).toBe("a");
  expect(await f.stdin()).toStartWith("Do the thing\n");
});

describe("agent/aider", () => {
  const workflow = {
    workflow: {
      stageName: "Build",
      role: "developer",
      branch: "hatchward/task-1",
      outcomes: [{ name: "done", description: "The work is finished." }],
    },
  };

  async function stage(aiderScript: string, role = "developer") {
    const fake = await makeFakeBin(["aider", "git", "gh", "outcome"], {
      aider: aiderScript,
      git: `case "$1 $2" in
  "rev-parse --git-path") echo "$AGENT_RUN_DIR/exclude" ;;
  "rev-list --count") echo 1 ;;
  "rev-parse --verify") if [ -e "$FAKE_LOG/committed" ]; then echo two; else echo one; fi ;;
  "diff --cached") exit 1 ;;
  "commit --quiet") : > "$FAKE_LOG/committed" ;;
  "ls-remote --exit-code") exit 2 ;;
  "log -1") echo "Build: changes by Aider" ;;
esac`,
      gh: `[ "$2" != create ] || echo https://github.com/acme/shop/pull/1`,
      outcome: "",
    });
    const work = await mkdtemp(join(tmpdir(), "hatchward-agent-aider-"));
    cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
    cleanups.push(() => rm(work, { force: true, recursive: true }));
    const workspace = join(work, "workspace");
    await mkdir(join(workspace, ".git"), { recursive: true });
    await Bun.write(
      join(work, "run/manifest.json"),
      JSON.stringify({ workflow: { ...workflow.workflow, role } }),
    );
    const r = await runScript(
      join(import.meta.dir, "../aider/agent/aider.sh"),
      fake,
      {
        AGENT_LIB_DIR: libDir,
        AGENT_WORKSPACE: workspace,
        AGENT_RUN_DIR: join(work, "run"),
        AGENT_PROMPT: "Do the thing",
        OPENAI_API_KEY: "a",
        AGENT_BASE_BRANCH: "develop",
        AGENT_OUTCOME_BIN: join(fake.dir, "outcome"),
      },
    );
    return { r, fake };
  }

  test("pushes, opens the pull request and reports the outcome Aider wrote", async () => {
    const { r, fake } = await stage(
      `printf 'done\\nAdded the thing.\\n' > .hatchward-outcome`,
    );
    expect(r.code).toBe(0);
    const git = (await calls(fake, "git")).map((c) => c.argv.join(" "));
    expect(git).toContain(
      "push --quiet origin HEAD:refs/heads/hatchward/task-1",
    );
    const pr = (await calls(fake, "gh")).find((c) => c.argv[1] === "create");
    expect(pr?.argv.join(" ")).toContain("--base develop");
    const [report] = await calls(fake, "outcome");
    expect(report?.argv).toEqual([
      "done",
      "--summary",
      "Added the thing.",
      "--pr",
      "https://github.com/acme/shop/pull/1",
    ]);
  });

  test("refuses a stage it cannot do", async () => {
    const { r, fake } = await stage("true", "reviewer");
    expect(r.code).toBe(2);
    expect(await calls(fake, "aider")).toHaveLength(0);
  });

  test("fails without an outcome, with one the stage lacks, or after a provider error", async () => {
    for (const script of [
      "true",
      "printf 'shipped\\n' > .hatchward-outcome",
      "echo 'litellm.AuthenticationError: bad key'",
    ]) {
      const { r, fake } = await stage(script);
      expect(r.code).toBe(1);
      expect(await calls(fake, "outcome")).toHaveLength(0);
    }
  });
});
