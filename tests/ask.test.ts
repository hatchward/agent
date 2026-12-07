import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFakeBin, runScript } from "./lib/fakes";

// hatchward-ask sends one `ask` action (core's AG-UI stage 3 spec §4.1) to the
// runner's action socket. These tests stand a real HTTP server on a Unix
// socket in the runner's place and run the script with the real curl and jq,
// so the assertions are on the request the runner receives.
const script = join(import.meta.dir, "../hatchward-ask.sh");
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const ASSIGNMENT = "10000000-0000-4000-8000-000000000001";
const TASK = "50000000-0000-4000-8000-000000000001";

function manifest(extra: Record<string, unknown> = { questions: {} }) {
  return JSON.stringify({
    assignmentId: ASSIGNMENT,
    agent: { prompt: "Deliver the task." },
    task: { externalTaskId: TASK, fields: [{ field: "title", value: "T" }] },
    ...extra,
  });
}

interface Received {
  method: string;
  path: string;
  contentType: string | null;
  body: unknown;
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
  const work = await mkdtemp(join(tmpdir(), "hw-ask-"));
  cleanups.push(() => rm(fake.root, { force: true, recursive: true }));
  cleanups.push(() => rm(work, { force: true, recursive: true }));
  await Bun.write(join(work, "manifest.json"), options.manifest ?? manifest());
  const socket = join(work, "actions.sock");
  const received: Received[] = [];
  if (options.socket !== false) {
    const server = Bun.serve({
      unix: socket,
      async fetch(request) {
        received.push({
          method: request.method,
          path: new URL(request.url).pathname,
          contentType: request.headers.get("content-type"),
          body: await request.json(),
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

test("posts one ask action, built from the manifest, and tells the agent to stop", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, f.env, {
    args: ["Which", "staging database should the migration target?"],
  });
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(r.stdout).toContain("Question sent.");
  expect(r.stdout).toContain(
    "Stop now: make no more changes and end your turn.",
  );
  expect(f.received).toHaveLength(1);
  const [request] = f.received;
  expect(request?.method).toBe("POST");
  expect(request?.path).toBe("/v1/actions");
  expect(request?.contentType).toBe("application/json");
  const body = request?.body as Record<string, unknown>;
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
  expect(body.action).toBe("ask");
  expect(body.input).toEqual({
    question: "Which staging database should the migration target?",
  });
  expect(body.operationId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
});

test("reads the question from stdin when given no arguments, keeping its lines and trimming its ends", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, f.env, {
    stdin: "\n  Which database?\nIt's \"staging\" or 'prod'.\n\n",
  });
  expect(r.code).toBe(0);
  const body = f.received[0]?.body as { input: unknown };
  expect(body.input).toEqual({
    question: "Which database?\nIt's \"staging\" or 'prod'.",
  });
});

test("gives every ask its own operation ID", async () => {
  const f = await fixture();
  await runScript(script, f.fake, f.env, { args: ["One?"] });
  await runScript(script, f.fake, f.env, { args: ["Two?"] });
  const ids = f.received.map(
    (r) => (r.body as { operationId: string }).operationId,
  );
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
});

test("exits 1 with the runner's reason when the runner refuses the question", async () => {
  const f = await fixture({ status: 409, reply: "action rejected\n" });
  const r = await runScript(script, f.fake, f.env, { args: ["A second one?"] });
  expect(r.code).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "hatchward-ask: the runner refused the question (HTTP 409: action rejected). A run can ask only once. Carry on without asking.",
  );
  expect(f.received).toHaveLength(1);
});

test("exits 2 and sends nothing when the run is not offered questions", async () => {
  const f = await fixture({ manifest: manifest({}) });
  const r = await runScript(script, f.fake, f.env, { args: ["Anything?"] });
  expect(r.code).toBe(2);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain(
    "hatchward-ask: this run is not offered questions; carry on without asking",
  );
  expect(f.received).toHaveLength(0);
});

test("exits 2 and sends nothing for an empty question", async () => {
  const f = await fixture();
  const r = await runScript(script, f.fake, f.env, { args: [" \n\t "] });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("hatchward-ask: the question is empty");
  expect(f.received).toHaveLength(0);
});

test("counts the 2,000-character limit in Unicode code points", async () => {
  const f = await fixture();
  // 2,000 code points, 8,000 UTF-8 bytes: within the limit.
  const atLimit = "🦆".repeat(2000);
  const ok = await runScript(script, f.fake, f.env, { args: [atLimit] });
  expect(ok.code).toBe(0);
  expect(f.received[0]?.body).toMatchObject({
    input: { question: atLimit },
  });
  const over = await runScript(script, f.fake, f.env, {
    args: [`${atLimit}x`],
  });
  expect(over.code).toBe(2);
  expect(over.stderr).toContain(
    "hatchward-ask: the question is 2001 characters; the limit is 2000",
  );
  expect(f.received).toHaveLength(1);
});

test("exits 2 when there is no manifest or no action socket", async () => {
  const f = await fixture({ socket: false });
  const noSocket = await runScript(script, f.fake, f.env, { args: ["Q?"] });
  expect(noSocket.code).toBe(2);
  expect(noSocket.stderr).toContain(
    `hatchward-ask: no action socket at ${f.socket}`,
  );
  await rm(join(f.work, "manifest.json"));
  const noManifest = await runScript(script, f.fake, f.env, { args: ["Q?"] });
  expect(noManifest.code).toBe(2);
  expect(noManifest.stderr).toContain(
    `hatchward-ask: no execution manifest at ${join(f.work, "manifest.json")}`,
  );
});

test("uses the run directory's actions.sock when the runner names no socket", async () => {
  const f = await fixture();
  const r = await runScript(
    script,
    f.fake,
    { AGENT_RUN_DIR: f.work },
    { args: ["Q?"] },
  );
  expect(r.code).toBe(0);
  expect(f.received).toHaveLength(1);
});
