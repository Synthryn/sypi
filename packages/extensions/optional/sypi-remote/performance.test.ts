import { describe, expect, it } from "vitest";
import {
  boundEntryWindow,
  TRANSCRIPT_RETAINED_ENTRY_LIMIT,
  TRANSCRIPT_WINDOW_SIZE,
  transcriptLayoutSignature,
} from "./web/transcript-window.js";
import {
  boundedWindow,
  isBoundedBy,
  pwaSource,
  qualityBudgets,
  sourceContains,
} from "./test-fixtures/pwa-quality.ts";

describe("remote PWA performance quality gates", () => {
  it("bounds a 10k-message transcript to the configured render window", () => {
    const transcript = Array.from({ length: 10_000 }, (_, index) => `message-${index}`);
    expect(boundedWindow(transcript, qualityBudgets.transcriptNodes)).toHaveLength(160);
    expect(
      isBoundedBy(
        boundedWindow(transcript, qualityBudgets.transcriptNodes),
        qualityBudgets.transcriptNodes,
      ),
    ).toBe(true);
    expect(
      sourceContains(pwaSource.application, [
        "const TRANSCRIPT_WINDOW_SIZE = 160",
        "transcript.slice(windowStart, window.end)",
        "messageRenderCache.delete(key)",
        "const TRANSCRIPT_METRIC_LIMIT = 512",
        "remoteMessageRowsSource",
        "messageProjectionSource",
        "messageEntryEquivalent",
        "state.detachedEntryWindow",
        "function invalidateMessageProjection()",
        "transcriptRestore = container ? transcriptAnchor(container) : undefined",
      ]),
    ).toBe(true);
  });

  it("bounds retained transcript state and DOM work while paging through 10k entries", () => {
    const transcript = Array.from({ length: 10_000 }, (_, index) => ({
      id: `message-${index}`,
      text: `message-${index}`,
    }));
    let entries = transcript.slice(-TRANSCRIPT_WINDOW_SIZE);
    let start = transcript.length - entries.length;
    let latest:
      | { readonly entries: readonly { readonly id: string; readonly text: string }[] }
      | undefined;
    let maxRetainedEntries = entries.length;
    let maxRenderedNodes = 0;
    let renderOperations = 0;
    for (let before = start; before > 0; before -= TRANSCRIPT_WINDOW_SIZE) {
      const incomingStart = Math.max(0, before - TRANSCRIPT_WINDOW_SIZE);
      const incoming = transcript.slice(incomingStart, before);
      const merged = [...incoming, ...entries];
      const bounded = boundEntryWindow(
        merged,
        incomingStart,
        transcript.length,
        TRANSCRIPT_RETAINED_ENTRY_LIMIT,
      );
      entries = bounded.entries;
      start = bounded.start;
      latest ??= bounded.latest;
      const visible = entries.slice(0, qualityBudgets.transcriptNodes);
      maxRetainedEntries = Math.max(maxRetainedEntries, entries.length);
      maxRenderedNodes = Math.max(maxRenderedNodes, visible.length);
      renderOperations += visible.length;
    }
    expect(maxRetainedEntries).toBe(qualityBudgets.transcriptRetainedEntries);
    expect(entries).toHaveLength(qualityBudgets.transcriptRetainedEntries);
    expect(maxRenderedNodes).toBe(qualityBudgets.transcriptNodes);
    expect(renderOperations).toBe(9_920);
    expect(latest?.entries).toHaveLength(TRANSCRIPT_WINDOW_SIZE);
    expect(latest?.entries.at(-1)?.id).toBe("message-9999");
    const latestFocused = boundEntryWindow(
      transcript,
      0,
      transcript.length,
      qualityBudgets.transcriptRetainedEntries,
      "latest",
    );
    expect(latestFocused.start).toBe(9_680);
    expect(latestFocused.entries.at(0)?.id).toBe("message-9680");
    const latestEntry = transcript.at(-1);
    if (!latestEntry) throw new Error("transcript fixture is empty");
    const visibleWindow = { start: 0, end: TRANSCRIPT_WINDOW_SIZE };
    const beforeLayout = transcriptLayoutSignature(
      visibleWindow,
      TRANSCRIPT_WINDOW_SIZE,
      9_840,
      transcript.length,
      undefined,
    );
    const afterLayout = transcriptLayoutSignature(
      visibleWindow,
      TRANSCRIPT_WINDOW_SIZE + 1,
      9_840,
      transcript.length,
      { entries: [latestEntry], start: 9_999, total: transcript.length },
    );
    expect(afterLayout).not.toBe(beforeLayout);
    expect(
      sourceContains(pwaSource.application, [
        "TRANSCRIPT_RETAINED_ENTRY_LIMIT",
        "boundEntryWindow(",
        "transcriptLayoutSignature(",
        "state.detachedEntryWindow,",
        "message.text.slice(0, 64)",
      ]),
    ).toBe(true);
  });

  it("keeps old history and latest reachable across repeated paging", () => {
    const transcript = Array.from({ length: 10_000 }, (_, index) => `message-${index}`);
    interface TranscriptPage {
      readonly entries: readonly string[];
      readonly start: number;
      readonly total: number;
      readonly latest?: {
        readonly entries: readonly string[];
        readonly start: number;
        readonly total: number;
      };
    }
    const page = (entries: readonly string[], start: number): TranscriptPage => {
      const incomingStart = Math.max(0, start - TRANSCRIPT_WINDOW_SIZE);
      return {
        start: incomingStart,
        ...boundEntryWindow(
          [...transcript.slice(incomingStart, start), ...entries],
          incomingStart,
          transcript.length,
          TRANSCRIPT_RETAINED_ENTRY_LIMIT,
        ),
      };
    };
    let entries = transcript.slice(-TRANSCRIPT_WINDOW_SIZE);
    let start = transcript.length - entries.length;
    let latest: TranscriptPage["latest"];
    while (start > 0) {
      const next = page(entries, start);
      entries = next.entries;
      start = next.start;
      latest ??= next.latest;
    }
    expect(start).toBe(0);
    expect(entries[0]).toBe("message-0");
    expect(latest?.entries.at(-1)).toBe("message-9999");

    if (latest === undefined) throw new Error("latest transcript page was not retained");
    entries = latest.entries;
    start = latest.start;
    expect(start).toBe(9_840);
    expect(entries.at(-1)).toBe("message-9999");

    const back = page(entries, start);
    entries = back.entries;
    start = back.start;
    expect(start).toBe(9_680);
    expect(entries[0]).toBe("message-9680");
    expect(entries.at(-1)).toBe("message-9999");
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
        'if (event.type === "message.updated" || event.type === "message.ended")',
        'if (event.type === "tool.updated") scheduleRefresh("stream", 600)',
      ]),
    ).toBe(true);
  });
});
