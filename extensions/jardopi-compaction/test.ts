import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { jardopiHome, stateDir, writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  CircuitBreaker,
  COMPACT_THRESHOLD,
  EMERGENCY_THRESHOLD,
  MAX_TOOL_RESULT_CHARS,
  NUDGE_TYPE,
  shouldCompact,
  truncateToolResult,
} from "./index.ts";
import {
  formatPointers,
  renderSegment,
  segmentsDir,
  sessionIdFromFile,
  withSegmentPointers,
  writeSegments,
} from "./segments.ts";
import {
  compareVersions,
  parseModelVersion,
  resolveCompactionRule,
  ruleTriggers,
  validateRulesFile,
  versionInBounds,
  type CompactionRule,
} from "./rules.ts";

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

  describe("per-model rule engine (T-190)", () => {
    it("parses + compares model versions", () => {
      expect(parseModelVersion("claude-3.5-sonnet")).toEqual([3, 5]);
      expect(parseModelVersion("no-digits")).toBeUndefined();
      expect(compareVersions([3, 5], [3, 5])).toBe(0);
      expect(compareVersions([3, 5], [3, 6])).toBe(-1);
      expect(compareVersions([4], [3, 9])).toBe(1);
      expect(versionInBounds("claude-3.5-x", "3.0", "4.0")).toBe(true);
      expect(versionInBounds("claude-2.1-x", "3.0")).toBe(false);
    });

    it("resolves by precedence: exact > regex > version-bounds", () => {
      const rules: CompactionRule[] = [
        { versionMin: "3.0", fraction: 0.7 },
        { regex: "claude-.*", fraction: 0.8 },
        { model: "claude-3.5-sonnet", fraction: 0.9 },
      ];
      expect(resolveCompactionRule(rules, "claude-3.5-sonnet")?.fraction).toBe(0.9); // exact
      expect(resolveCompactionRule(rules, "claude-4-opus")?.fraction).toBe(0.8); // regex
      expect(resolveCompactionRule(rules, "gpt-4.1")?.fraction).toBe(0.7); // version
      expect(resolveCompactionRule(rules, "llama")).toBeUndefined();
    });

    it("combines token + fraction cut points (or default, and)", () => {
      const orRule: CompactionRule = { maxTokens: 150_000, fraction: 0.9 };
      expect(ruleTriggers(150_000, 1_000_000, orRule, 0.8)).toBe(true); // token hit
      expect(ruleTriggers(900_000, 1_000_000, orRule, 0.8)).toBe(true); // fraction hit
      expect(ruleTriggers(10_000, 1_000_000, orRule, 0.8)).toBe(false);
      const andRule: CompactionRule = { maxTokens: 150_000, fraction: 0.9, combine: "and" };
      expect(ruleTriggers(150_000, 1_000_000, andRule, 0.8)).toBe(false); // only token
      expect(ruleTriggers(950_000, 1_000_000, andRule, 0.8)).toBe(true); // both
      // No cut points → fall back to the profile/code fraction.
      expect(ruleTriggers(850_000, 1_000_000, {}, 0.8)).toBe(true);
    });

    it("rejects a malformed rules file, accepts a good one", () => {
      expect(validateRulesFile({ rules: [{ model: "x", fraction: 0.9 }] })).toBeDefined();
      expect(validateRulesFile({ rules: "nope" })).toBeUndefined();
      expect(validateRulesFile({ rules: [{ fraction: "high" }] })).toBeUndefined();
      expect(validateRulesFile({ rules: [{ regex: "(" }] })).toBeUndefined(); // bad regex
    });

    it("applies an exact-model rule's cut point to the auto trigger", async () => {
      const custom = createHarness();
      writeFileSync(
        join(stateDir("."), "compaction.json"),
        JSON.stringify({ rules: [{ model: "claude-test", fraction: 0.5 }] }),
      );
      await custom.load(extension);
      await custom.emit("session_start", { type: "session_start", reason: "startup" });
      stubUsage(custom, 60_000, 100_000); // 60% ≥ the rule's 0.5, below the 0.8 default
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(1);
    });

    it("falls back to a safe default when compaction.json is malformed", async () => {
      const custom = createHarness();
      writeFileSync(join(stateDir("."), "compaction.json"), "{ not json");
      await custom.load(extension);
      await custom.emit("session_start", { type: "session_start", reason: "startup" });
      expect(custom.notifications.some((n) => n.message.includes("malformed"))).toBe(true);
      // No rules → the code-default 0.8 threshold still governs.
      stubUsage(custom, 85_000, 100_000);
      await emitContext(custom);
      expect(custom.compactCalls.length).toBe(1);
    });
  });

  describe("self-compact tool (T-190)", () => {
    it("compacts on demand with default and custom instructions", async () => {
      await h.callTool("compact", { op: "now" });
      expect(h.compactCalls.length).toBe(1);
      await h.callTool("compact", { op: "now", instructions: "keep the API surface" });
      expect(h.compactCalls.length).toBe(2);
      const last = h.compactCalls[1] as { customInstructions?: string };
      expect(last.customInstructions).toBe("keep the API surface");
    });
  });

  describe("late-zone nudge (T-190)", () => {
    it("fires exactly once in the nudge zone, and re-arms after fill drops", async () => {
      const custom = createHarness();
      // A high auto cut (0.95) leaves an 85–95% window where the nudge lives.
      writeProfile({ name: "personal", compaction: { threshold: 0.95 } });
      await custom.load(extension);
      const nudges = (): number =>
        custom.sentMessages.filter((m) => (m as { customType?: string }).customType === NUDGE_TYPE)
          .length;

      stubUsage(custom, 87_000, 100_000);
      await emitContext(custom);
      expect(nudges()).toBe(1);
      stubUsage(custom, 88_000, 100_000);
      await emitContext(custom);
      expect(nudges()).toBe(1); // not repeated per-N%
      expect(custom.compactCalls.length).toBe(0); // nudged, not auto-compacted

      stubUsage(custom, 50_000, 100_000);
      await emitContext(custom); // drop below the zone re-arms
      stubUsage(custom, 87_000, 100_000);
      await emitContext(custom);
      expect(nudges()).toBe(2);
    });
  });

  describe("segments recovery mode (T-201)", () => {
    it("renders a segment and formats non-empty pointers", () => {
      const md = renderSegment(0, [
        { role: "user", content: "how do I deploy" },
        { role: "assistant", content: [{ type: "text", text: "run make ship" }] },
      ]);
      expect(md).toContain("# Segment 0");
      expect(md).toContain("## user");
      expect(md).toContain("run make ship");
      expect(formatPointers([])).toBe("");
      expect(formatPointers(["/a/segment-000.md"])).toContain("/a/segment-000.md");
    });

    it("derives a safe session id from the session file", () => {
      expect(sessionIdFromFile("/tmp/x/session.jsonl")).toBe("session");
      expect(sessionIdFromFile("/tmp/x/abc123.jsonl")).toBe("abc123");
      expect(sessionIdFromFile("")).toBe("session");
    });

    it("writes segment files under GLOBAL jardopi state, not the cwd", () => {
      const messages = Array.from({ length: 25 }, (_v, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: `message ${i}`,
      }));
      const { paths, pointerText } = writeSegments("sess-a", messages, 20);
      // 25 messages / 20 per segment → 2 files.
      expect(paths).toHaveLength(2);
      const dir = segmentsDir("sess-a");
      for (const path of paths) {
        expect(path.startsWith(jardopiHome())).toBe(true);
        expect(path.startsWith(dir)).toBe(true);
        expect(existsSync(path)).toBe(true);
      }
      expect(pointerText).toContain(paths[0] ?? "");
    });

    it("off by default: withSegmentPointers returns the base instructions", () => {
      const base = "keep the goal";
      expect(withSegmentPointers(base, false, "/tmp/session.jsonl", [{ role: "user" }])).toBe(base);
    });

    it("auto-compaction carries segment pointers into the summary instructions", async () => {
      // A cwd distinct from the agent home so "under global state, not the repo"
      // is a real assertion (harness home == default cwd otherwise).
      const custom = createHarness({ cwd: "/repo/app" });
      writeProfile({ name: "personal", compaction: { segments: true } });
      await custom.load(extension);
      stubUsage(custom, 85_000, 100_000);
      await custom.emit("context", {
        type: "context",
        messages: [
          { role: "user", content: "set up the deploy pipeline" },
          { role: "assistant", content: [{ type: "text", text: "using make ship" }] },
        ],
      });
      expect(custom.compactCalls.length).toBe(1);
      const options = custom.compactCalls[0] as { customInstructions?: string };
      const instructions = options.customInstructions ?? "";
      // Pointer block present, referencing a file under GLOBAL jardopi state.
      expect(instructions).toContain("segment");
      expect(instructions).toContain(jardopiHome());
      // And the referenced segment file exists on disk (not in the repo/cwd).
      const match = /(\S*segment-000\.md)/.exec(instructions);
      expect(match).not.toBeNull();
      const segPath = match?.[1] ?? "";
      expect(segPath.startsWith(jardopiHome())).toBe(true);
      expect(segPath.startsWith(custom.cwd)).toBe(false);
      expect(existsSync(segPath)).toBe(true);
      expect(readFileSync(segPath, "utf8")).toContain("make ship");
    });
  });
});
