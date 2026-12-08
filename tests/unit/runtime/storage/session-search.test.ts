import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { searchSessions } from "../../../../packages/runtime/src/storage/session-search.ts";

const scope = { runtimeId: "r", historyId: "h" };

const state = (extra: object) =>
  JSON.stringify({
    version: 1,
    cwd: "/work/app",
    model: { modelReference: "m1" },
    ...extra,
  });

function fixture(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE session_home_v2 (runtime_id, history_id, session_id, home_profile_id, created_at, state_json);
    CREATE TABLE conversation_records_v1 (runtime_id, history_id, session_id, sequence, kind, content_json, provider_id, opaque_json);`);
  const home = db.prepare("INSERT INTO session_home_v2 VALUES ('r','h',?,?,?,?)");
  const rec = db.prepare("INSERT INTO conversation_records_v1 VALUES ('r','h',?,?,?,?,NULL,?)");
  home.run("old", "p", "2026-01-01T10:00:00Z", state({}));
  home.run("new", "p", "2026-03-01T10:00:00Z", state({ cwd: "/work/other" }));
  home.run("secret", "p", "2026-03-02T10:00:00Z", state({ private: true }));
  home.run("alien", "q", "2026-01-01T10:00:00Z", state({}));
  rec.run("old", "1", "user-message", JSON.stringify({ text: "find the needle" }), null);
  rec.run(
    "old",
    "2",
    "assistant-message",
    JSON.stringify({ text: "ok" }),
    JSON.stringify([{ name: "shell", arguments: '{"cmd":"ls -la"}' }]),
  );
  rec.run("new", "1", "user-message", JSON.stringify({ text: "nothing here" }), null);
  rec.run(
    "new",
    "2",
    "assistant-message",
    JSON.stringify({ text: "x" }),
    JSON.stringify([{ name: "read", arguments: '{"path":"a"}' }]),
  );
  rec.run("secret", "1", "user-message", JSON.stringify({ text: "needle private" }), null);
  rec.run("alien", "1", "user-message", JSON.stringify({ text: "needle alien" }), null);
  return db;
}

const ids = (r: { hits: readonly { sessionId: string }[] }) => r.hits.map((h) => h.sessionId);

it("finds text in the profile's sessions only, never private or other profiles'", () => {
  const found = searchSessions(fixture(), scope, "p", { query: "needle" });
  expect(ids(found)).toEqual(["old"]);
  expect(found.sessions).toBe(2);
});

it("windows by session start and filters by project", () => {
  const db = fixture();
  expect(searchSessions(db, scope, "p", { sinceMs: Date.parse("2026-02-01") }).sessions).toBe(1);
  expect(searchSessions(db, scope, "p", { untilMs: Date.parse("2026-02-01") }).sessions).toBe(1);
  expect(searchSessions(db, scope, "p", { project: "other" }).byProject).toEqual({
    "/work/other": { sessions: 1, messages: 2, toolCalls: 1 },
  });
});

it("filters tool calls by name and argument and counts stats", () => {
  const db = fixture();
  expect(ids(searchSessions(db, scope, "p", { tool: "shell", toolArg: "ls" }))).toEqual(["old"]);
  expect(searchSessions(db, scope, "p", { tool: "shell", toolArg: "rm" }).hits).toEqual([]);
  const stats = searchSessions(db, scope, "p", {});
  expect(stats.byTool).toEqual({ shell: 1, read: 1 });
  expect(stats.byModel["m1"]?.sessions).toBe(2);
  expect(Object.keys(stats.byDay).toSorted()).toEqual(["2026-01-01", "2026-03-01"]);
});
