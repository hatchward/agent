import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFakeBin, runScript } from "./lib/fakes";

// hatchward-outcome reports a workflow stage's one outcome (core's workflow
// stages spec §4.3, §6.2) to the runner's action socket. As in ask.test.ts, a
// real HTTP server on a Unix socket stands in for the runner and the script
// runs with the real curl and jq, so the assertions are on the request the
// runner receives.
const script = join(import.meta.dir, "../hatchward-outcome.sh");
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ASSIGNMENT = "10000000-0000-4000-8000-000000000001";
const TASK = "50000000-0000-4000-8000-000000000001";
const PR = "https://github.com/hatchward/core/pull/812";
const LIMIT = 65536;

const WORKFLOW = {
  stageId: "review",
  stageName: "Review",
  role: "reviewer",
  outcomes: [
    { name: "ready_to_merge", description: "A person may merge it." },
    { name: "changes_requested" },
  ],
  branch: "hatchward/t-4f1c9e2a",
  history: [],
};

function manifest(extra: Record<string, unknown> = { workflow: WORKFLOW }) {
  return JSON.stringify({
    assignmentId: ASSIGNMENT,
    agent: { prompt: "Review the pull request." },
    task: { externalTaskId: TASK, fields: [{ field: "title", value: "T" }] },
    ...extra,
  });
}

async function fixture(
  options: {
    manifest?: string;
    status?: number;
    reply?: string;
    socket?: boolean;
  } = {},
) {
  const fake = await makeFakeBin([]);
  const work = await mkdtemp(join(tmpdir(), "hw-outcome-"));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  await Bun.write(join(work, "manifest.json"), options.manifest ?? manifest());
  const socket = join(work, "actions.sock");
  const received: { path: string; body: unknown; bytes: number }[] = [];
  if (options.socket !== false) {
    const server = Bun.serve({
      unix: socket,
      async fetch(request) {
        const raw = new Uint8Array(await request.arrayBuffer());
        received.push({
          path: new URL(request.url).pathname,
          body: JSON.parse(new TextDecoder().decode(raw)),
          bytes: raw.length,
        });
        return new Response(options.reply ?? null, {
          status: options.status ?? 202,
        });
      },
    });
    cleanups.push(() => server.stop(true));
  }
  const env = {
    AGENT_RUN_DIR: work,
    HATCHWARD_ASSIGNMENT_ACTION_SOCKET: socket,
  };
  return { fake, work, socket, received, env };
}

test("posts one outcome action, built from the manifest, and tells the agent to stop", async () => {
  const f = await fixture();
  const details = join(f.work, "findings.md");
  await Bun.write(details, "## Findings\n\n- none blocking\n");
  const r = await runScript(script, f.fake, f.env, {
    args: [
      "ready_to_merge",
      "--summary",
      "  Reviewed #812 at abc123. Merge.  ",
      "--pr",
      PR,
      "--details-file",
      details,
    ],
  });
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(r.stdout).toContain("Outcome reported: ready_to_merge.");
  expect(r.stdout).toContain(
    "Stop now: make no more changes and end your turn.",
  );
  expect(f.received).toHaveLength(1);
  const body = f.received[0]?.body as Record<string, unknown>;
  expect(f.received[0]?.path).toBe("/v1/actions");
  expect(Object.keys(body).sort()).toEqual([
    "action",
    "assignmentId",
    "contractVersion",
    "externalTaskId",
    "input",
    "operationId",
  ]);
  expect(body.contractVersion).toBe("1");
  expect(body.assignmentId).toBe(ASSIGNMENT);
  expect(body.externalTaskId).toBe(TASK);
  expect(body.action).toBe("outcome");
  expect(body.input).toEqual({
    outcome: "ready_to_merge",
    summary: "Reviewed #812 at abc123. Merge.",
    pullRequestUrl: PR,
    details: "## Findings\n\n- none blocking\n",
  });
  expect(body.operationId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
});

test("sends only outcome and summary when no pull request or details are given, and reads a summary of - from stdin", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, f.env, {
    args: ["changes_requested", "--summary", "-"],
    stdin: "Two blockers.\nSee the review.\n",
  });
  expect(r.code).toBe(0);
  expect(
    (f.received[0]?.body as { input: unknown } | undefined)?.input,
  ).toEqual({
    outcome: "changes_requested",
    summary: "Two blockers.\nSee the review.",
  });
});

test("exits 2 and sends nothing when the run has no workflow", async () => {
  const f = await fixture({ manifest: manifest({}) });
  const r = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S"],
  });
  expect(r.code).toBe(2);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "hatchward-outcome: this run works no workflow stage; there is no outcome to report",
  );
  expect(f.received).toHaveLength(0);
});

