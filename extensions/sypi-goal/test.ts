import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { beforeEach, describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

describe("sypi-goal", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("write sets footer status and persists a session entry", async () => {
    const result = await h.callTool("goal", {
      op: "write",
      text: "ship v1",
      criteria: "check green",
    });
    expect(result.isError).not.toBe(true);
    expect(h.statuses.get("sypi-goal")).toBe(" ship v1");
    const entry = h.entries.find((e) => e.customType === "sypi.goal");
    expect(entry).toBeDefined();
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toContain("ship v1");
    expect(read.content[0]?.text).toContain("check green");
  });

  it("re-engages a settled agent while the goal is active", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown };
    expect(String(message.content)).toContain("ship v1");
    expect(String(message.content)).toContain("goal op:clear");
  });

  it("clear removes the footer and stops continuations", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.callTool("goal", { op: "clear" });
    expect(h.statuses.has("sypi-goal")).toBe(false);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(0);
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toBe("no active goal");
  });

  it("restores the goal from session entries on session_start", async () => {
    h.entries.push({
      type: "custom",
      customType: "sypi.goal",
      data: { goal: { text: "restored goal", continuations: 3 } },
    });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(h.statuses.get("sypi-goal")).toBe(" restored goal");
  });

  it("re-injects the active goal on session_compact so it survives a lossy summary", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1", criteria: "check green" });
    await h.emit("session_compact", {
      type: "session_compact",
      compactionEntry: { type: "compaction", summary: "unrelated summary" },
    });
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown };
    expect(String(message.content)).toContain("ship v1");
    expect(String(message.content)).toContain("check green");
  });

  it("does not re-inject on session_compact when no goal is active", async () => {
    await h.emit("session_compact", {
      type: "session_compact",
      compactionEntry: { type: "compaction", summary: "unrelated summary" },
    });
    expect(h.sentMessages.length).toBe(0);
  });

  it("caps continuations so a stuck goal cannot loop forever", async () => {
    await h.callTool("goal", { op: "write", text: "endless" });
    for (let i = 0; i < 60; i += 1) {
      await h.emit("agent_settled", { type: "agent_settled" });
    }
    expect(h.sentMessages.length).toBe(50);
  });

  it("honors goal.maxContinuations from the profile and rejects a bad value", async () => {
    writeProfile({ name: "personal", goal: { maxContinuations: 2 } });
    await h.callTool("goal", { op: "write", text: "endless" });
    for (let i = 0; i < 6; i += 1) {
      await h.emit("agent_settled", { type: "agent_settled" });
    }
    expect(h.sentMessages.length).toBe(2);
    // An invalid cap falls back to the default, not to zero.
    writeProfile({ name: "personal", goal: { maxContinuations: -5 } });
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(3);
  });

  it("honors goal.maxOutputTokens from the profile", async () => {
    writeProfile({ name: "personal", goal: { maxOutputTokens: 1_000 } });
    await h.callTool("goal", { op: "write", text: "token hog" });
    h.entries.push({
      type: "message",
      message: { role: "assistant", usage: { output: 2_000 } },
    } as unknown as (typeof h.entries)[number]);
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(0);
  });

  it("stops re-engaging once output tokens since goal-write exceed the budget", async () => {
    await h.callTool("goal", { op: "write", text: "token hog" });
    // First settle re-engages (baseline 0, no spend yet).
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(1);
    // Simulate a huge assistant turn (over the 400k output budget).
    h.entries.push({
      type: "message",
      message: { role: "assistant", usage: { output: 500_000 } },
    } as unknown as (typeof h.entries)[number]);
    // Next settle sees the budget tripped → no further continuation.
    await h.emit("agent_settled", { type: "agent_settled" });
    expect(h.sentMessages.length).toBe(1);
  });

  it("rejects write without text", async () => {
    const result = await h.callTool("goal", { op: "write" });
    expect(result.isError).toBe(true);
  });

  it("/goal with no args and no goal reports no goal", async () => {
    await h.runCommand("goal");
    expect(h.notifications.at(-1)?.message).toBe("no goal");
  });

  it("/goal <text> sets the goal — footer, entry, and the tool all see it", async () => {
    await h.runCommand("goal", "ship v2");
    expect(h.statuses.get("sypi-goal")).toBe(" ship v2");
    expect(h.entries.some((e) => e.customType === "sypi.goal")).toBe(true);
    expect(h.notifications.at(-1)?.message).toBe("goal set: ship v2");
    // Same state as the tool: op:read reflects the command-set goal.
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toContain("ship v2");
  });

  it("/goal with no args shows a goal (and criteria) set via the tool", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1", criteria: "check green" });
    await h.runCommand("goal");
    const shown = h.notifications.at(-1)?.message ?? "";
    expect(shown).toContain("ship v1");
    expect(shown).toContain("check green");
  });

  it("/goal clear removes the footer and the tool sees no goal", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.runCommand("goal", "clear");
    expect(h.statuses.has("sypi-goal")).toBe(false);
    expect(h.notifications.at(-1)?.message).toBe("goal cleared: ship v1");
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toBe("no active goal");
  });

  it("/goal done also clears the active goal", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.runCommand("goal", "done");
    expect(h.statuses.has("sypi-goal")).toBe(false);
    const read = await h.callTool("goal", { op: "read" });
    expect(read.content[0]?.text).toBe("no active goal");
  });

  it("/goal clear on an empty goal reports nothing was active", async () => {
    await h.runCommand("goal", "clear");
    expect(h.notifications.at(-1)?.message).toBe("no goal was active");
  });

  it("/goal <text> persists the goal AND immediately starts the turn (idle)", async () => {
    await h.runCommand("goal", "ship it");
    expect(h.entries.some((e) => e.customType === "sypi.goal")).toBe(true);
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown; options?: unknown };
    expect(message.content).toBe("ship it");
    expect(message.options).toBeUndefined();
  });

  it("/goal <text> uses deliverAs steer when the agent is streaming", async () => {
    const command = h.commands.get("goal");
    if (command === undefined) throw new Error("goal command not registered");
    const streamingCtx: ExtensionContext = { ...h.ctx, isIdle: () => false };
    await command.handler("ship it", streamingCtx);
    expect(h.sentMessages.length).toBe(1);
    const message = h.sentMessages[0] as { content?: unknown; options?: unknown };
    expect(message.content).toBe("ship it");
    expect(message.options).toEqual({ deliverAs: "steer" });
  });

  it("/goal clear and bare /goal never start a turn", async () => {
    await h.callTool("goal", { op: "write", text: "ship v1" });
    await h.runCommand("goal", "clear");
    await h.runCommand("goal");
    expect(h.sentMessages.length).toBe(0);
  });

  it("a command-set goal drives the same continuation loop as the tool", async () => {
    await h.runCommand("goal", "loop me");
    await h.emit("agent_settled", { type: "agent_settled" });
    // sentMessages[0] is the immediate turn-start from /goal itself; [1] is the continuation.
    expect(h.sentMessages.length).toBe(2);
    expect(String((h.sentMessages[1] as { content?: unknown }).content)).toContain("loop me");
  });
});
