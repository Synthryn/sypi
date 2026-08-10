import { describe, expect, it } from "vitest";
import {
  boundedWindow,
  isBoundedBy,
  pwaSource,
  qualityBudgets,
  sourceContains,
} from "./test-fixtures/pwa-quality.ts";

describe("remote PWA performance quality gates", () => {
  it("bounds a 10k-message transcript to the configured render window", () => {
    const messages = Array.from({ length: 10_000 }, (_, index) => `message-${index}`);
    expect(boundedWindow(messages, qualityBudgets.transcriptNodes)).toHaveLength(160);
    expect(
      isBoundedBy(
        boundedWindow(messages, qualityBudgets.transcriptNodes),
        qualityBudgets.transcriptNodes,
      ),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.application, [
        "const TRANSCRIPT_WINDOW_SIZE = 160",
        "transcript.slice(windowStart, windowStart + TRANSCRIPT_WINDOW_SIZE)",
        "messageRenderCache.delete(key)",
      ]),
    ).toBe(true);
  });

  it("mounts the bounded virtual diff viewer for large patches", () => {
    const hugePatch = Array.from({ length: 100_000 }, (_, index) => `+line-${index}`);
    expect(
      isBoundedBy(boundedWindow(hugePatch, qualityBudgets.diffLines), qualityBudgets.diffLines),
    ).toBe(true);
    expect(qualityBudgets.diffLines).toBeLessThan(hugePatch.length);
    expect(
      sourceContains(pwaSource.application, [
        'request("api/diff")',
        'typeof loaded?.createDiffViewer === "function"',
        "state.diffFactory = loaded.createDiffViewer",
        "state.diffViewer = factory({",
      ]),
    ).toBe(true);
  });

  it("keeps update work coalesced under basic frame and update budget proxies", () => {
    expect(qualityBudgets.frameWorkMs).toBeLessThanOrEqual(16.7);
    expect(qualityBudgets.updateWorkMs).toBeLessThanOrEqual(8);
    expect(
      sourceContains(pwaSource.application, [
        "if (state.refreshPromise)",
        "state.refreshQueued = true",
        "state.refreshDueAt <= nextDue",
        "state.refreshTimer = setTimeout(",
        'if (event.type === "message.updated")',
        'if (event.type === "tool.updated") scheduleRefresh("stream", 600)',
      ]),
    ).toBe(true);
  });
});
