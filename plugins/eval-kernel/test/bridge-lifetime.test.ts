import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { EvalConsumer, type Request } from "../src/consumer.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-eval-life-")));
const consumers: EvalConsumer[] = [];
afterAll(() => {
  for (const consumer of consumers) consumer.killAll();
  rmSync(workspace, { recursive: true, force: true });
});

const scope = (sessionId = "session"): PluginHostScope => ({
  runtimeId: "runtime",
  historyId: "history",
  sessionId,
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
});
const instance = { instanceId: "instance", profileId: "profile" } as PluginHostInstance;

const role = {
  origin: "local:test",
  packageId: "eval",
  contributionId: "run",
  roleId: "worker",
  revision: "role",
  label: "Worker",
  credentialReference: "credential",
  modelReference: "m",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const ref = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  submissionId: "submission",
  execution: {
    profileId: "profile",
    runId: "child",
    generation: "generation",
    configRevision: "rev",
  },
};
const snapshot = (rest: Record<string, unknown>) => ({
  child: ref,
  parent: ref,
  role,
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
  result: { revision: "v", text: "done" },
  ...rest,
});

/**
 * A host whose children end once `batch` of them are live at once, unless cancelled first; it counts
 * how many are live. With `held`, they also stay until the cell's later `tool.barrier()` call has
 * arrived, so a start past the limit, asked for before it, is counted first.
 */
function fake(config: Record<string, unknown>, batch = 1, held = false) {
  const barrier = Promise.withResolvers<void>();
  if (!held) barrier.resolve();
  const pending = new Map<string, () => void>();
  const ended = new Map<string, Promise<void>>();
  const log = { started: 0, live: 0, peak: 0, cancelled: [] as string[], jobs: [] as string[] };
  const actions = new Map<string, Record<string, unknown>>();
  let ids = 0;
  const finish = (id: string) => {
    if (pending.delete(id)) log.live--;
  };
  const execute = async (effect: Record<string, unknown>): Promise<unknown> => {
    switch (effect["kind"]) {
      case "child.roles":
        return {
          parentRunId: "run",
          contextRevision: "context",
          roles: [role],
          effectiveLimits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
        };
      case "child.start": {
        const id = `child-${++ids}`;
        log.started++;
        log.peak = Math.max(log.peak, ++log.live);
        const { promise, resolve } = Promise.withResolvers<void>();
        pending.set(id, resolve);
        ended.set(id, promise);
        if (log.live >= batch) {
          const live = [...pending.values()];
          void barrier.promise.then(() => setImmediate(() => live.forEach((end) => end())));
        }
        return snapshot({
          lifecycle: "running",
          outcome: null,
          result: null,
          child: { ...ref, execution: { ...ref.execution, runId: id } },
        });
      }
      case "child.await": {
        const id = String(effect["childRunId"]);
        await ended.get(id);
        finish(id);
        return snapshot({ child: { ...ref, execution: { ...ref.execution, runId: id } } });
      }
      case "child.status":
        return snapshot({ lifecycle: "running", outcome: null, result: null });
      case "child.cancel": {
        const id = String(effect["childRunId"]);
        log.cancelled.push(id);
        pending.get(id)?.();
        finish(id);
        return snapshot({ outcome: "interrupted" });
      }
      case "tool.catalog":
        barrier.resolve();
        return { tools: [] };
      case "job.register":
        log.jobs.push(String(effect["jobId"]));
        return {};
      default:
        throw new Error(`unexpected ${String(effect["kind"])}`);
    }
  };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "rev", configuration: { bridges: true, ...config } };
    if (method === "host.effect.admit") {
      const actionId = `a${++ids}`;
      actions.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "1", remainingMs: 20000 };
    }
    if (method === "host.effect.execute") {
      const effect = actions.get(String(params["actionId"])) as Record<string, unknown>;
      try {
        return { status: "completed", value: await execute(effect) };
      } catch (error) {
        return { status: "refused", reason: String(error) };
      }
    }
    throw new Error(`unexpected host call ${method}`);
  }) as Request;
  const consumer = new EvalConsumer(
    instance,
    request,
    { registrationId: "r", revision: "v" },
    workspace,
  );
  consumers.push(consumer);
  const js = (
    code: string,
    extra: Record<string, unknown> = {},
    signal?: AbortSignal,
    at = scope(),
  ) =>
    consumer.invoke(
      "occurrence",
      at,
      "eval.run",
      { language: "javascript", code, ...extra },
      30000,
      signal,
    ) as Promise<Record<string, unknown>>;
  return { consumer, js, log };
}

