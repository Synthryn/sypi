import { describe, expect, it } from "vitest";
import { readToolsFirst } from "../../../../apps/sypi/src/runtime/tool-reads.ts";

const envelope = (cursor: string, event: unknown) =>
  `${JSON.stringify({
    kind: "event",
    version: { major: 1, minor: 0 },
    identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
    cursor,
    event,
  })}\n`;
const ids = { clientId: "client-1", submissionId: "s-1", callId: "call-1" };
const started = envelope("1", {
  kind: "tool.started",
  ...ids,
  tool: "command",
  startedAt: 5,
  timeoutMs: 30000,
});

describe("readToolsFirst", () => {
  it("shows reply text only after the read owed to a tool call, in arrival order", async () => {
    const reads: (() => void)[] = [];
    const shown: string[] = [];
    const tools = readToolsFirst(
      () => new Promise<void>((release) => reads.push(release)),
      () => undefined,
    );
    tools.frame(started);
    expect(reads).toHaveLength(1);
    tools.after(() => shown.push("first"));
    tools.after(() => shown.push("second"));
    await new Promise((next) => setTimeout(next, 0));
    expect(shown).toEqual([]);
    reads.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    expect(shown).toEqual(["first", "second"]);
    tools.after(() => shown.push("idle"));
    expect(shown).toEqual(["first", "second", "idle"]);
  });

  it("shows at once when no tool event is owed a read", () => {
    const shown: string[] = [];
    const tools = readToolsFirst(
      () => Promise.reject(new Error("no read expected")),
      () => undefined,
    );
    tools.frame(envelope("1", { kind: "run.intent", ...ids, text: "x", source: "model" }));
    tools.after(() => shown.push("now"));
    expect(shown).toEqual(["now"]);
  });

  it("reads first for text that needs a read of its own, and keeps what follows behind it", async () => {
    const reads: (() => void)[] = [];
    const shown: string[] = [];
    const tools = readToolsFirst(
      () => new Promise<void>((release) => reads.push(release)),
      () => undefined,
    );
    tools.after((isRead) => isRead && shown.push("next round"));
    tools.after(() => shown.push("more of it"));
    expect(reads).toHaveLength(1);
    expect(shown).toEqual([]);
    reads.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    expect(shown).toEqual(["next round", "more of it"]);
  });
});
