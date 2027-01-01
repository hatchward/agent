import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calls, makeFakeBin, runScript } from "./lib/fakes";

// The OpenCode and Goose layers' CMD scripts.
const libDir = join(import.meta.dir, "../lib");
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((c) => c()));
});

async function fixture(name: "opencode" | "goose") {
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
