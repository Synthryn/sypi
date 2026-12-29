import { describe, expect, it, vi } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { io, ndjson, run, start } from "./harness.ts";
import { eventually } from "../../../helpers/eventually.ts";

type Runtime = Awaited<ReturnType<typeof start>>;

/**
 * The real runtime with its MCP consent source replaced: the test raises prompts by hand (as the
 * runtime's `runtime.mcp.approval.pending` notice would) and sees what the run answered.
 */
function withPrompts(runtime: Runtime, refuseAllow = false) {
  const listeners: Array<(approval: ControlObject) => void> = [];
  const decided: Array<[string, boolean]> = [];
  let client: ClientStore | undefined;
  const open: Runtime["open"] = async (options, env, store) => {
    client = store;
    const session = await runtime.open(options, env, store);
    const { control } = session;
    const { hostTools } = control;
    if (hostTools === undefined) throw new Error("the runtime offers no host-tool control");
    // Not a spread: the session's `sessionId` is read live.
    return Object.assign(Object.create(session) as typeof session, {
      control: {
        ...control,
        hostTools: {
          ...hostTools,
          onApproval: (listener: (approval: ControlObject) => void) => {
            listeners.push(listener);
            return () => void listeners.splice(listeners.indexOf(listener), 1);
          },
          decide: (approval: ControlObject, allow: boolean) => {
            decided.push([approval["approvalId"] as string, allow]);
            return Promise.resolve(
              refuseAllow && allow ? { ok: false, reason: "the prompt is gone" } : { ok: true },
            );
          },
        },
      },
    });
  };
  const runId = (): string => {
    client?.flush();
    const running = Object.values(client?.get().entities.runs ?? {}).find(
      (candidate) => candidate.status === "running",
    );
    expect(running).toBeDefined();
    return running?.id ?? "";
  };
  /** A prompt for a configured server's tool; `owner` makes it a host tool's. */
  const raise = (id: string, extra: ControlObject = {}, runOf = runId()): void => {
    const approval = {
      approvalId: id,
      tool: "search",
      arguments: { query: "otter" },
      execution: { runId: runOf },
      selector: { family: "mcp", serverIdentity: "sha256:docs", tool: "search" },
      ...extra,
    };
    for (const listener of listeners.slice()) listener(approval);
  };
  /** Every run the current client knows, finished ones included. */
  const runIds = (): string[] => {
    client?.flush();
    return Object.keys(client?.get().entities.runs ?? {});
  };
  return { runtime: { ...runtime, open }, raise, decided, runId, runIds };
}

const running = async (session: ReturnType<typeof ndjson>): Promise<void> => {
  await session.next({ type: "ready" });
  session.input.send({ type: "prompt", text: "hang forever" });
};
const started = async (rig: ReturnType<typeof withPrompts>): Promise<void> => {
  await eventually(() => rig.runId());
};

const MAX_TIME = "3600";

/**
 * The run's `--max-time` limit, fired by the test: a short real one races the run's start-up.
 * Call before the run; the returned function ends it.
 */
function heldMaxTime(): () => void {
  const timers = vi.spyOn(globalThis, "setTimeout");
  return () => {
    const limit = timers.mock.calls.find(([, ms]) => ms === Number(MAX_TIME) * 1000);
    timers.mockRestore();
    expect(limit).toBeDefined();
    limit?.[0]();
  };
}

