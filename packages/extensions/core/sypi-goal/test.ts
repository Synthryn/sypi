import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import goal, { DEFAULT_GOAL_CONFIG, goalFromEntry, readGoalConfig } from "./index.js";

describe("sypi-goal", () => {
  it("writes one goal, persists it, and shares state with command", async () => {
    const harness = createHarness();
    await harness.load(goal);
    await harness.callTool("goal", { op: "write", text: "ship v1", criteria: "check green" });
    expect(harness.statuses.has("sypi-goal")).toBe(false);
    expect(harness.entries.some((entry) => entry.customType === "sypi.goal")).toBe(true);
    expect((await harness.callTool("goal", { op: "read" })).content[0]?.text).toContain(
      "check green",
    );
    await harness.runCommand("goal", "done");
    expect((await harness.callTool("goal", { op: "read" })).content[0]?.text).toBe(
      "no active goal",
    );
  });

  it("clears a goal through the tool without a runtime error", async () => {
    const harness = createHarness();
    await harness.load(goal);
    await harness.callTool("goal", { op: "write", text: "ship v1" });

    const result = await harness.callTool("goal", { op: "clear" });
    expect(result.content[0]?.text).toBe("goal cleared: ship v1");
    expect((await harness.callTool("goal", { op: "read" })).content[0]?.text).toBe(
      "no active goal",
    );
  });

  it("restores session goal and preserves it through compaction", async () => {
    const harness = createHarness();
    harness.entries.push({
      type: "custom",
      customType: "sypi.goal",
      data: { goal: { text: "restored", continuations: 3, criteria: "prove it" } },
    });
    await harness.load(goal);
    await harness.emit("session_start", { type: "session_start", reason: "resume" });
    expect(harness.statuses.has("sypi-goal")).toBe(false);
    await harness.emit("session_compact", { type: "session_compact" });
    expect(String(harness.sentMessages[0].content)).toContain("prove it");
  });

  it("uses host scoped settings to cap continuations and output tokens", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("goal", { maxContinuations: 1, maxOutputTokens: 10 });
    await harness.load(goal);
    await harness.callTool("goal", { op: "write", text: "bounded" });
    await harness.emit("agent_settled", { type: "agent_settled" });
    await harness.emit("agent_settled", { type: "agent_settled" });
    expect(harness.sentMessages).toHaveLength(1);
    expect(readGoalConfig({ readScopedSettings: () => ({ maxContinuations: -1 }) })).toEqual(
      DEFAULT_GOAL_CONFIG,
    );
  });

  it("steers active session from slash command and rejects malformed snapshots", async () => {
    const harness = createHarness();
    await harness.load(goal);
    const command = harness.commands.get("goal");
    if (command === undefined) throw new Error("goal command not registered");
    await command.handler("ship it", { ...harness.ctx, isIdle: () => false });
    expect(harness.sentMessages[0].options).toEqual({ deliverAs: "steer" });
    expect(
      goalFromEntry({ type: "custom", customType: "sypi.goal", data: { goal: { text: "" } } }),
    ).toBeUndefined();
  });
});