/** Asks for the children, then makes the barrier call behind them on the same channel. */
const asking = (children: string) =>
  `(async () => { const all = ${children}; await tool.barrier({}).catch(() => {}); console.log(await all); })()`;
const four = asking("Promise.all([1,2,3,4].map((n) => agent('t' + n)))");

describe("live children follow bridgeConcurrency", () => {
  it("never run more than the limit at once, however the cell asks", async () => {
    const limited = fake({ bridgeConcurrency: 2 }, 2, true);
    const result = await limited.js(four);
    expect(result["ok"]).toBe(true);
    expect(limited.log).toMatchObject({ started: 4, peak: 2 });
    const wide = fake({ bridgeConcurrency: 4 }, 4, true);
    expect((await wide.js(four))["ok"]).toBe(true);
    expect(wide.log).toMatchObject({ started: 4, peak: 4 });
  });
  it("hold one slot per child across two workpools", async () => {
    const pools = fake({ bridgeConcurrency: 2 }, 2, true);
    const code = asking("Promise.all([workpool(['a','b','c']), workpool(['d','e','f'])])");
    expect((await pools.js(code))["ok"]).toBe(true);
    expect(pools.log).toMatchObject({ started: 6, peak: 2 });
  });
});

describe("a cancelled cell stops its bridge calls", () => {
  const pool = "(async () => console.log(await workpool(['a','b','c','d','e','f'])))()";
  it("starts no queued lane and cancels the running children before it answers", async () => {
    const host = fake({ bridgeConcurrency: 2 }, Infinity);
    const stop = new AbortController();
    const cell = host.js(pool, {}, stop.signal);
    await eventually(() => expect(host.log.live).toBe(2));
    stop.abort();
    const result = await cell;
    expect(result["ok"]).toBe(false);
    expect(host.log.cancelled).toHaveLength(2);
    expect(host.log.started).toBe(2);
    expect(host.log.live).toBe(0);
  });
  it("lets the same cell finish and cancels nothing when it is not cancelled", async () => {
    const host = fake({ bridgeConcurrency: 2 }, 2);
    const result = await host.js(pool);
    expect(result["ok"]).toBe(true);
    expect(host.log).toMatchObject({ started: 6, cancelled: [] });
  });
  it("also cancels them when the cell times out", async () => {
    const host = fake({ bridgeConcurrency: 2 }, Infinity);
    // The cell's limit runs out only once both children are live, however slowly they started.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let cell: ReturnType<typeof host.js>;
    try {
      cell = host.js(pool, { timeoutSeconds: 1 });
      await eventually(() => expect(host.log.live).toBe(2));
      await vi.advanceTimersByTimeAsync(1000);
    } finally {
      vi.useRealTimers();
    }
    const result = await cell;
    expect(result).toMatchObject({ ok: false, timedOut: true });
    expect(host.log.cancelled).toHaveLength(2);
    expect(host.log.started).toBe(2);
  });
});

describe("background cells", () => {
  it("are stopped per session, with ids no other session shares", async () => {
    const host = fake({});
    const spin = "(async () => { await new Promise(() => {}); })()";
    const [a, b] = [scope("one"), scope("two")];
    await host.js(spin, { background: true }, undefined, a);
    await host.js(spin, { background: true }, undefined, b);
    const [first, second] = host.log.jobs as [string, string];
    expect(first).not.toBe(second);
    host.consumer.stopFromHost(first);
    const state = async (at: PluginHostScope, handle: string) =>
      String(
        (
          (await host.consumer.invoke("o", at, "eval.result", { handle }, 5000)) as Record<
            string,
            unknown
          >
        )["summary"],
      );
    await eventually(async () => expect(await state(a, first)).not.toContain("still running"));
    expect(await state(b, second)).toContain("still running");
  });
});
