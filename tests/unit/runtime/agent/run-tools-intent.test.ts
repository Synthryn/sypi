import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JournalScope } from "../../../../packages/runtime/src/storage/journal.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import {
  BatchActivity,
  derivedIntent,
  inFlightKey,
  RunTools,
} from "../../../../packages/runtime/src/agent/run-tools.ts";

const delegate = {
  alias: "t_0",
  plugin: { key: { packageId: "subagents", contributionId: "delegate-tool" } },
};

describe("derived intent of a package tool", () => {
  it("names the package, its tool, the role and the task, never the model-facing alias", () => {
    const text = derivedIntent({
      kind: "mcp-tool",
      binding: delegate,
      arguments: { role: "scout", task: "Find the greeting" },
    });
    expect(text).toBe("Call subagents delegate (scout): Find the greeting");
  });

  it("falls back to the package and tool names with no arguments, and keeps the alias for MCP tools", () => {
    expect(derivedIntent({ kind: "mcp-tool", binding: delegate })).toBe("Call subagents delegate");
    expect(derivedIntent({ kind: "mcp-tool", binding: { alias: "mcp_1" } })).toBe("Call mcp_1");
  });
});

describe("a call in flight", () => {
  it("names the package tool and keeps its arguments until the call settles", () => {
    const directory = mkdtempSync(join(tmpdir(), "inflight-"));
    try {
      const scope = { clientId: "c", submissionId: "s" } as unknown as JournalScope;
      const tools = new RunTools({ todos: new TodoStore(directory), heartbeatMs: 0 });
      const activity = new BatchActivity(tools, scope, () => undefined);
      activity.intent(
        "call-1",
        { kind: "mcp-tool", binding: delegate, arguments: { role: "scout" } },
        undefined,
      );
      expect(tools.inFlight.get(inFlightKey("s", "call-1"))).toEqual({
        kind: "mcp-tool",
        plugin: delegate.plugin.key,
        arguments: { role: "scout" },
      });
      activity.finish("call-1", { status: "completed" });
      expect(tools.inFlight.size).toBe(0);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

describe("a finished call", () => {
  it("reports its kind, outcome and what it wrote, and nothing for a call that never ran", () => {
    const directory = mkdtempSync(join(tmpdir(), "finished-"));
    try {
      const scope = { clientId: "c", submissionId: "s" } as unknown as JournalScope;
      const tools = new RunTools({ todos: new TodoStore(directory), heartbeatMs: 0 });
      const seen: object[] = [];
      tools.bind(
        scope,
        () => undefined,
        (call) => seen.push(call),
      );
      const activity = new BatchActivity(tools, scope, () => undefined);
      activity.intent("w", { kind: "write", path: "a.ts", content: "one\ntwo\n" }, undefined);
      activity.intent("r", { kind: "read", path: "a.ts" }, undefined);
      activity.intent("d", { kind: "edit", path: "b.ts", replacement: "x" }, undefined);
      activity.finish("w", { status: "completed" });
      activity.finish("r", { status: "completed" });
      activity.finish("d", { status: "denied", reason: "policy" });
      expect(seen).toMatchObject([
        { kind: "write", outcome: "completed", journaled: true, files: 1, lines: 2 },
        { kind: "read", outcome: "completed", journaled: false, files: 1, lines: 0 },
        { kind: "edit", outcome: "denied", journaled: true, files: 0, lines: 0 },
      ]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

describe("tool elapsed time", () => {
  it("leaves out the time the run waited for a person to decide an approval", async () => {
    const directory = mkdtempSync(join(tmpdir(), "elapsed-"));
    vi.useFakeTimers();
    try {
      const scope = { clientId: "c", submissionId: "s" } as unknown as JournalScope;
      const tools = new RunTools({ todos: new TodoStore(directory), heartbeatMs: 1000 });
      const events: { kind: string; elapsedMs?: number }[] = [];
      const activity = new BatchActivity(tools, scope, (event) => events.push(event));
      activity.intent("call-1", { kind: "mcp-tool", binding: delegate }, undefined);
      activity.start("call-1", null, "run");
      await vi.advanceTimersByTimeAsync(500);
      let approve!: (value: string) => void;
      const waiting = tools.awaitingApproval(
        "run",
        new Promise<string>((resolve) => {
          approve = resolve;
        }),
      );
      // The heartbeat during the wait shows the work done, not the wait.
      await vi.advanceTimersByTimeAsync(30_000);
      expect(events.filter((e) => e.kind === "tool.elapsed").at(-1)?.elapsedMs).toBe(500);
      approve("approved");
      await waiting;
      await vi.advanceTimersByTimeAsync(700);
      activity.finish("call-1", { status: "completed" });
      expect(events.find((e) => e.kind === "tool.finished")?.elapsedMs).toBe(1200);
    } finally {
      vi.useRealTimers();
      rmSync(directory, { recursive: true });
    }
  });
});
