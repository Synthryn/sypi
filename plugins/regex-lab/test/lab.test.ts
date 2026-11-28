import { expect, it } from "vitest";
import { unified } from "../src/diff.ts";
import { analyze, fromField, highlight, toField, type Request } from "../src/lab.ts";

const run = (over: Partial<Request>) =>
  analyze({
    pattern: "a",
    flags: "g",
    text: "",
    maxMatches: 100,
    timeoutMs: 2000,
    forceGlobal: false,
    ...over,
  });

it("lists every match with its index, numbered and named groups", async () => {
  const a = await run({
    pattern: String.raw`(?<year>\d{4})-(\d\d)(x)?`,
    text: "on 2026-11 and 1999-01x",
  });
  expect(a.error).toBe("");
  expect(a.matches.map((m) => [m.index, m.text])).toEqual([
    [3, "2026-11"],
    [15, "1999-01x"],
  ]);
  expect(a.matches[0]?.groups).toEqual([
    { name: "year", text: "2026", matched: true },
    { name: "2", text: "11", matched: true },
    { name: "3", text: "", matched: false },
  ]);
});

it("steps over empty matches instead of looping, and by whole characters with u", async () => {
  expect((await run({ pattern: "x*", text: "ab" })).matches.map((m) => m.index)).toEqual([0, 1, 2]);
  const emoji = await run({ pattern: "", flags: "gu", text: "😀a" });
  expect(emoji.matches.map((m) => m.index)).toEqual([0, 2, 3]);
});

it("finds one match without g and every match when forceGlobal adds it", async () => {
  expect((await run({ pattern: "a", flags: "", text: "aaa" })).matches).toHaveLength(1);
  const forced = await run({ pattern: "a", flags: "", text: "aaa", forceGlobal: true });
  expect(forced).toMatchObject({ addedGlobal: true, flags: "g" });
  expect(forced.matches).toHaveLength(3);
});

it("caps the matches and says there were more", async () => {
  const a = await run({ pattern: "a", text: "aaaaa", maxMatches: 2 });
  expect(a).toMatchObject({ truncated: true });
  expect(a.matches).toHaveLength(2);
});

it("replaces with $ patterns exactly as String.replace does", async () => {
  const a = await run({
    pattern: String.raw`(?<first>\w+) (\w+)`,
    text: "ada lovelace",
    replacement: "$2, $<first> [$&]",
  });
  expect(a.replaced).toBe("lovelace, ada [ada lovelace]");
  expect((await run({ pattern: "a", text: "aa", flags: "", replacement: "b" })).replaced).toBe(
    "ba",
  );
});

it("reports a syntax error or an unknown flag without running", async () => {
  expect((await run({ pattern: "(" })).error).toMatch(/Invalid regular expression/u);
  expect((await run({ flags: "gz" })).error).toBe("Unknown flag “z”; use dgimsuvy.");
  expect((await run({ flags: "uv" })).error).toBe("The u and v flags cannot be combined.");
});

it("stops a pattern that backtracks without end and says so", async () => {
  const started = Date.now();
  const a = await run({
    pattern: "^(a+)+$",
    flags: "",
    text: `${"a".repeat(60)}!`,
    timeoutMs: 200,
  });
  expect(a).toMatchObject({ timedOut: true, matches: [] });
  expect(a.error).toMatch(/Stopped after 200 ms/u);
  expect(a.risk.map((r) => r.level)).toEqual(["high"]);
  expect(Date.now() - started).toBeLessThan(2500);
  // the next run is unaffected by the stopped one
  expect((await run({ text: "a" })).matches).toHaveLength(1);
});

it("highlights matches, cuts at the limit and marks the cut", () => {
  const matches = [
    { index: 1, length: 2, text: "bc", groups: [] },
    { index: 5, length: 0, text: "", groups: [] },
  ];
  expect(highlight("abcdefgh", matches, "[", "]", 100)).toBe("a[bc]de[]fgh");
  expect(highlight("abcdefgh", matches, "«", "»", 3)).toBe("a«bc»…");
});

it("round-trips a text through its one-line field", () => {
  const text = "a\\n\tb\nc";
  expect(toField(text)).toBe("a\\\\n\\tb\\nc");
  expect(fromField(toField(text))).toBe(text);
});

it("writes a unified diff with context around each change", () => {
  const before = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n");
  const after = ["a", "B", "c", "d", "e", "f", "g", "H"].join("\n");
  expect(unified(before, after, 1, 1000)).toBe(
    ["@@ -1,3 +1,3 @@", " a", "-b", "+B", " c", "@@ -7,2 +7,2 @@", " g", "-h", "+H"].join("\n"),
  );
  expect(unified("a", "a", 2, 100)).toBe("");
  expect(unified("a\nb", "a\nb\nc", 0, 100)).toBe("@@ -3,0 +3,1 @@\n+c");
  expect(unified("x\ny\nz", "q\nr\ns", 0, 12)).toContain("the preview is cut");
});
