import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  SESSION_RECORDS_QUERY,
  searchSessions as scan,
  sqliteSessionSource,
  type SessionSearchRequest,
} from "../../../../packages/runtime/src/storage/session-search.ts";

const scope = { runtimeId: "r", historyId: "h" };

const plain = (text: string) => text;
const searchSessions = (
  db: DatabaseSync,
  where: typeof scope,
  profile: string,
  request: SessionSearchRequest,
  mask = plain,
) => scan(sqliteSessionSource(db, where, profile), request, mask);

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
    CREATE TABLE conversation_records_v1 (runtime_id, history_id, session_id, profile_id, sequence, kind, content_json, provider_id, opaque_json);`);
  const home = db.prepare("INSERT INTO session_home_v2 VALUES ('r','h',?,?,?,?)");
  const records = db.prepare(
    "INSERT INTO conversation_records_v1 VALUES ('r','h',?,?,?,?,?,NULL,?)",
  );
  const rec = {
    run: (session: string, ...rest: (string | null)[]) =>
      records.run(session, session === "alien" ? "q" : "p", ...rest),
  };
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

it("finds text in the profile's sessions only, never private or other profiles'", async () => {
  const found = await searchSessions(fixture(), scope, "p", { query: "needle" });
  expect(ids(found)).toEqual(["old"]);
  expect(found.sessions).toBe(2);
});

it("windows by session start and filters by project", async () => {
  const db = fixture();
  expect(
    (await searchSessions(db, scope, "p", { sinceMs: Date.parse("2026-02-01") })).sessions,
  ).toBe(1);
  expect(
    (await searchSessions(db, scope, "p", { untilMs: Date.parse("2026-02-01") })).sessions,
  ).toBe(1);
  expect((await searchSessions(db, scope, "p", { project: "other" })).byProject).toEqual({
    "/work/other": { sessions: 1, messages: 2, toolCalls: 1 },
  });
});

it("filters tool calls by name and argument and counts stats", async () => {
  const db = fixture();
  expect(ids(await searchSessions(db, scope, "p", { tool: "shell", toolArg: "ls" }))).toEqual([
    "old",
  ]);
  expect((await searchSessions(db, scope, "p", { tool: "shell", toolArg: "rm" })).hits).toEqual([]);
  const stats = await searchSessions(db, scope, "p", {});
  expect(stats.byTool).toEqual({ shell: 1, read: 1 });
  expect(stats.byModel["m1"]?.sessions).toBe(2);
  expect(Object.keys(stats.byDay).toSorted()).toEqual(["2026-01-01", "2026-03-01"]);
});

const SECRET = "sk-live-0123456789abcdef";
const hide = (text: string) => text.replaceAll(SECRET, "[redacted]");

function secretStore(): DatabaseSync {
  const db = fixture();
  db.prepare(
    "INSERT INTO conversation_records_v1 VALUES ('r','h','old','p','3','user-message',?,NULL,NULL)",
  ).run(JSON.stringify({ text: `${"a ".repeat(110)}the key is ${SECRET} keep it` }));
  db.prepare(
    "INSERT INTO conversation_records_v1 VALUES ('r','h','old','p','4','assistant-message',?,NULL,?)",
  ).run(
    JSON.stringify({ text: "ran it" }),
    JSON.stringify([{ name: "shell", arguments: JSON.stringify({ cmd: `curl -H ${SECRET}` }) }]),
  );
  return db;
}

it("a query equal to a hidden secret finds nothing, where an ordinary word finds its message", async () => {
  const db = secretStore();
  for (const probe of [SECRET, "0123456789abcdef", "sk-live"])
    expect((await searchSessions(db, scope, "p", { query: probe }, hide)).hits).toEqual([]);
  expect(
    (await searchSessions(db, scope, "p", { tool: "shell", toolArg: SECRET }, hide)).hits,
  ).toEqual([]);
  const found = await searchSessions(db, scope, "p", { query: "keep" }, hide);
  expect(found.hits).toHaveLength(1);
  expect(found.hits[0]?.text).toContain("[redacted]");
  // Without the mask the same probe hits: the mask is what hides it.
  expect((await searchSessions(db, scope, "p", { query: SECRET })).hits).toHaveLength(2);
});

it("a snippet is cut after masking, so no part of a secret straddles its end", async () => {
  const db = secretStore();
  const found = await searchSessions(db, scope, "p", { query: "a a a" }, hide);
  // The secret starts 9 characters before the 240-character cut, so cutting first would leak them.
  expect(found.hits.map((hit) => hit.text)).toContainEqual(
    expect.stringContaining("the key is [redacted"),
  );
  expect(found.hits.map((hit) => hit.text).join("\n")).not.toMatch(/sk-live|0123456789/);
});

it("says so when the hit cap stopped the scan, and not when every hit fit", async () => {
  const db = fixture();
  db.prepare(
    "INSERT INTO conversation_records_v1 VALUES ('r','h','old','p','9','user-message',?,NULL,NULL)",
  ).run(JSON.stringify({ text: "second needle" }));
  expect((await searchSessions(db, scope, "p", { query: "needle", maxHits: 1 })).truncated).toBe(
    true,
  );
  const all = await searchSessions(db, scope, "p", { query: "needle", maxHits: 2 });
  expect(all.hits).toHaveLength(2);
  expect(all.truncated).toBe(false);
});

it("reads one session's records through the profile index, without sorting them", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-search-plan-"));
  const path = join(root, "journal.sqlite");
  try {
    await (await openJournal(path)).close();
    const db = new DatabaseSync(path, { readOnly: true });
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${SESSION_RECORDS_QUERY}`)
      .all("r", "h", "s", "p", 10)
      .map((row) => String(row["detail"]))
      .join(" | ");
    db.close();
    expect(plan).toContain("conversation_records_session_profile_sequence_v1");
    expect(plan).not.toContain("TEMP B-TREE");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
