import { mkdtempSync, writeFileSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionHeader } from "../src/core/session-manager.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function createSessionFile(path: string): void {
  const header: SessionHeader = {
    type: "session",
    id: "test-session",
    version: 3,
    timestamp: new Date(0).toISOString(),
    cwd: "/tmp",
  };
  writeFileSync(path, `${JSON.stringify(header)}\n`, "utf8");

  // SessionManager only persists once it has seen at least one assistant message.
  // Add a minimal assistant entry so subsequent appends are persisted.
  const mgr = SessionManager.open(path);
  mgr.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "hi" }],
    api: "openai-completions",
    provider: "openai",
    model: "test",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  });
}

describe("SessionInfo.modified", () => {
  beforeAll(() => initTheme("dark"));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses last user/assistant message timestamp instead of file mtime", async () => {
    const filePath = join(mkdtempSync(join(tmpdir(), "sypi-session-modified-")), "session.jsonl");
    createSessionFile(filePath);

    const mgr = SessionManager.open(filePath);
    const msgTime = Date.now();
    mgr.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "later" }],
      api: "openai-completions",
      provider: "openai",
      model: "test",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: msgTime,
    });

    // Pin the file mtime to a fixed timestamp far from the message timestamp,
    // so a coarse filesystem or a slow CI cannot blur the two: the listing
    // must report the message timestamp, not the mtime the file carries.
    const pinnedMtime = new Date("2020-01-01T00:00:00.000Z");
    await utimes(filePath, pinnedMtime, pinnedMtime);

    const sessions = await SessionManager.list("/tmp", dirname(filePath));
    const s = sessions.find((x) => x.path === filePath);
    if (s === undefined) throw new Error(`session ${filePath} not listed`);
    expect(s.modified.getTime()).toBe(msgTime);
    expect(s.modified.getTime()).not.toBe(pinnedMtime.getTime());
  });
});