test("exits 2 for a name that is malformed or not one of the stage's outcomes", async () => {
  const f = await fixture();
  const bad = await runScript(script, f.fake, f.env, {
    args: ["Ready-To-Merge", "--summary", "S"],
  });
  expect(bad.code).toBe(2);
  expect(bad.stderr).toContain(
    'hatchward-outcome: "Ready-To-Merge" is not an outcome name',
  );
  const unknown = await runScript(script, f.fake, f.env, {
    args: ["done", "--summary", "S"],
  });
  expect(unknown.code).toBe(2);
  expect(unknown.stderr).toContain(
    "hatchward-outcome: done is not one of this stage's outcomes: ready_to_merge, changes_requested",
  );
  expect(f.received).toHaveLength(0);
});

test("exits 2 on usage errors: no name, no summary, an unknown option, a missing value", async () => {
  const f = await fixture();
  for (const args of [
    [],
    ["ready_to_merge"],
    ["ready_to_merge", "--summary", "S", "--force"],
    ["ready_to_merge", "--summary"],
    ["ready_to_merge", "changes_requested", "--summary", "S"],
  ]) {
    const r = await runScript(script, f.fake, f.env, { args });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(
      "usage: hatchward-outcome <outcome> --summary <text> [--pr <url>] [--details-file <path>]",
    );
  }
  expect(f.received).toHaveLength(0);
});

test("checks the summary's 1–4,000 code points, the pull request URL and the details' 49,152 code points", async () => {
  const f = await fixture();
  const empty = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", " \n "],
  });
  expect(empty.code).toBe(2);
  expect(empty.stderr).toContain("hatchward-outcome: the summary is empty");
  const long = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "🦆".repeat(4001)],
  });
  expect(long.code).toBe(2);
  expect(long.stderr).toContain(
    "hatchward-outcome: the summary is 4001 characters; the limit is 4000",
  );
  const pr = await runScript(script, f.fake, f.env, {
    args: [
      "ready_to_merge",
      "--summary",
      "S",
      "--pr",
      "https://github.com/hatchward/core/issues/812",
    ],
  });
  expect(pr.code).toBe(2);
  expect(pr.stderr).toContain(
    "hatchward-outcome: --pr must be a pull request URL, https://github.com/<owner>/<repo>/pull/<number>",
  );
  const missing = await runScript(script, f.fake, f.env, {
    args: [
      "ready_to_merge",
      "--summary",
      "S",
      "--details-file",
      join(f.work, "nope.md"),
    ],
  });
  expect(missing.code).toBe(2);
  expect(missing.stderr).toContain(
    `hatchward-outcome: cannot read the details file ${join(f.work, "nope.md")}`,
  );
  const big = join(f.work, "big.md");
  await Bun.write(big, "x".repeat(49153));
  const over = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S", "--details-file", big],
  });
  expect(over.code).toBe(2);
  expect(over.stderr).toContain(
    "hatchward-outcome: the details are 49153 characters; the limit is 49152",
  );
  expect(f.received).toHaveLength(0);
});

test("refuses an encoded request over 64 KiB, saying how many bytes to cut, though every field is within its limit", async () => {
  const f = await fixture();
  // 17,000 code points (within 49,152) but 68,000 UTF-8 bytes.
  const big = join(f.work, "plan.md");
  await Bun.write(big, "🦆".repeat(17000));
  const r = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S", "--details-file", big],
  });
  expect(r.code).toBe(2);
  expect(r.stdout).toBe("");
  const match = r.stderr.match(
    /the encoded request is (\d+) bytes; the runner accepts at most 65536\. Cut at least (\d+) bytes from the details or the summary and run it again\. Nothing was sent\./,
  );
  expect(match).not.toBeNull();
  const [, size, cut] = match ?? [];
  expect(Number(size)).toBeGreaterThan(68000);
  expect(Number(size) - Number(cut)).toBe(LIMIT);
  expect(f.received).toHaveLength(0);
});

test("sends a request of exactly 64 KiB, the runner's limit, byte for byte", async () => {
  const f = await fixture();
  const dry = await runScript(
    script,
    f.fake,
    { ...f.env, HATCHWARD_OUTCOME_DRY_RUN: "1" },
    { args: ["ready_to_merge", "--summary", "S"] },
  );
  const envelope = new TextEncoder().encode(dry.stdout.trimEnd()).length;
  // Fill the details so the encoded request lands on the limit exactly. "é"
  // is two bytes, which keeps the fill within the details' 49,152 characters.
  const details = join(f.work, "exact.md");
  const fill = LIMIT - envelope - ',"details":""'.length;
  await Bun.write(
    details,
    "é".repeat(Math.floor(fill / 2)) + "a".repeat(fill % 2),
  );
  const r = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S", "--details-file", details],
  });
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(f.received[0]?.bytes).toBe(LIMIT);
  // Every multibyte character arrives intact, including those that straddle
  // a reader's chunk boundaries.
  expect(
    (f.received[0]?.body as { input: { details: string } } | undefined)?.input
      .details,
  ).toBe(await Bun.file(details).text());
});

