import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import { stateDir, sypiHome } from "../../core/paths.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  MAX_TOOL_RESULT_CHARS,
  NUDGE_TYPE,
  SEGMENTS_TYPE,
  TOOLRESULT_EXTENSION,
  toolresultActive,
  truncateToolResult,
} from "./index.ts";
import {
  formatPointers,
  renderSegment,
  segmentsDir,
  sessionIdFromFile,
  writeSegments,
} from "./segments.ts";
import { isPrunedMarker, isProtectedTool, pruneToolOutput } from "./prune.ts";

/** A minimal message shape for the pruning unit tests (role + content + tool). */
interface TestMsg {
  role: string;
  toolName?: string;
  content: Array<{ type: string; text?: string }>;
}
const userMsg = (text: string): TestMsg => ({ role: "user", content: [{ type: "text", text }] });
const asstMsg = (text: string): TestMsg => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const toolMsg = (toolName: string, text: string): TestMsg => ({
  role: "toolResult",
  toolName,
  content: [{ type: "text", text }],
});
/** Text of the i-th message's first block (undefined-safe under strict indexing). */
const blockAt = (messages: readonly TestMsg[], i: number): string =>
  messages[i]?.content?.[0]?.text ?? "";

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

const countOf = (h: Harness, customType: string): number =>
  h.sentMessages.filter((m) => (m as { customType?: string }).customType === customType).length;

/**
 * Profile gate that turns sypi-toolresult off. sypi-toolresult ships next
 * to this extension, so it reads as live by default and the per-result fallback
 * truncation defers to it; gating it off is how a test exercises the fallback.
 */
const TOOLRESULT_OFF = { disabled: [TOOLRESULT_EXTENSION] };

