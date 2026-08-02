import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";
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
