import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { sypiHome } from "../../core/paths.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { SEGMENTS_TYPE } from "./index.ts";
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

const countOf = (h: Harness, customType: string): number =>
  h.sentMessages.filter((m) => (m as { customType?: string }).customType === customType).length;

describe("sypi-compaction", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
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

  });
});
