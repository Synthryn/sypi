import { describe, expect, it } from "vitest";

import {
  findTranscriptMatches,
  MAX_TRANSCRIPT_SEARCH_MATCHES,
  TranscriptController,
  TranscriptSearchController,
  type TranscriptEntry,
} from "../src/index.ts";

function entry(id: string, content: string): TranscriptEntry {
  return { id, content, kind: "plain", role: "assistant" };
}

describe("TranscriptSearchController", () => {
  it("returns typed empty, not-found, match, and bounded-limit results", () => {
    const entries = [entry("one", "Alpha"), entry("two", "beta beta")];

    expect(findTranscriptMatches(entries)).toMatchObject({ kind: "empty", query: "" });
    expect(findTranscriptMatches(entries, { query: "missing" })).toMatchObject({
      kind: "not-found",
      matches: [],
    });
    expect(findTranscriptMatches(entries, { query: "beta" })).toMatchObject({
      kind: "matches",
      matches: [
        { entryKey: "string:two", entryIndex: 1, start: 0, end: 4 },
        { entryKey: "string:two", entryIndex: 1, start: 5, end: 9 },
      ],
    });
    expect(findTranscriptMatches(entries, { query: "beta", maxMatches: 1 })).toMatchObject({
      kind: "limit",
      reason: "matches",
      truncated: true,
      matches: [{ entryKey: "string:two", start: 0, end: 4 }],
    });
  });

  it("bounds UTF-8 scans and supports literal whole-word matching", () => {
    const entries = [entry("one", "é beta"), entry("two", "betamax beta")];

    expect(
      findTranscriptMatches(entries, {
        query: "beta",
        wholeWord: true,
        maxScanBytes: 7,
      }),
    ).toMatchObject({
      kind: "limit",
      reason: "scan-bytes",
      scannedEntries: 1,
      scannedBytes: 7,
      matches: [{ entryIndex: 0, start: 2, end: 6 }],
    });
  });

  it("treats supplementary-plane letters as word characters before a match", () => {
    const letter = "\u{10400}";

    expect(
      findTranscriptMatches([entry("joined", `${letter}beta`)], {
        query: "beta",
        wholeWord: true,
      }),
    ).toMatchObject({ kind: "not-found", matches: [] });
    expect(
      findTranscriptMatches([entry("separate", `${letter} beta`)], {
        query: "beta",
        wholeWord: true,
      }),
    ).toMatchObject({
      kind: "matches",
      matches: [{ start: 3, end: 7 }],
    });
  });

  it("navigates matches with stable entry keys and action descriptors", () => {
    const transcript = new TranscriptController({
      entries: [entry("one", "needle"), entry("two", "other"), entry("three", "needle")],
      followTail: true,
    });
    const search = new TranscriptSearchController({ transcript, query: "needle", windowSize: 2 });

    expect(search.snapshot).toMatchObject({
      result: { kind: "matches" },
      activeIndex: 0,
      activeMatch: { entryKey: "string:one" },
      window: { start: 1, end: 3 },
    });
    expect(search.snapshot.actions).toContainEqual(
      expect.objectContaining({ id: "transcript.search.next", enabled: true }),
    );
    expect(search.next()).toMatchObject({
      ok: true,
      value: {
        activeIndex: 1,
        activeMatch: { entryKey: "string:three" },
        followTail: false,
        window: { start: 1, end: 3 },
      },
    });
    expect(search.followTail()).toMatchObject({ ok: true, value: { followTail: true } });
  });

  it("keeps a history window locked while new rows arrive", () => {
    const transcript = new TranscriptController({
      entries: Array.from({ length: 6 }, (_, index) => entry(String(index), `row ${index}`)),
    });
    const search = new TranscriptSearchController({ transcript, windowSize: 2 });

    expect(search.older()).toMatchObject({
      ok: true,
      value: { followTail: false, window: { start: 2, end: 4 } },
    });
    expect(transcript.append(entry("six", "row six"))).toMatchObject({ ok: true });
    expect(search.refresh()).toMatchObject({
      ok: true,
      value: { followTail: false, window: { start: 2, end: 4 } },
    });
    expect(search.newer()).toMatchObject({
      ok: true,
      value: { followTail: false, window: { start: 4, end: 6 } },
    });
    expect(search.followTail()).toMatchObject({
      ok: true,
      value: { followTail: true, window: { start: 5, end: 7 } },
    });
  });

  it("keeps source row identity and dispatches keyboard/pointer navigation", () => {
    const rows = [entry("one", "first"), entry("two", "second"), entry("three", "third")];
    const transcript = new TranscriptController({ entries: rows, followTail: false });
    const search = new TranscriptSearchController({ transcript, query: "", windowSize: 2 });

    expect(search.snapshot.window.entries[0]).toBe(transcript.snapshot.entries[0]);
    expect(search.dispatch({ kind: "keyboard", key: "PageUp" })).toMatchObject({
      ok: true,
      value: { commandId: "transcript.history.older" },
    });
    expect(search.dispatch({ kind: "pointer", gesture: "scroll", delta: 1 })).toMatchObject({
      ok: true,
      value: { commandId: "transcript.history.newer" },
    });
  });

  it("does not silently exceed the configured match bound", () => {
    const result = findTranscriptMatches(
      [entry("one", "x ".repeat(MAX_TRANSCRIPT_SEARCH_MATCHES + 1))],
      { query: "x", maxMatches: MAX_TRANSCRIPT_SEARCH_MATCHES },
    );
    expect(result.kind).toBe("limit");
    expect(result).toMatchObject({
      kind: "limit",
      reason: "matches",
      matches: { length: MAX_TRANSCRIPT_SEARCH_MATCHES },
    });
  });
});
