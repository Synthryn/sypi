import { describe, expect, it } from "vitest";
import { DebugTraceRecorder } from "../src/core/debug-trace.ts";

describe("DebugTraceRecorder", () => {
  it("records useful timings without retaining prompt, argument, or result content", () => {
    let now = 1_000;
    const recorder = new DebugTraceRecorder({ now: () => now });
    const userMessage = { role: "user" as const, content: "secret prompt", timestamp: now };

    recorder.record({ type: "agent_start" });
    now += 10;
    recorder.record({ type: "turn_start" });
    recorder.record({ type: "message_start", message: userMessage });
    now += 10;
    recorder.record({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "read",
      args: { secret: "do not retain" },
    });
    now += 25;
    recorder.record({
      type: "tool_execution_end",
      toolCallId: "tool-1",
      toolName: "read",
      result: { content: [], details: { secret: "do not retain" } },
      isError: false,
    });
    now += 5;
    recorder.record({
      type: "turn_end",
      message: userMessage,
      toolResults: [],
    });
    recorder.record({ type: "agent_end", messages: [], willRetry: false });
    recorder.record({ type: "agent_settled" });

    const trace = recorder.snapshot();
    const history = recorder.snapshotHistory();
    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain("secret prompt");
    expect(serialized).not.toContain("do not retain");
    expect(trace[0]?.label).toBe("agent settled");
    expect(trace.find((entry) => entry.label === "tool ended")?.durationMs).toBe(25);
    expect(trace.find((entry) => entry.label === "turn ended")?.durationMs).toBe(40);
    expect(trace.find((entry) => entry.label === "tool ended")?.detail).toBe("read");
    expect(history).toHaveLength(trace.length);
  });

  it("keeps only the current turn when a run advances", () => {
    let now = 2_000;
    const recorder = new DebugTraceRecorder({ now: () => now });
    const firstMessage = { role: "user" as const, content: "one", timestamp: now };

    recorder.record({ type: "agent_start" });
    recorder.record({ type: "turn_start" });
    recorder.record({ type: "turn_end", message: firstMessage, toolResults: [] });
    now += 10;
    recorder.record({ type: "turn_start" });

    const trace = recorder.snapshot();
    expect(trace.map((entry) => entry.label)).toEqual(["turn started", "agent run started"]);
    expect(recorder.snapshotHistory().map((entry) => entry.label)).toEqual([
      "turn started",
      "turn ended",
      "turn started",
      "agent run started",
    ]);
  });

  it("bounds session history separately from the current-turn view", () => {
    let now = 3_000;
    const recorder = new DebugTraceRecorder({ now: () => now, limit: 2 });
    const firstMessage = { role: "user" as const, content: "one", timestamp: now };

    recorder.record({ type: "agent_start" });
    recorder.record({ type: "turn_start" });
    now += 1;
    recorder.record({ type: "turn_end", message: firstMessage, toolResults: [] });
    recorder.record({ type: "turn_start" });
    now += 1;
    recorder.record({
      type: "turn_end",
      message: { role: "user" as const, content: "two", timestamp: now },
      toolResults: [],
    });

    expect(recorder.snapshot()).toHaveLength(2);
    expect(recorder.snapshotHistory()).toHaveLength(5);
  });
});
