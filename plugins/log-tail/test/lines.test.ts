import { expect, it } from "vitest";
import { Tail } from "../src/tails.ts";
import { DEFAULTS } from "../src/config.ts";
import { matcher, parseLine, redactor } from "../src/lines.ts";

it("levels are found in the usual shapes and a line that says nothing has none", () => {
  const levels = [
    "2026-11-28T10:00:00Z ERROR db down",
    "2026-11-28 10:00:00 [warn] disk at 91%",
    "time=2026 level=info msg=started",
    "Error: connect ECONNREFUSED 127.0.0.1:5432",
    "warning: unused variable x",
    "FATAL out of memory",
    "[debug] cache warm",
    "listening on :8080",
    "we handled the error gracefully",
  ].map((line) => parseLine(line, true).level);
  expect(levels).toEqual(["error", "warn", "info", "error", "warn", "fatal", "debug", "", ""]);
});

it("a JSON line is shown as time, level, message and its other fields; prettyJson off leaves it raw", () => {
  const raw =
    '{"time":"2026-11-28T10:01:00Z","level":"error","msg":"charge failed","order":17,"reason":"card declined","ctx":{"a":1}}';
  expect(parseLine(raw, true)).toEqual({
    level: "error",
    text: '2026-11-28T10:01:00Z ERROR charge failed  order=17 reason="card declined" ctx={"a":1}',
  });
  expect(parseLine('{"level":50,"msg":"numeric","ts":1700000000}', true)).toMatchObject({
    level: "error",
    text: "2023-11-14T22:13:20.000Z ERROR numeric",
  });
  expect(parseLine(raw, false).text).toBe(raw);
  expect(parseLine("{not json ERROR", true)).toMatchObject({ level: "error" });
});

it("secrets are hidden, also inside JSON, with the settings' own patterns too", () => {
  const hide = redactor(["acct-\\d+"]);
  expect(hide("login password=hunter2 for acct-99")).toBe(
    "login password=[redacted] for [redacted]",
  );
  expect(hide('{"token":"abc123","ok":1}')).toBe('{"token":"[redacted]","ok":1}');
  expect(hide("Authorization: Bearer abcdefghijklmnop")).not.toContain("abcdefghijklmnop");
});

it("stack frames take the level of the line before, and blank lines are dropped", () => {
  const tail = new Tail("t1", "x", "file", "k", ["x"], DEFAULTS, () => undefined);
  for (const line of ["ERROR boom", "    at a (a.js:1)", "", "INFO fine", "    detail"])
    tail.add(line, "x");
  expect(tail.lines.map((line) => [line.n, line.level])).toEqual([
    [1, "error"],
    [2, "error"],
    [3, "info"],
    [4, "info"],
  ]);
});

it("the buffer keeps the newest lines and numbers keep counting", () => {
  const tail = new Tail(
    "t1",
    "x",
    "file",
    "k",
    ["x"],
    { ...DEFAULTS, bufferLines: 100 },
    () => undefined,
  );
  for (let at = 1; at <= 500; at++) tail.add(`line ${at}`, "x");
  expect(tail.lines.at(-1)?.n).toBe(500);
  expect(tail.lines.length).toBeLessThanOrEqual(356);
  expect(tail.find(500)?.text).toBe("line 500");
  expect(tail.find(1)).toBeUndefined();
});

it("a regular expression filter that does not compile is refused; text matches any case", () => {
  expect(matcher({ text: "BOOM", regex: false })("a boom b")).toBe(true);
  expect(matcher({ text: "a.c", regex: false })("abc")).toBe(false);
  expect(matcher({ text: "a.c", regex: true })("ABC")).toBe(true);
  expect(() => matcher({ text: "(", regex: true })).toThrow("not a valid regular expression");
});
