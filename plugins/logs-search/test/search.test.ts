import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const file = { sources: [{ name: "app", kind: "file", target: "logs/*.log" }] };

it("with no query it shows warnings and worse, folding repeats with a count and first and last seen", async () => {
  const result = await app(project(), file).call("logs.search");
  expect(result.status).toBe("ok");
  expect(result.columns).toEqual([
    "level",
    "count",
    "first seen",
    "last seen",
    "message",
    "source",
  ]);
  const db = result.rows.find((row) => row[4]?.includes("db connection refused"));
  expect(db).toEqual([
    "error",
    "3",
    "2026-11-28T10:00:05Z",
    "2026-11-28T10:30:00Z",
    expect.any(String),
    "app",
  ]);
  expect(
    result.rows.map((row) => row[0]).toSorted((a, b) => (a ?? "").localeCompare(b ?? "")),
  ).toEqual(["error", "error", "fatal", "warn"]);
  expect(result.rows.some((row) => row[4]?.includes("server started"))).toBe(false);
  expect(result).toMatchObject({ matches: 6, groups: 4, scanned: 8 });
  expect(result.text).toContain(
    "> 2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432 (attempt 1)",
  );
  expect(result.text).toContain("| 2026-11-28T10:00:10Z ERROR db connection refused");
});

it("a text search looks at every level; a level, a window and a limit narrow it", async () => {
  const box = app(project(), file);
  expect((await box.call("logs.search", { query: "STARTED" })).rows).toHaveLength(1);
  expect((await box.call("logs.search", { level: "fatal" })).rows.map((row) => row[4])).toEqual([
    "out of memory",
  ]);
  const recent = await box.call("logs.search", { since: "30m" });
  expect(recent.rows.map((row) => row[0])).toEqual(["fatal"]);
  const dated = await box.call("logs.search", { since: "2026-11-28T11:30:00Z", level: "any" });
  expect(dated.matches).toBe(1);
  const one = await box.call("logs.search", { limit: 1 });
  expect(one.rows).toHaveLength(1);
  expect(one.truncated).toBe(true);
});

it("a regex finds lines and an invalid or doubled filter is refused before anything is read", async () => {
  const box = app(project(), file);
  expect((await box.call("logs.search", { regex: "attempt \\d+\\)$" })).matches).toBe(3);
  expect((await box.call("logs.search", { regex: "(" })).refused).toBe(true);
  const both = await box.call("logs.search", { regex: "a", query: "b" });
  expect(both.summary).toContain("either query or regex");
  expect((await box.call("logs.search", { since: "yesterday-ish" })).summary).toContain("since");
});

it("group off lists each match in time order with its context", async () => {
  const result = await app(project(), file).call("logs.search", { group: false, query: "refused" });
  expect(result.columns).toEqual(["time", "level", "source", "message"]);
  expect(result.rows.map((row) => row[0])).toEqual([
    "2026-11-28T10:00:05Z",
    "2026-11-28T10:00:10Z",
    "2026-11-28T10:30:00Z",
  ]);
  expect(result.groups).toBe(0);
  expect(result.text).toContain("| at connect".replace("| at", "|     at"));
});

it("a stack of messages that differ only in numbers, ids and quoted values is one group", async () => {
  const lines = [
    'ERROR job 1 failed for "a"',
    'ERROR job 22 failed for "bb"',
    "ERROR job 3 timed out",
  ].join("\n");
  const result = await app(project({ "logs/x.log": lines }), {
    sources: [{ name: "x", kind: "file", target: "logs/x.log" }],
  }).call("logs.search");
  expect(result.rows.map((row) => [row[1], row[4]])).toEqual([
    ["2", 'job 1 failed for "a"'],
    ["1", "job 3 timed out"],
  ]);
});

it("secrets in log lines are hidden unless the setting is off, and custom patterns apply", async () => {
  const hidden = await app(project(), file).call("logs.search", { query: "login" });
  expect(JSON.stringify(hidden)).not.toContain("hunter2");
  expect(hidden.text).toContain("password=[redacted]");
  const open = await app(project(), { ...file, redact: false }).call("logs.search", {
    query: "login",
  });
  expect(open.text).toContain("hunter2");
  const custom = await app(project(), { ...file, redactPatterns: ["bob"] }).call("logs.search", {
    query: "login",
  });
  expect(custom.text).not.toContain("bob");
});

it("the result is bounded: the byte budget cuts the text, the file budget cuts what is read", async () => {
  const many = Array.from(
    { length: 400 },
    (_, at) =>
      `ERROR distinct failure number-${"x".repeat(at % 7)}${String.fromCharCode(97 + (at % 26))}${at}q${"z".repeat(at % 5)} word${at % 17}`,
  );
  const box = app(project({ "logs/big.log": many.join("\n") }), {
    sources: [{ name: "big", kind: "file", target: "logs/big.log" }],
    outputBytes: 1000,
    maxBytes: 10000,
  });
  const result = await box.call("logs.search", { group: false, limit: 200 });
  expect(result.text.length).toBeLessThan(1200);
  expect(result.truncated).toBe(true);
  expect(result.scanned).toBeLessThan(400);
});

it("a source that is not configured, or none at all, is refused with what exists", async () => {
  const box = app(project(), {
    sources: [
      { name: "app", kind: "file", target: "logs/*.log" },
      { name: "other", kind: "docker", target: "web" },
    ],
  });
  const unknown = await box.call("logs.search", { source: "nope" });
  expect(unknown.refused).toBe(true);
  expect(unknown.summary).toContain("app, other");
  expect((await app(project(), { sources: [] }).call("logs.search")).summary).toContain(
    "No log sources",
  );
  expect((await app(project(), { enabled: false }).call("logs.search")).summary).toContain(
    "turned off",
  );
});