describe("sypi-compaction", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("seeds an empty rules file on session start", async () => {
    await h.emit("session_start", { type: "session_start", reason: "startup" });
    const path = join(stateDir("."), "compaction.json");
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ rules: [] });
  });

  it("never triggers a compaction of its own from the context hook", async () => {
    stubUsage(h, 99_000, 100_000);
    await emitContext(h);
    await emitContext(h);
    expect(h.compactCalls.length).toBe(0);
  });

  describe("truncateToolResult", () => {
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

  it("defers huge tool results to packaged final policy", async () => {
    const custom = createHarness();
    writeProfile({ name: "personal", extensions: TOOLRESULT_OFF });
    await custom.load(extension);
    const huge = "x".repeat(MAX_TOOL_RESULT_CHARS * 3);
    const result = await custom.emitToolResult({
      toolName: "bash",
      toolCallId: "t1",
      input: {},
      content: [{ type: "text", text: huge }],
    });
    const text = result.content[0]?.text ?? "";
    expect(text).toBe(huge);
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

  describe("per-profile config overrides", () => {
    it("uses a project compaction layer only after project trust", async () => {
      const custom = createHarness();
      writeProfile({
        name: "personal",
        compaction: { threshold: 0.85, segments: false, truncateToolResults: true },
      });
      const overrideDir = join(custom.cwd, ".sypi");
      mkdirSync(overrideDir, { recursive: true });
      writeFileSync(
        join(overrideDir, "profile.json"),
        JSON.stringify({
          compaction: { threshold: 0.95, segments: true, truncateToolResults: false },
        }),
      );
      await custom.load(extension);

      stubUsage(custom, 90_000, 100_000);
      custom.projectTrusted = false;
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(0);

      custom.projectTrusted = true;
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(1);

      const staleMessages = [
        userMsg("turn 1"),
        toolMsg("bash", "S".repeat(35_000)),
        userMsg("turn 2"),
        userMsg("turn 3"),
        toolMsg("read", "F".repeat(8_000)),
      ];
      custom.projectTrusted = false;
      const [untrustedPrune] = await custom.emit("context", {
        type: "context",
        messages: staleMessages,
      });
      expect((untrustedPrune as { messages?: TestMsg[] } | undefined)?.messages).toBeDefined();

      custom.projectTrusted = true;
      const [trustedPrune] = await custom.emit("context", {
        type: "context",
        messages: staleMessages,
      });
      expect(trustedPrune).toBeUndefined();

      const event = {
        type: "session_before_compact" as const,
        preparation: { messagesToSummarize: [{ role: "user", content: "hello" }] },
        branchEntries: [],
        reason: "threshold" as const,
        willRetry: false,
        signal: new AbortController().signal,
      };
      custom.projectTrusted = false;
      await custom.emit("session_before_compact", event);
      await custom.emit("session_compact", { type: "session_compact" });
      expect(countOf(custom, SEGMENTS_TYPE)).toBe(0);

      custom.projectTrusted = true;
      await custom.emit("session_before_compact", event);
      await custom.emit("session_compact", { type: "session_compact" });
      expect(countOf(custom, SEGMENTS_TYPE)).toBe(1);
    });

    it("does not pretruncate when a custom maxToolResultChars is configured", async () => {
      const custom = createHarness();
      writeProfile({
        name: "personal",
        extensions: TOOLRESULT_OFF,
        compaction: { maxToolResultChars: 20 },
      });
      await custom.load(extension);
      const result = await custom.emitToolResult({
        toolName: "bash",
        toolCallId: "t1",
        input: {},
        content: [{ type: "text", text: "x".repeat(100) }],
      });
      const text = result.content[0]?.text ?? "";
      expect(text).toBe("x".repeat(100));
    });

    it("disables tool-result truncation when compaction.truncateToolResults is false", async () => {
      const custom = createHarness();
      writeProfile({
        name: "personal",
        extensions: TOOLRESULT_OFF,
        compaction: { truncateToolResults: false },
      });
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
  });

  describe("self-compact tool", () => {
    it("compacts on demand, with and without instructions", async () => {
      await h.callTool("compact", { op: "now" });
      expect(h.compactCalls.length).toBe(1);
      expect(
        (h.compactCalls[0] as { customInstructions?: string }).customInstructions,
      ).toBeUndefined();
      await h.callTool("compact", { op: "now", instructions: "keep the API surface" });
      const last = h.compactCalls[1] as { customInstructions?: string };
      expect(last.customInstructions).toBe("keep the API surface");
    });

    it("treats request_condensation as the same summarize-from-here", async () => {
      await h.callTool("compact", { op: "request_condensation" });
      expect(h.compactCalls.length).toBe(1);
    });
  });

  describe("late-zone nudge", () => {
    it("fires exactly once in the nudge zone, and re-arms after fill drops", async () => {
      const custom = createHarness();
      // A high cut (0.95) leaves an 85-95% window where the nudge lives.
      writeProfile({ name: "personal", compaction: { threshold: 0.95 } });
      await custom.load(extension);

      stubUsage(custom, 87_000, 100_000);
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(1);
      stubUsage(custom, 88_000, 100_000);
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(1); // not repeated per-N%
      expect(custom.compactCalls.length).toBe(0); // nudged, never auto-compacted

      stubUsage(custom, 50_000, 100_000);
      await emitContext(custom); // drop below the zone re-arms
      stubUsage(custom, 87_000, 100_000);
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(2);
    });

    it("stays quiet at or above the cut, where the host compacts anyway", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", compaction: { threshold: 0.85 } });
      await custom.load(extension);
      stubUsage(custom, 90_000, 100_000);
      await emitContext(custom);
      expect(countOf(custom, NUDGE_TYPE)).toBe(0);
    });
  });

  describe("segments recovery mode", () => {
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

    it("writes segment files under GLOBAL sypi state, not the cwd", () => {
      const messages = Array.from({ length: 25 }, (_v, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: `message ${i}`,
      }));
      const { paths, pointerText } = writeSegments("sess-a", messages, 20);
      // 25 messages / 20 per segment → 2 files.
      expect(paths).toHaveLength(2);
      const dir = segmentsDir("sess-a");
      for (const path of paths) {
        expect(path.startsWith(sypiHome())).toBe(true);
        expect(path.startsWith(dir)).toBe(true);
        expect(existsSync(path)).toBe(true);
      }
      expect(pointerText).toContain(paths[0] ?? "");
    });

    it("writes nothing and sends no pointers when the mode is off", async () => {
      await h.emit("session_before_compact", {
        type: "session_before_compact",
        preparation: { messagesToSummarize: [{ role: "user", content: "hello" }] },
        branchEntries: [],
        reason: "threshold",
        willRetry: false,
        signal: new AbortController().signal,
      });
      await h.emit("session_compact", { type: "session_compact" });
      expect(countOf(h, SEGMENTS_TYPE)).toBe(0);
    });

    it("persists the discarded transcript and points at it after the summary lands", async () => {
      // A cwd distinct from the agent home so "under global state, not the repo"
      // is a real assertion (harness home == default cwd otherwise).
      const custom = createHarness({ cwd: "/repo/app" });
      writeProfile({ name: "personal", compaction: { segments: true } });
      await custom.load(extension);
      await custom.emit("session_before_compact", {
        type: "session_before_compact",
        preparation: {
          messagesToSummarize: [
            { role: "user", content: "set up the deploy pipeline" },
            { role: "assistant", content: [{ type: "text", text: "using make ship" }] },
          ],
        },
        branchEntries: [],
        reason: "threshold",
        willRetry: false,
        signal: new AbortController().signal,
      });
      expect(countOf(custom, SEGMENTS_TYPE)).toBe(0); // nothing before the boundary
      await custom.emit("session_compact", { type: "session_compact" });

      const pointer = custom.sentMessages.find(
        (m) => (m as { customType?: string }).customType === SEGMENTS_TYPE,
      ) as { content?: string } | undefined;
      const text = pointer?.content ?? "";
      expect(text).toContain("segment");
      const match = /(\S*segment-000\.md)/.exec(text);
      expect(match).not.toBeNull();
      const segPath = match?.[1] ?? "";
      expect(segPath.startsWith(sypiHome())).toBe(true);
      expect(segPath.startsWith(custom.cwd)).toBe(false);
      expect(readFileSync(segPath, "utf8")).toContain("make ship");
    });
  });

  describe("smart-pruning", () => {
    it("protected-tool predicate covers skill/goal/memory, not generic tools", () => {
      expect(isProtectedTool("memory")).toBe(true);
      expect(isProtectedTool("goal")).toBe(true);
      expect(isProtectedTool("skills")).toBe(true);
      expect(isProtectedTool("recall")).toBe(true);
      expect(isProtectedTool("bash")).toBe(false);
      expect(isProtectedTool("read")).toBe(false);
      expect(isProtectedTool(undefined)).toBe(false);
    });

    it("prunes a stale bulk result while a fresh 8K block survives", () => {
      const messages: TestMsg[] = [
        userMsg("turn 1"),
        toolMsg("bash", "S".repeat(30_000)), // stale (index 1, before last-2-turns)
        asstMsg("working on it"),
        userMsg("turn 2"),
        toolMsg("bash", "M".repeat(10_000)), // protected: within last 2 turns
        userMsg("turn 3"),
        toolMsg("read", "F".repeat(8_000)), // fresh, protected: within last 2 turns
      ];
      const result = pruneToolOutput(messages);
      expect(result.changed).toBe(true);
      expect(result.prunedCount).toBe(1);
      expect(result.freedChars).toBe(30_000);
      // Stale bulk replaced by a re-run marker…
      expect(blockAt(result.messages, 1)).toContain("pruned to save context");
      expect(isPrunedMarker(blockAt(result.messages, 1))).toBe(true);
      // …while the fresh block and the last-2-turns block are untouched.
      expect(blockAt(result.messages, 6)).toBe("F".repeat(8_000));
      expect(blockAt(result.messages, 4)).toBe("M".repeat(10_000));
    });

    it("NEVER prunes skill/goal/memory results, even when stale and bulky", () => {
      const messages: TestMsg[] = [
        userMsg("turn 1"),
        toolMsg("bash", "B".repeat(25_000)), // prunable generic (index 1)
        toolMsg("memory", "M".repeat(15_000)), // protected by name (index 2)
        toolMsg("goal", "G".repeat(15_000)), // protected by name (index 3)
        { role: "custom", content: [{ type: "text", text: "K".repeat(15_000) }] }, // never a toolResult
        userMsg("turn 2"),
        userMsg("turn 3"),
        toolMsg("read", "z"),
      ];
      const result = pruneToolOutput(messages);
      expect(result.changed).toBe(true);
      expect(result.prunedCount).toBe(1); // only the bash result
      expect(blockAt(result.messages, 1)).toContain("pruned to save context");
      expect(blockAt(result.messages, 2)).toBe("M".repeat(15_000)); // memory intact
      expect(blockAt(result.messages, 3)).toBe("G".repeat(15_000)); // goal intact
      expect(blockAt(result.messages, 4)).toBe("K".repeat(15_000)); // custom intact
    });

    it("no-op below the aggregate ceiling", () => {
      const messages: TestMsg[] = [
        userMsg("t1"),
        toolMsg("bash", "x".repeat(10_000)),
        userMsg("t2"),
        userMsg("t3"),
        toolMsg("read", "y"),
      ];
      const result = pruneToolOutput(messages);
      expect(result.changed).toBe(false);
      expect(result.prunedCount).toBe(0);
      expect(blockAt(result.messages, 1)).toBe("x".repeat(10_000)); // untouched
    });

    it("no-op when aggregate is high but too little is prunable", () => {
      const messages: TestMsg[] = [
        userMsg("t1"),
        toolMsg("bash", "x".repeat(15_000)), // stale but < 20K prunable floor
        userMsg("t2"),
        toolMsg("read", "y".repeat(30_000)), // protected: within last 2 turns
        userMsg("t3"),
      ];
      const result = pruneToolOutput(messages);
      expect(result.changed).toBe(false);
      expect(blockAt(result.messages, 1)).toBe("x".repeat(15_000));
    });

    it("is idempotent — a second pass re-prunes nothing", () => {
      const messages: TestMsg[] = [
        userMsg("turn 1"),
        toolMsg("bash", "S".repeat(30_000)),
        userMsg("turn 2"),
        userMsg("turn 3"),
        toolMsg("read", "F".repeat(12_000)),
      ];
      const first = pruneToolOutput(messages);
      expect(first.changed).toBe(true);
      const second = pruneToolOutput(first.messages);
      expect(second.changed).toBe(false);
      expect(blockAt(second.messages, 1)).toContain("pruned to save context");
    });

    it("the context hook hands the host a pruned message list", async () => {
      const messages = [
        { role: "user", content: [{ type: "text", text: "turn 1" }] },
        {
          role: "toolResult",
          toolName: "bash",
          content: [{ type: "text", text: "S".repeat(35_000) }],
        },
        { role: "user", content: [{ type: "text", text: "turn 2" }] },
        { role: "user", content: [{ type: "text", text: "turn 3" }] },
        {
          role: "toolResult",
          toolName: "read",
          content: [{ type: "text", text: "F".repeat(8_000) }],
        },
      ];
      const [patch] = await h.emit("context", { type: "context", messages });
      const out = patch as { messages?: TestMsg[] } | undefined;
      expect(out?.messages).toBeDefined();
      expect(blockAt(out?.messages ?? [], 1)).toContain("pruned to save context");
      expect(blockAt(out?.messages ?? [], 4)).toBe("F".repeat(8_000));
      expect(h.compactCalls.length).toBe(0);
    });
  });

  describe("toolresult ordering resolution", () => {
    it("reads toolresult as live when it is installed and ungated", () => {
      expect(toolresultActive()).toBe(true);
    });

    it("defers per-result truncation to sypi-toolresult when it is live", async () => {
      const huge = "x".repeat(MAX_TOOL_RESULT_CHARS * 3);
      const result = await h.emitToolResult({
        toolName: "bash",
        toolCallId: "t1",
        input: {},
        content: [{ type: "text", text: huge }],
      });
      // Untouched: toolresult hard-truncates and spills the true original
      // itself, so compaction must not shorten the block ahead of it.
      expect(result.content[0]?.text).toBe(huge);
    });

    it("defers fallback truncation to packaged policy when the profile gates toolresult off", async () => {
      const custom = createHarness();
      writeProfile({ name: "personal", extensions: TOOLRESULT_OFF });
      await custom.load(extension);
      expect(toolresultActive()).toBe(true);
      const huge = "x".repeat(MAX_TOOL_RESULT_CHARS * 3);
      const result = await custom.emitToolResult({
        toolName: "bash",
        toolCallId: "t2",
        input: {},
        content: [{ type: "text", text: huge }],
      });
      expect(result.content[0]?.text).toBe(huge);
    });
  });
});
