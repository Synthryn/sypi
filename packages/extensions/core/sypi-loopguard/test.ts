import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../test/harness.ts";
import loopguard, {
  budgetBlockReason,
  createLoopDetector,
  createSpendMeter,
  DEFAULT_LOOPGUARD_CONFIG,
  hashString,
  loopBlockReason,
  readLoopguardConfig,
  toolCallSignature,
} from "./index.js";

function seedCost(entries: unknown[], total: number): void {
  entries.push({
    type: "message",
    message: { role: "assistant", provider: "deepseek", model: "test", usage: { cost: { total } } },
  });
}

describe("sypi-loopguard", () => {
  it("canonicalizes repeated calls and ages signatures out of its window", () => {
    expect(hashString("abc")).toBe(hashString("abc"));
    expect(toolCallSignature("bash", { command: "git  STATUS" })).toBe(
      toolCallSignature("bash", { command: "git status" }),
    );
    const detector = createLoopDetector(2, 3);
    expect(detector.check("a")).toBe(false);
    expect(detector.check("a")).toBe(false);
    expect(detector.check("a")).toBe(true);
    detector.check("b");
    detector.check("c");
    expect(detector.check("a")).toBe(false);
  });

  it("reads host-scoped settings and clamps an unreachable repeat limit", () => {
    expect(readLoopguardConfig({ readScopedSettings: () => undefined })).toEqual(
      DEFAULT_LOOPGUARD_CONFIG,
    );
    expect(
      readLoopguardConfig({
        readScopedSettings: () => ({ window: 2, repeatLimit: 99, budgetUsd: 1.5 }),
      }),
    ).toEqual({ window: 2, repeatLimit: 3, budgetUsd: 1.5 });
  });

  it("incrementally accounts for spend and blocks repeat calls, not reads", async () => {
    const meter = createSpendMeter();
    const entries: unknown[] = [];
    seedCost(entries, 0.4);
    expect(meter.spend(entries, () => false)).toBeCloseTo(0.4);
    seedCost(entries, 0.6);
    expect(meter.spend(entries, () => false)).toBeCloseTo(1);

    const harness = createHarness();
    harness.scopedSettings.set("loopguard", { repeatLimit: 2, budgetUsd: 1 });
    await harness.load(loopguard);
    expect(
      await harness.emitToolCall({ toolName: "read", toolCallId: "r1", input: { path: "a.ts" } }),
    ).toBeUndefined();
    expect(
      await harness.emitToolCall({ toolName: "read", toolCallId: "r2", input: { path: "a.ts" } }),
    ).toBeUndefined();
    expect(
      await harness.emitToolCall({ toolName: "bash", toolCallId: "b1", input: { command: "pwd" } }),
    ).toBeUndefined();
    expect(
      (
        await harness.emitToolCall({
          toolName: "bash",
          toolCallId: "b2",
          input: { command: "pwd" },
        })
      )?.reason,
    ).toContain("loopguard");

    seedCost(harness.entries as unknown[], 1);
    expect(
      (
        await harness.emitToolCall({
          toolName: "bash",
          toolCallId: "cost",
          input: { command: "date" },
        })
      )?.reason,
    ).toContain("budget guard");
  });

  it("resets the loop detector on session_start so a new session does not inherit the last one's window", async () => {
    const harness = createHarness();
    harness.scopedSettings.set("loopguard", { repeatLimit: 2 });
    await harness.load(loopguard);

    // Session 1: the same bash call twice trips the detector.
    await harness.emitToolCall({ toolName: "bash", toolCallId: "s1-1", input: { command: "pwd" } });
    const tripped = await harness.emitToolCall({
      toolName: "bash",
      toolCallId: "s1-2",
      input: { command: "pwd" },
    });
    expect(tripped?.reason).toContain("loopguard");

    await harness.emit("session_start", { type: "session_start", reason: "new" });

    // Session 2's first call is the same command, but it is the first time
    // THIS session has made it — a fresh window must not count session 1's
    // calls against it.
    const firstOfNewSession = await harness.emitToolCall({
      toolName: "bash",
      toolCallId: "s2-1",
      input: { command: "pwd" },
    });
    expect(firstOfNewSession).toBeUndefined();
  });

  it("reports actionable blockers", () => {
    expect(loopBlockReason("bash", 2)).toContain("`bash`");
    expect(budgetBlockReason(2, 1)).toContain("$2.00");
  });
});