test("a dry run prints the request instead of sending it, and needs no socket", async () => {
  const f = await fixture({ socket: false });
  const r = await runScript(
    script,
    f.fake,
    { ...f.env, HATCHWARD_OUTCOME_DRY_RUN: "1" },
    { args: ["changes_requested", "--summary", "S", "--pr", PR] },
  );
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  const request = JSON.parse(r.stdout);
  expect(request.action).toBe("outcome");
  expect(request.input).toEqual({
    outcome: "changes_requested",
    summary: "S",
    pullRequestUrl: PR,
  });
});

test("exits 1 with the runner's reason when the runner refuses the outcome", async () => {
  const f = await fixture({ status: 409, reply: "OUTCOME_ALREADY_REPORTED\n" });
  const r = await runScript(script, f.fake, f.env, {
    args: ["changes_requested", "--summary", "S"],
  });
  expect(r.code).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "hatchward-outcome: the runner refused the outcome (HTTP 409: OUTCOME_ALREADY_REPORTED).",
  );
  expect(r.stderr).toContain(
    "Reporting the same outcome again is safe; a different one is refused once one is recorded.",
  );
});

test("exits 2 when there is no manifest or no action socket", async () => {
  const f = await fixture({ socket: false });
  const noSocket = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S"],
  });
  expect(noSocket.code).toBe(2);
  expect(noSocket.stderr).toContain(
    `hatchward-outcome: no action socket at ${f.socket}`,
  );
  await rm(join(f.work, "manifest.json"));
  const noManifest = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S"],
  });
  expect(noManifest.code).toBe(2);
  expect(noManifest.stderr).toContain(
    `hatchward-outcome: no execution manifest at ${join(f.work, "manifest.json")}`,
  );
});

test("exits 1 with a retry hint when the socket is there but the request fails", async () => {
  const f = await fixture({ socket: false });
  // A listener that drops every connection: curl gets no reply.
  const server = createServer((connection) => connection.destroy());
  await new Promise<void>((resolve) => server.listen(f.socket, resolve));
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const r = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S"],
  });
  expect(r.code).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "hatchward-outcome: could not reach the action socket; the outcome was not reported. Run the same command again.",
  );
});

test("exits 2 and sends nothing when the manifest has no assignment or task id", async () => {
  for (const extra of [{ assignmentId: undefined }, { task: { fields: [] } }]) {
    const f = await fixture({
      manifest: JSON.stringify({
        ...JSON.parse(manifest()),
        ...extra,
      }),
    });
    const r = await runScript(script, f.fake, f.env, {
      args: ["ready_to_merge", "--summary", "S"],
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(
      "hatchward-outcome: the manifest has no assignmentId or task.externalTaskId",
    );
    expect(f.received).toEqual([]);
  }
});

test("never passes user text as a jq argument: inputs past the OS argument limit get exit 2 and the size message", async () => {
  const f = await fixture();
  // 49,152 ducks: at the details limit, 196,608 bytes, past Linux's 128 KiB
  // per-argument cap. 1.1 MB on stdin is past macOS's whole-argv cap too.
  const big = join(f.work, "ducks.md");
  await Bun.write(big, "🦆".repeat(49152));
  const details = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S", "--details-file", big],
  });
  expect(details.code).toBe(2);
  expect(details.stderr).toContain(
    "the runner accepts at most 65536. Cut at least",
  );
  const summary = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "-"],
    stdin: "x".repeat(1_100_000),
  });
  expect(summary.code).toBe(2);
  expect(summary.stderr).toContain(
    "hatchward-outcome: the summary is 1100000 characters; the limit is 4000",
  );
  expect(f.received).toHaveLength(0);
});

test("refuses a pull request URL or outcome name with a trailing newline, which jq's $ would let through", async () => {
  const f = await fixture();
  const pr = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge", "--summary", "S", "--pr", `${PR}\n`],
  });
  expect(pr.code).toBe(2);
  expect(pr.stderr).toContain(
    "hatchward-outcome: --pr must be a pull request URL",
  );
  const name = await runScript(script, f.fake, f.env, {
    args: ["ready_to_merge\n", "--summary", "S"],
  });
  expect(name.code).toBe(2);
  expect(name.stderr).toContain("is not an outcome name");
  expect(f.received).toHaveLength(0);
});
