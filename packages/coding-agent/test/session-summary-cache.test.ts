import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import {
  flushSessionSummaries,
  lookupSessionSummary,
  recordSessionSummary,
  resetSessionSummaryCache,
  sessionSummaryCachePath,
} from "../src/core/session-summary-cache.ts";

const roots: string[] = [];
let store: string;
let previousAgentDir: string | undefined;

const STAMP = new Date("2026-02-02T00:00:00.000Z");

/** A session file with `count` messages, alternating user and assistant. */
function writeSession(id: string, count: number): string {
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  const lines = [
    JSON.stringify({
      type: "session",
      id,
      version: 3,
      timestamp: new Date(base).toISOString(),
      cwd: store,
    }),
  ];
  for (let i = 0; i < count; i += 1) {
    lines.push(
      JSON.stringify({
        type: "message",
        timestamp: new Date(base + (i + 1) * 1000).toISOString(),
        message: {
          role: i % 2 === 0 ? "user" : "assistant",
          content: [{ type: "text", text: `line ${i}` }],
        },
      }),
    );
  }
  const path = join(store, `${id}.jsonl`);
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
  // Filesystem mtimes carry sub-millisecond precision that `utimes` cannot
  // restore; stamping every write makes the cache key reproducible in a test.
  utimesSync(path, STAMP, STAMP);
  return path;
}

beforeEach(() => {
  // Never the developer's real agent home: a listing writes this cache.
  const root = mkdtempSync(join(tmpdir(), "session-summary-"));
  roots.push(root);
  previousAgentDir = process.env.SYPI_CODING_AGENT_DIR;
  process.env.SYPI_CODING_AGENT_DIR = join(root, "agent");
  store = join(root, "sessions");
  mkdirSync(store, { recursive: true });
  resetSessionSummaryCache();
});

afterEach(() => {
  if (previousAgentDir === undefined) delete process.env.SYPI_CODING_AGENT_DIR;
  else process.env.SYPI_CODING_AGENT_DIR = previousAgentDir;
  resetSessionSummaryCache();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("session summary cache key", () => {
  const summary = {
    id: "alpha",
    cwd: "/repo",
    createdMs: Date.parse("2026-01-01T00:00:00.000Z"),
    modifiedMs: Date.parse("2026-01-01T00:01:00.000Z"),
    messageCount: 7,
    firstMessage: "hello",
  };

  it("hits only on the exact size and mtime it recorded", () => {
    recordSessionSummary("/sessions/alpha.jsonl", 1000, 4096, summary);

    expect(lookupSessionSummary("/sessions/alpha.jsonl", 1000, 4096)?.messageCount).toBe(7);
    expect(lookupSessionSummary("/sessions/alpha.jsonl", 1001, 4096)).toBeUndefined();
    expect(lookupSessionSummary("/sessions/alpha.jsonl", 1000, 8192)).toBeUndefined();
    expect(lookupSessionSummary("/sessions/other.jsonl", 1000, 4096)).toBeUndefined();
  });

  it("refuses to store a summary with no usable timestamps", () => {
    recordSessionSummary("/sessions/broken.jsonl", 1000, 4096, {
      ...summary,
      createdMs: Number.NaN,
    });
    expect(lookupSessionSummary("/sessions/broken.jsonl", 1000, 4096)).toBeUndefined();
  });

  it("keeps nothing when there is nothing to keep", () => {
    flushSessionSummaries();
    expect(existsSync(sessionSummaryCachePath())).toBe(false);
  });
});

describe("session listing summary cache", () => {
  it("writes one cache under the product's own state directory", async () => {
    writeSession("alpha", 3);
    await SessionManager.listAll(store);

    expect(sessionSummaryCachePath()).toBe(
      join(process.env.SYPI_CODING_AGENT_DIR ?? "", "sypi", "cache", "sessions.json"),
    );
    expect(existsSync(sessionSummaryCachePath())).toBe(true);
  });

  it("does not re-read a file whose size and mtime are unchanged", async () => {
    const path = writeSession("alpha", 3);
    expect((await SessionManager.listAll(store))[0]?.messageCount).toBe(3);

    // Same byte count, same timestamps, different content. A listing that
    // re-read the file would find no messages at all; finding three proves
    // the summary came from the cache.
    const size = statSync(path).size;
    writeFileSync(path, "x".repeat(size), "utf8");
    utimesSync(path, STAMP, STAMP);
    resetSessionSummaryCache();

    expect((await SessionManager.listAll(store))[0]?.messageCount).toBe(3);
  });

  it("re-reads a file that was appended to", async () => {
    writeSession("alpha", 3);
    await SessionManager.listAll(store);

    writeSession("alpha", 9);
    resetSessionSummaryCache();

    expect((await SessionManager.listAll(store))[0]?.messageCount).toBe(9);
  });

  it("re-reads a file rewritten shorter rather than trusting the summary", async () => {
    writeSession("alpha", 9);
    await SessionManager.listAll(store);

    writeSession("alpha", 2);
    resetSessionSummaryCache();

    expect((await SessionManager.listAll(store))[0]?.messageCount).toBe(2);
  });

  it("survives a deleted cache with one slow listing, never a wrong answer", async () => {
    writeSession("alpha", 5);
    await SessionManager.listAll(store);
    rmSync(sessionSummaryCachePath());
    resetSessionSummaryCache();

    const sessions = await SessionManager.listAll(store);
    expect(sessions[0]?.messageCount).toBe(5);
    expect(sessions[0]?.firstMessage).toBe("line 0");
    expect(existsSync(sessionSummaryCachePath())).toBe(true);
  });

  it("ignores a cache file it cannot parse", async () => {
    writeSession("alpha", 5);
    await SessionManager.listAll(store);
    writeFileSync(sessionSummaryCachePath(), "{ not json", "utf8");
    resetSessionSummaryCache();

    expect((await SessionManager.listAll(store))[0]?.messageCount).toBe(5);
  });

  it("carries the summary fields a listing shows", async () => {
    writeSession("alpha", 4);
    const first = (await SessionManager.listAll(store))[0];
    resetSessionSummaryCache();
    const second = (await SessionManager.listAll(store))[0];

    expect(second?.id).toBe(first?.id);
    expect(second?.cwd).toBe(first?.cwd);
    expect(second?.firstMessage).toBe(first?.firstMessage);
    expect(second?.created.toISOString()).toBe(first?.created.toISOString());
    expect(second?.modified.toISOString()).toBe(first?.modified.toISOString());
  });
});
