import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSessionSearchText, SessionManager } from "../src/core/session-manager.ts";

const dirs: string[] = [];

function makeSessionDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "session-search-text-"));
  dirs.push(dir);
  return dir;
}

function writeSession(
  dir: string,
  id: string,
  texts: readonly { role: string; text: string }[],
): string {
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  const lines = [
    JSON.stringify({
      type: "session",
      id,
      version: 3,
      timestamp: new Date(base).toISOString(),
      cwd: dir,
    }),
    ...texts.map((message, i) =>
      JSON.stringify({
        type: "message",
        timestamp: new Date(base + (i + 1) * 1000).toISOString(),
        message: { role: message.role, content: [{ type: "text", text: message.text }] },
      }),
    ),
  ];
  const path = join(dir, `${id}.jsonl`);
  writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("session search text is loaded lazily", () => {
  it("listing omits message text but keeps the summary fields", async () => {
    const dir = makeSessionDir();
    writeSession(dir, "alpha", [
      { role: "user", text: "deploy the staging cluster" },
      { role: "assistant", text: "rolled out to staging" },
      { role: "user", text: "now production" },
    ]);

    const [session] = await SessionManager.listAll(dir);

    expect(session?.allMessagesText).toBeUndefined();
    expect(session?.messageCount).toBe(3);
    expect(session?.firstMessage).toBe("deploy the staging cluster");
    expect(session?.modified.toISOString()).toBe("2026-01-01T00:00:03.000Z");
  });

  it("hydration fills in every session's message text", async () => {
    const dir = makeSessionDir();
    writeSession(dir, "alpha", [{ role: "user", text: "cluster rollout" }]);
    writeSession(dir, "beta", [
      { role: "user", text: "database migration" },
      { role: "assistant", text: "migration applied" },
    ]);

    const sessions = await SessionManager.listAll(dir);
    await loadSessionSearchText(sessions);

    const byId = new Map(sessions.map((s) => [s.id, s.allMessagesText]));
    expect(byId.get("alpha")).toBe("cluster rollout");
    expect(byId.get("beta")).toBe("database migration migration applied");
  });

  it("skips sessions that are already hydrated", async () => {
    const dir = makeSessionDir();
    writeSession(dir, "alpha", [{ role: "user", text: "on disk" }]);

    const sessions = await SessionManager.listAll(dir);
    const session = sessions[0];
    expect(session).toBeDefined();
    if (!session) return;

    session.allMessagesText = "already loaded";
    await loadSessionSearchText(sessions);

    expect(session.allMessagesText).toBe("already loaded");
  });

  it("aborting before the read leaves the sessions unhydrated", async () => {
    const dir = makeSessionDir();
    writeSession(dir, "alpha", [{ role: "user", text: "never read" }]);

    const sessions = await SessionManager.listAll(dir);
    const controller = new AbortController();
    controller.abort();
    await loadSessionSearchText(sessions, controller.signal);

    expect(sessions[0]?.allMessagesText).toBeUndefined();
  });
});