describe("sypi --mode ndjson MCP consent", () => {
  it("asks the caller for a configured server's tool, and an allow or a deny reaches the runtime", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime);
    await running(session);
    await started(rig);
    rig.raise("p1");
    const request = await session.next({ type: "approval_request", approvalId: "p1" });
    expect(request).toMatchObject({
      tool: "search",
      scope: "once",
      arguments: '{"query":"otter"}',
    });
    session.input.send({ type: "approval_answer", id: 1, approvalId: "p1", choice: "once" });
    await session.next({ type: "response", command: "approval_answer", id: 1 });
    rig.raise("p2");
    await session.next({ type: "approval_request", approvalId: "p2" });
    session.input.send({ type: "approval_answer", approvalId: "p2", choice: "deny" });
    await eventually(() =>
      expect(rig.decided).toEqual([
        ["p1", true],
        ["p2", false],
      ]),
    );
    session.input.send({ type: "stop" });
    session.input.end();
    await session.finished;
  });

  it("refuses 'always' by name and leaves the prompt waiting", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime);
    await running(session);
    await started(rig);
    rig.raise("p1");
    await session.next({ type: "approval_request", approvalId: "p1" });
    session.input.send({ type: "approval_answer", approvalId: "p1", choice: "always" });
    await session.next({
      type: "error",
      message: 'approval_answer: "always" is not offered for an MCP tool; answer once or deny',
    });
    expect(rig.decided).toEqual([]);
    session.input.end();
    await session.finished;
  });

  it("ignores a prompt for another run, and a host tool's prompt", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime);
    await running(session);
    await started(rig);
    rig.raise("elsewhere", {}, "someone-elses-run");
    rig.raise("hosted", { owner: "connection-1" });
    rig.raise("own");
    await session.next({ type: "approval_request", approvalId: "own" });
    expect(session.events.filter((event) => event["type"] === "approval_request")).toHaveLength(1);
    session.input.end();
    await session.finished;
  });

  it("ignores a prompt for a run the session had before this prompt, --allow or not", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime, ["--allow", "fetch"]);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", text: "first question" });
    await session.next({ type: "done" });
    const [earlier] = rig.runIds();
    expect(earlier).toBeDefined();
    session.input.send({ type: "prompt", text: "hang forever" });
    await eventually(() => expect(rig.runIds()).toHaveLength(2));
    rig.raise("earlier", {}, earlier);
    rig.raise("earlier-allowed", { tool: "fetch" }, earlier);
    rig.raise("own");
    await session.next({ type: "approval_request", approvalId: "own" });
    expect(session.events.filter((event) => event["type"] === "approval_request")).toHaveLength(1);
    expect(rig.decided).toEqual([]);
    session.input.send({ type: "stop" });
    session.input.end();
    await session.finished;
  });

  it("reports an --allow answer the runtime refused, then denies and stops", async () => {
    const rig = withPrompts(await start(), true);
    const session = ndjson(rig.runtime, ["--allow", "search"]);
    await running(session);
    await started(rig);
    rig.raise("p1");
    await session.next({ type: "error", message: "approval p1: the prompt is gone" });
    await eventually(() =>
      expect(rig.decided).toEqual([
        ["p1", true],
        ["p1", false],
      ]),
    );
    await session.next({ type: "done", ok: false });
    session.input.end();
    expect(await session.finished).toBe(1);
  });

  it("approves up front what --allow names, without asking the caller", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime, ["--allow", "search"]);
    await running(session);
    await started(rig);
    rig.raise("p1");
    await eventually(() => expect(rig.decided).toEqual([["p1", true]]));
    expect(session.events.some((event) => event["type"] === "approval_request")).toBe(false);
    session.input.send({ type: "stop" });
    session.input.end();
    await session.finished;
  });

  it("denies and stops when the caller's input has ended", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime);
    await running(session);
    await started(rig);
    session.input.end();
    rig.raise("late");
    await eventually(() => expect(rig.decided).toEqual([["late", false]]));
    await session.next({ type: "done", ok: false });
    await session.finished;
  });

  it("denies and stops on a prompt that arrives after the caller's input has ended", async () => {
    const rig = withPrompts(await start());
    const session = ndjson(rig.runtime);
    await running(session);
    await started(rig);
    session.input.end();
    await session.input.readToEnd;
    // The run's loop sees the end a few microtasks later.
    await new Promise((resolve) => setImmediate(resolve));
    rig.raise("late");
    await eventually(() => expect(rig.decided).toEqual([["late", false]]));
    await session.next({ type: "done", ok: false });
    await session.finished;
  });
});

describe("sypi --print MCP consent", () => {
  it("refuses a configured server's tool at once, naming the tool and the server", async () => {
    const rig = withPrompts(await start());
    const streams = io();
    const finished = run(rig.runtime, ["--print", "hang forever"], streams);
    await started(rig);
    rig.raise("p1");
    expect(await finished).toBe(4);
    expect(rig.decided).toEqual([["p1", false]]);
    expect(streams.err).toContain(
      'MCP tool "search" on server "sha256:docs" needs approval; headless runs never approve for you: allow it once with --allow search',
    );
  });

  it("names the server by its configured name, not the connection's digest", async () => {
    const rig = withPrompts(await start());
    const streams = io();
    const finished = run(rig.runtime, ["--print", "hang forever"], streams);
    await started(rig);
    rig.raise("p1", { serverName: "docs" });
    expect(await finished).toBe(4);
    expect(streams.err).toContain('MCP tool "search" on server "docs" needs approval');
  });

  it("leaves alone a prompt for a run the continued session already had", async () => {
    const rig = withPrompts(await start());
    expect(await run(rig.runtime, ["--print", "first question"], io())).toBe(0);
    const [earlier] = rig.runIds();
    expect(earlier).toBeDefined();
    const endRun = heldMaxTime();
    const streams = io();
    const finished = run(
      rig.runtime,
      ["--print", "hang forever", "--continue=last", "--allow", "fetch", "--max-time", MAX_TIME],
      streams,
    );
    await started(rig);
    expect(rig.runIds()).toContain(earlier);
    rig.raise("earlier", {}, earlier);
    rig.raise("earlier-allowed", { tool: "fetch" }, earlier);
    endRun();
    await finished;
    expect(rig.decided).toEqual([]);
    expect(streams.err).not.toContain("needs approval");
  });

  it("fails naming the tool when the runtime refuses an --allow answer", async () => {
    const rig = withPrompts(await start(), true);
    const streams = io();
    const finished = run(rig.runtime, ["--print", "hang forever", "--allow", "search"], streams);
    await started(rig);
    rig.raise("p1");
    expect(await finished).toBe(4);
    expect(rig.decided).toEqual([
      ["p1", true],
      ["p1", false],
    ]);
    expect(streams.err).toContain('approval for MCP tool "search" failed: the prompt is gone');
  });

  it("lets --allow approve it", async () => {
    const rig = withPrompts(await start());
    const endRun = heldMaxTime();
    const streams = io();
    // The model never answers, so --max-time ends the run once the prompt was answered.
    const finished = run(
      rig.runtime,
      ["--print", "hang forever", "--allow", "search", "--max-time", MAX_TIME],
      streams,
    );
    await started(rig);
    rig.raise("p1");
    await eventually(() => expect(rig.decided).toEqual([["p1", true]]));
    endRun();
    await finished;
    expect(streams.err).not.toContain("needs approval");
  });
});
