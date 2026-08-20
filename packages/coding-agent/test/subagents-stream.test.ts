import { describe, expect, it } from "vitest";
import {
  PARENT_CANCEL,
  PERM_REQUEST,
  type ParentCancelMetadata,
  type PermDecision,
} from "../src/core/subagent-channel.ts";
import type { SubagentAgentDef } from "../src/core/subagent-facade.ts";
import { AgentManager, type ManagerDeps } from "../src/core/subagent-manager.ts";
import { extractTailLines } from "../src/core/subagent-stream.ts";

const DEF: SubagentAgentDef = { name: "coder", description: "d", prompt: "p" };

/** nf-fa chevron-right the tail prefixes tool actions with. */
const BULLET = String.fromCodePoint(0xf054);

function managerDeps(over: Partial<ManagerDeps>): ManagerDeps {
  return {
    repoRoot: "/repo",
    worktreeRoot: "/wt",
    git: async () => {},
    launch: () => ({ wait: new Promise<{ ok: boolean }>(() => {}), cancel: () => {} }),
    summarize: async () => "working",
    now: () => 1_000,
    idFor: (n) => `agent-${n + 1}`,
    onChange: () => {},
    ...over,
  };
}

/** A child `message_end` JSON line wrapping the given assistant content blocks. */
const line = (content: unknown[]): string =>
  JSON.stringify({ type: "message_end", message: { role: "assistant", content } });

