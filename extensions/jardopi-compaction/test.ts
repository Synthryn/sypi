import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  CircuitBreaker,
  COMPACT_THRESHOLD,
  EMERGENCY_THRESHOLD,
  MAX_TOOL_RESULT_CHARS,
  shouldCompact,
  truncateToolResult,
} from "./index.ts";

/**
 * The harness ctx returns undefined from getContextUsage; shadow the `ctx`
 * getter with a stub that reports the given usage (harness.ts untouched).
 */
function stubUsage(h: Harness, tokens: number, contextWindow: number): void {
  const base = h.ctx;
  const stub: ExtensionContext = {
    ...base,
    getContextUsage: () => ({ tokens, contextWindow, percent: (tokens / contextWindow) * 100 }),
  };
  Object.defineProperty(h, "ctx", { get: () => stub, configurable: true });
}

async function emitContext(h: Harness): Promise<void> {
  await h.emit("context", { type: "context", messages: [] });
}

describe("jardopi-compaction", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  describe("shouldCompact (C1a)", () => {
    it("is false below, true at, true above the threshold", () => {
      expect(shouldCompact(79_999, 100_000, COMPACT_THRESHOLD)).toBe(false);
      expect(shouldCompact(80_000, 100_000, COMPACT_THRESHOLD)).toBe(true);
      expect(shouldCompact(90_000, 100_000, COMPACT_THRESHOLD)).toBe(true);
    });

    it("is false for a non-positive context window", () => {
      expect(shouldCompact(100, 0, COMPACT_THRESHOLD)).toBe(false);
    });
  });

  describe("truncateToolResult (C1h)", () => {
    it("leaves short text unchanged", () => {
      expect(truncateToolResult("hello", 100)).toBe("hello");
    });

    it("keeps head + tail with a marker and stays near max", () => {
      const text = "A".repeat(5000) + "B".repeat(5000);
      const out = truncateToolResult(text, 1000);
      expect(out.startsWith("A".repeat(500))).toBe(true);
      expect(out.endsWith("B".repeat(500))).toBe(true);
      expect(out).toContain("…[9000 chars truncated]…");
      expect(out.length).toBeLessThanOrEqual(1000 + 64);
    });
  });

  it("truncates huge tool results via the tool_result hook", async () => {
    const huge = "x".repeat(MAX_TOOL_RESULT_CHARS * 3);
    const result = await h.emitToolResult({
      toolName: "bash",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: huge }],
    });
    const text = result.content[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS + 64);
    expect(text).toContain("chars truncated");
  });

  it("passes short tool results through unchanged", async () => {
    const result = await h.emitToolResult({
      toolName: "bash",
      toolCallId: "t2",
      input: {},
      content: [{ type: "text", text: "small output" }],
    });
    expect(result.content[0]?.text).toBe("small output");
  });

  describe("threshold trigger (C1a/C1b)", () => {
    it("compacts with custom instructions when over threshold", async () => {
      stubUsage(h, 85_000, 100_000);
      await emitContext(h);
      expect(h.compactCalls.length).toBe(1);
      const options = h.compactCalls[0] as { customInstructions?: string };
      expect(typeof options.customInstructions).toBe("string");
    });

    it("does nothing under threshold or when usage is unknown", async () => {
      stubUsage(h, 50_000, 100_000);
      await emitContext(h);
      expect(h.compactCalls.length).toBe(0);
    });

    it("does not re-compact while one is pending, until session_compact", async () => {
      stubUsage(h, 85_000, 100_000);
      await emitContext(h);
      await emitContext(h);
      expect(h.compactCalls.length).toBe(1);
      await h.emit("session_compact", { type: "session_compact" });
      await emitContext(h);
      expect(h.compactCalls.length).toBe(2);
    });
  });

  it("emergency ceiling forces compaction even while pending (C1c)", async () => {
    stubUsage(h, EMERGENCY_THRESHOLD * 100_000, 100_000);
    await emitContext(h);
    await emitContext(h);
    expect(h.compactCalls.length).toBe(2);
  });

  describe("circuit breaker (C1f)", () => {
    it("stops auto-compaction after repeated attempts", async () => {
      stubUsage(h, 90_000, 100_000);
      for (let i = 0; i < 6; i += 1) {
        await emitContext(h);
        await h.emit("session_compact", { type: "session_compact" });
      }
      expect(h.compactCalls.length).toBe(3);
    });

    it("resets once usage drops below the threshold", async () => {
      stubUsage(h, 90_000, 100_000);
      for (let i = 0; i < 4; i += 1) {
        await emitContext(h);
        await h.emit("session_compact", { type: "session_compact" });
      }
      expect(h.compactCalls.length).toBe(3);
      stubUsage(h, 10_000, 100_000);
      await emitContext(h);
      stubUsage(h, 90_000, 100_000);
      await emitContext(h);
      expect(h.compactCalls.length).toBe(4);
    });

    it("is deterministic as a pure unit", () => {
      const breaker = new CircuitBreaker(3, 1000);
      breaker.record(0);
      breaker.record(100);
      expect(breaker.tripped(200)).toBe(false);
      breaker.record(200);
      expect(breaker.tripped(300)).toBe(true);
      // Attempts age out of the window.
      expect(breaker.tripped(5000)).toBe(false);
      breaker.record(5000);
      breaker.record(5001);
      breaker.record(5002);
      expect(breaker.tripped(5003)).toBe(true);
      breaker.reset();
      expect(breaker.tripped(5004)).toBe(false);
    });
  });

  describe("per-profile config overrides", () => {
    it("uses a custom threshold instead of COMPACT_THRESHOLD", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { threshold: 0.5 } });
      await custom.load(extension);
      stubUsage(custom, 60_000, 100_000);
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(1);
    });

    it("uses a custom emergency threshold", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { emergencyThreshold: 0.5 } });
      await custom.load(extension);
      // Above the default COMPACT_THRESHOLD (0.8) so the first call compacts;
      // the custom 0.5 emergency threshold forces a second while pending.
      stubUsage(custom, 85_000, 100_000);
      await emitContext(custom);
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(2);
    });

    it("uses a custom maxToolResultChars", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { maxToolResultChars: 20 } });
      await custom.load(extension);
      const result = await custom.emitToolResult({
        toolName: "bash",
        toolCallId: "t1",
        input: {},
        content: [{ type: "text", text: "x".repeat(100) }],
      });
      const text = result.content[0]?.text ?? "";
      expect(text.length).toBeLessThanOrEqual(20 + 64);
      expect(text).toContain("chars truncated");
    });

    it("uses custom breaker attempts/window", async () => {
      const custom = createHarness();
      writeProfile({
        name: "personal",
        compaction: { breakerMaxAttempts: 1, breakerWindowMs: 1000 },
      });
      await custom.load(extension);
      stubUsage(custom, 90_000, 100_000);
      await emitContext(custom);
      await custom.emit("session_compact", { type: "session_compact" });
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(1);
    });

    it("disables auto-compact when compaction.autoCompact is false", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { autoCompact: false } });
      await custom.load(extension);
      stubUsage(custom, 90_000, 100_000);
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(0);
    });

    it("disables tool-result truncation when compaction.truncateToolResults is false", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { truncateToolResults: false } });
      await custom.load(extension);
      const huge = "x".repeat(MAX_TOOL_RESULT_CHARS * 3);
      const result = await custom.emitToolResult({
        toolName: "bash",
        toolCallId: "t1",
        input: {},
        content: [{ type: "text", text: huge }],
      });
      expect(result.content[0]?.text).toBe(huge);
    });

    it("reproduces today's fixed values when compaction is omitted", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal" });
      await custom.load(extension);
      stubUsage(custom, 85_000, 100_000);
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(1);
    });
  });
});
