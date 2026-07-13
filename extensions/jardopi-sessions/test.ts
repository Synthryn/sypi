import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import extension, {
  formatSessionLabel,
  listSessions,
  registerSessionsCommand,
  summarizeSessionFile,
} from "./index.ts";

interface Fixture {
  id: string;
  prompt: string;
  /** Modification time in epoch seconds — controls the newest-first ordering. */
  mtime: number;
}

/** Write a minimal but well-formed session JSONL file and stamp its mtime. */
function writeSession(dir: string, name: string, fx: Fixture): string {
  const path = join(dir, name);
  const ts = "2026-07-13T12:00:00.000Z";
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: fx.id, timestamp: ts, cwd: "/tmp/proj" }),
    JSON.stringify({
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: ts,
      message: { role: "user", content: fx.prompt },
    }),
    JSON.stringify({
      type: "message",
      id: "m2",
      parentId: "m1",
      timestamp: ts,
      message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
    }),
  ];
  writeFileSync(path, `${lines.join("\n")}\n`);
  utimesSync(path, fx.mtime, fx.mtime);
  return path;
}

describe("jardopi-sessions", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jardopi-sessions-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("lists sessions newest-first with parsed summaries", () => {
    writeSession(dir, "a.jsonl", { id: "sess-a", prompt: "older task", mtime: 1000 });
    writeSession(dir, "b.jsonl", { id: "sess-b", prompt: "newer task", mtime: 2000 });

    const sessions = listSessions(dir);

    expect(sessions.length).toBe(2);
    expect(sessions[0]?.id).toBe("sess-b");
    expect(sessions[1]?.id).toBe("sess-a");
    expect(sessions[0]?.title).toBe("newer task");
    expect(sessions[0]?.messageCount).toBe(2);
  });

  it("skips missing, empty, and corrupt files without throwing", () => {
    writeSession(dir, "good.jsonl", { id: "sess-good", prompt: "hi", mtime: 1000 });
    writeFileSync(join(dir, "empty.jsonl"), "");
    writeFileSync(join(dir, "corrupt.jsonl"), "not json\n{bad}\n");

    expect(summarizeSessionFile(join(dir, "missing.jsonl"))).toBeUndefined();
    expect(summarizeSessionFile(join(dir, "empty.jsonl"))).toBeUndefined();
    expect(summarizeSessionFile(join(dir, "corrupt.jsonl"))).toBeUndefined();

    const sessions = listSessions(dir);
    expect(sessions.length).toBe(1);
    expect(sessions[0]?.id).toBe("sess-good");
  });

  it("loads as an extension and registers /sessions without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
    expect(h.commands.has("sessions")).toBe(true);
  });

  it("no-ops headless with a notify instead of blocking", async () => {
    const h = createHarness();
    h.hasUI = false;
    const resumed: string[] = [];
    registerSessionsCommand(h.pi, {
      resume: async (_ctx, path) => {
        resumed.push(path);
        return true;
      },
    });

    await h.runCommand("sessions");

    expect(resumed.length).toBe(0);
    expect(h.notifications.length).toBe(1);
  });

  it("resumes the chosen session via the injected switcher", async () => {
    const h = createHarness();
    // Past sessions live beside the current session file (harness home).
    writeSession(h.home, "old.jsonl", { id: "sess-old", prompt: "old", mtime: 1000 });
    writeSession(h.home, "new.jsonl", { id: "sess-new", prompt: "new", mtime: 2000 });
    const resumed: string[] = [];
    registerSessionsCommand(h.pi, {
      resume: async (_ctx, path) => {
        resumed.push(path);
        return true;
      },
    });

    const older = listSessions(h.home)[1];
    if (older === undefined) throw new Error("fixture missing");
    h.queueSelect(formatSessionLabel(older));
    await h.runCommand("sessions");

    expect(resumed).toEqual([older.path]);
  });

  it("degrades gracefully when no session switch is available", async () => {
    const h = createHarness();
    writeSession(h.home, "s.jsonl", { id: "sess-1", prompt: "hello", mtime: 1000 });
    await h.load(extension);

    await h.runCommand("sessions");

    const note = h.notifications.at(-1);
    expect(note?.message).toContain("resume manually");
    expect(note?.message).toContain("s.jsonl");
  });
});