describe("extractTailLines", () => {
  it("turns a tool call into a bulleted name + target", () => {
    const out = extractTailLines(
      line([{ type: "toolCall", id: "1", name: "read", arguments: { path: "core/x.ts" } }]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain(BULLET);
    expect(out[0]).toContain("read");
    expect(out[0]).toContain("core/x.ts");
  });

  it("emits assistant text and skips thinking / unknown blocks", () => {
    const out = extractTailLines(
      line([
        { type: "text", text: "Editing renderPill now" },
        { type: "thinking", thinking: "secret" },
        { type: "image", data: "..." },
      ]),
    );
    expect(out).toEqual(["Editing renderPill now"]);
  });

  it("preserves block order", () => {
    const out = extractTailLines(
      line([
        { type: "toolCall", id: "1", name: "bash", arguments: { command: "npm test" } },
        { type: "text", text: "done" },
      ]),
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("bash");
    expect(out[0]).toContain("npm test");
    expect(out[1]).toBe("done");
  });

  it("falls back to just the name when no target argument is present", () => {
    const out = extractTailLines(line([{ type: "toolCall", id: "1", name: "ls", arguments: {} }]));
    expect(out).toEqual([`${BULLET} ls`]);
  });

  it("flattens whitespace and caps long text", () => {
    expect(extractTailLines(line([{ type: "text", text: "a\n\n  b   c" }]))).toEqual(["a b c"]);
    const long = extractTailLines(line([{ type: "text", text: "x".repeat(200) }]));
    expect((long[0] ?? "").length).toBeLessThanOrEqual(100);
    expect(long[0] ?? "").toMatch(/…$/);
  });

  it("returns [] for non-assistant, non-message_end, and malformed lines", () => {
    expect(
      extractTailLines(
        JSON.stringify({ type: "message_end", message: { role: "user", content: [] } }),
      ),
    ).toEqual([]);
    expect(extractTailLines(JSON.stringify({ type: "message_start" }))).toEqual([]);
    expect(extractTailLines("not json")).toEqual([]);
    expect(extractTailLines("")).toEqual([]);
  });
});

describe("AgentManager — abort + tail", () => {
  it("renames and reorders live runs without changing their role task", async () => {
    const mgr = new AgentManager(managerDeps({}));
    const first = await mgr.spawn(DEF, "first task");
    const second = await mgr.spawn({ ...DEF, name: "reviewer" }, "second task");
    expect(mgr.rename(second.id, "  final reviewer  ")).toEqual({ ok: true });
    expect(mgr.reorder(second.id, -1)).toEqual({ ok: true });
    expect(mgr.list().map((record) => [record.name, record.task])).toEqual([
      ["final reviewer", "second task"],
      ["coder", "first task"],
    ]);
    expect(mgr.rename(first.id, " ")).toEqual({ ok: false, reason: "name is required" });
  });

  it("appendTail accumulates lines and caps the buffer", async () => {
    const mgr = new AgentManager(managerDeps({}));
    const r = await mgr.spawn(DEF, "task");
    mgr.appendTail(r.id, ["a", "b"]);
    mgr.appendTail(r.id, ["c"]);
    expect(mgr.status(r.id)?.tail).toEqual(["a", "b", "c"]);
    mgr.appendTail(
      r.id,
      Array.from({ length: 60 }, (_, i) => `x${i}`),
    );
    expect((mgr.status(r.id)?.tail ?? []).length).toBe(40);
  });

  it("wires the launcher's onTail into the record tail", async () => {
    let feed: ((lines: readonly string[]) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: (_r, _d, onTail) => {
          feed = onTail;
          return { wait: new Promise<{ ok: boolean }>(() => {}), cancel: () => {} };
        },
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    feed?.([`${BULLET} read x`]);
    expect(mgr.status(r.id)?.tail).toEqual([`${BULLET} read x`]);
  });

  it("keeps a settled run in recent history after a prune clears the live record", async () => {
    let settle: ((v: { ok: boolean; result?: string }) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean; result?: string }>((res) => {
            settle = res;
          }),
          cancel: () => {},
        }),
        pruneWorktree: async () => {},
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    settle?.({ ok: true, result: "final answer" });
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("done");
    expect(mgr.history().map((h) => h.id)).toContain(r.id);

    await mgr.prune(r.id);
    expect(mgr.status(r.id)).toBeUndefined(); // gone from the live set
    expect(mgr.history().map((h) => h.id)).toContain(r.id); // still in history
    expect(mgr.historyEntry(r.id)?.result).toBe("final answer"); // result reachable
  });

  it("cancel requests before killing and settles the agent as canceled", async () => {
    let settle: ((v: { ok: boolean }) => void) | undefined;
    let killed = false;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((res) => {
            settle = res;
          }),
          cancel: () => {
            killed = true;
            settle?.({ ok: false });
          },
        }),
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    expect(mgr.status(r.id)?.status).toBe("running");
    mgr.cancel(r.id);
    expect(killed).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("canceled");
    await expect(mgr.waitFor(r.id)).resolves.toMatchObject({ status: "canceled" });
  });

  it("writes typed cancellation metadata before graceful signal cancellation", async () => {
    let metadata: ParentCancelMetadata | undefined;
    let forced = false;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>(() => {}),
          cancel: () => {
            forced = true;
          },
          cancelWithMetadata: (next) => {
            metadata = next;
          },
        }),
      }),
    );
    const record = await mgr.spawn(DEF, "t");
    mgr.cancel(record.id);
    expect(metadata).toMatchObject({ type: PARENT_CANCEL });
    expect(metadata?.id).toMatch(/^cancel-/u);
    expect(forced).toBe(false);
  });

  it("retries cancellation when a custom handle throws", async () => {
    let settle: ((value: { ok: boolean }) => void) | undefined;
    let attempts = 0;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {},
          cancelWithMetadata: () => {
            attempts += 1;
            if (attempts === 1) throw new Error("transient cancel failure");
            settle?.({ ok: false });
          },
        }),
      }),
    );
    const record = await mgr.spawn(DEF, "t");

    mgr.cancel(record.id);
    expect(attempts).toBe(1);
    expect(mgr.status(record.id)?.status).toBe("running");

    mgr.cancel(record.id);
    expect(attempts).toBe(2);
    await expect(mgr.waitFor(record.id)).resolves.toMatchObject({ status: "canceled" });
  });

  it("publishes sequenced lifecycle events and replays them per run", async () => {
    let feed: ((lines: readonly string[]) => void) | undefined;
    let settle: ((v: { ok: boolean; result?: string }) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: (_r, _d, onTail) => {
          feed = onTail;
          return {
            wait: new Promise<{ ok: boolean; result?: string }>((resolve) => {
              settle = resolve;
            }),
            cancel: () => {},
          };
        },
      }),
    );
    const record = await mgr.spawn(DEF, "inspect task");
    const buffer = mgr.events(record.id);
    if (buffer === undefined) throw new Error("event buffer missing");
    const received: number[] = [];
    const subscription = buffer.subscribe((event) => received.push(event.sequence), { after: 1 });
    expect(subscription.replay.status).toBe("synced");
    expect(subscription.replay.events.map((event) => event.event.type)).toEqual(["status-changed"]);

    feed?.(["reading manager"]);
    settle?.({ ok: true, result: "finished" });
    await Promise.resolve();
    await Promise.resolve();

    expect(received).toEqual([2, 3, 4, 5]);
    expect(buffer.snapshot().map((event) => event.event.type)).toEqual([
      "started",
      "status-changed",
      "progress",
      "status-changed",
      "finished",
    ]);
    expect(buffer.replay(2).events.map((event) => event.event.type)).toEqual([
      "progress",
      "status-changed",
      "finished",
    ]);
    subscription.unsubscribe();
  });

  it("exposes a read-only manager stream and reports subscriber failures", async () => {
    let settle: ((v: { ok: boolean; result?: string }) => void) | undefined;
    const failures: Array<{ sequence: number; phase: "replay" | "live"; error: unknown }> = [];
    const mgr = new AgentManager(
      managerDeps({
        onDeliveryError: (failure) =>
          failures.push({ sequence: failure.sequence, phase: failure.phase, error: failure.error }),
        launch: () => ({
          wait: new Promise<{ ok: boolean; result?: string }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {},
        }),
      }),
    );
    const record = await mgr.spawn(DEF, "settle task");
    const stream = mgr.events(record.id);
    if (stream === undefined) throw new Error("event stream missing");

    expect("publish" in stream).toBe(false);
    stream.subscribe(
      () => {
        throw new Error("stream subscriber failed");
      },
      { after: 0 },
    );

    settle?.({ ok: true, result: "finished" });
    await expect(mgr.waitFor(record.id)).resolves.toMatchObject({ status: "done" });
    expect(failures.map(({ sequence, phase }) => ({ sequence, phase }))).toEqual([
      { sequence: 1, phase: "replay" },
      { sequence: 2, phase: "replay" },
      { sequence: 3, phase: "live" },
      { sequence: 4, phase: "live" },
    ]);
    expect(failures[0]?.error).toEqual(new Error("stream subscriber failed"));
  });

  it("does not resurrect a record that settled while its permission dialog was open", async () => {
    let receive: ((message: { type: string; id: string; query: unknown }) => void) | undefined;
    let settleChild: ((v: { ok: boolean }) => void) | undefined;
    let resolveDialog: ((decision: PermDecision) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: (_r, _d, _onTail, onControl) => {
          receive = onControl as typeof receive;
          return {
            wait: new Promise<{ ok: boolean }>((res) => {
              settleChild = res;
            }),
            cancel: () => {},
          };
        },
        onPermissionRequest: () =>
          new Promise((res) => {
            resolveDialog = res;
          }),
      }),
    );
    const r = await mgr.spawn(DEF, "t");
    receive?.({ type: PERM_REQUEST, id: "p1", query: { tool: "bash" } });
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("needs-approval");

    // The child is killed (or exits on its own) while the owner's permission
    // dialog is still open.
    settleChild?.({ ok: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("failed");

    // The dialog now resolves — this must not flip the settled record back
    // to "running".
    resolveDialog?.("deny");
    await Promise.resolve();
    await Promise.resolve();
    expect(mgr.status(r.id)?.status).toBe("failed");
  });

  it("bounds active children and reserves a ticket exclusively", async () => {
    const limited = new AgentManager(managerDeps({ maxConcurrent: 1 }));
    await limited.spawn(DEF, "first");
    await expect(limited.spawn(DEF, "second")).rejects.toThrow(/concurrency limit/);

    const ticketed = new AgentManager(managerDeps({ maxConcurrent: 2 }));
    await ticketed.spawn(DEF, "first", { ticket: "release-42" });
    await expect(ticketed.spawn(DEF, "second", { ticket: " RELEASE-42 " })).rejects.toThrow(
      /already owned/,
    );
  });

  it("records launch failure and cleans up an isolated worktree", async () => {
    const pruned: string[] = [];
    const mgr = new AgentManager(
      managerDeps({
        launch: () => {
          throw new Error("child executable missing");
        },
        pruneWorktree: async (record) => {
          pruned.push(record.id);
        },
      }),
    );
    await expect(mgr.spawn(DEF, "task", { worktree: true })).rejects.toThrow(
      "child executable missing",
    );
    expect(mgr.status("agent-1")?.status).toBe("failed");
    expect(mgr.status("agent-1")?.result).toContain("launch failed");
    expect(pruned).toEqual(["agent-1"]);
  });

  it("cancels on shutdown without deleting an isolated worktree", async () => {
    let settle: ((value: { ok: boolean }) => void) | undefined;
    let cancelled = false;
    const pruned: string[] = [];
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {
            cancelled = true;
          },
        }),
        pruneWorktree: async (record) => {
          pruned.push(record.id);
        },
        shutdownWaitMs: 100,
      }),
    );
    await mgr.spawn(DEF, "task", { worktree: true });
    const shuttingDown = mgr.shutdown();
    expect(cancelled).toBe(true);
    expect(pruned).toEqual([]);
    settle?.({ ok: false });
    await shuttingDown;
    expect(mgr.status("agent-1")?.status).toBe("canceled");
    expect(pruned).toEqual([]);
  });

  it("releases an aborted waiter before the child settles", async () => {
    let settle: ((value: { ok: boolean }) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {},
        }),
      }),
    );
    await mgr.spawn(DEF, "task");
    const abort = new AbortController();
    const pending = mgr.waitFor("agent-1", abort.signal);
    abort.abort();
    expect(await pending).toBeUndefined();
    settle?.({ ok: true });
    await Promise.resolve();
    expect(mgr.status("agent-1")?.status).toBe("done");
  });

  it("serializes merge and prune for one finished agent", async () => {
    let settle: ((value: { ok: boolean }) => void) | undefined;
    let releaseMerge: ((value: { ok: boolean }) => void) | undefined;
    const mgr = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {},
        }),
        mergeWorktree: () =>
          new Promise<{ ok: boolean }>((resolve) => {
            releaseMerge = resolve;
          }),
        pruneWorktree: async () => {},
      }),
    );
    await mgr.spawn(DEF, "task", { worktree: true });
    settle?.({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    const merging = mgr.merge("agent-1");
    await Promise.resolve();
    expect(await mgr.prune("agent-1")).toEqual({
      ok: false,
      reason: "agent finalization already in progress",
    });
    releaseMerge?.({ ok: true });
    expect((await merging).ok).toBe(true);
  });
});
