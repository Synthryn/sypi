import { matchesToolSchema } from "sypi/sdk/contributions";
import { afterEach, expect, it } from "vitest";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { app, cleanup, folder } from "./helpers.ts";

afterEach(cleanup);

const schemas = (id: string) => {
  const tool = manifest.tools.find((item) => item.contributionId === id);
  if (!tool) throw new Error(id);
  return tool as unknown as { inputSchema: never; outputSchema: never };
};
const valid = (id: string, input: unknown, out: unknown) => {
  const { inputSchema, outputSchema } = schemas(id);
  expect(matchesToolSchema(inputSchema, input as never)).toBe(true);
  expect(matchesToolSchema(outputSchema, out as never), JSON.stringify(out).slice(0, 300)).toBe(
    true,
  );
};

it("regex.test returns matches with groups, timing and no risk for a safe pattern", async () => {
  const t = app(folder());
  const input = { pattern: String.raw`(?<k>\w+)=(\d+)`, flags: "g", text: "a=1 b=22 c" };
  const out = await t.call("regex.test", input);
  valid("regex.test", input, out);
  expect(out).toMatchObject({
    ok: true,
    matchCount: 2,
    flags: "g",
    timedOut: false,
    risk: [],
    summary: expect.stringContaining("2 matches"),
  });
  expect(out["matches"]).toEqual([
    {
      index: 0,
      length: 3,
      text: "a=1",
      groups: [
        { name: "k", text: "a", matched: true },
        { name: "2", text: "1", matched: true },
      ],
    },
    {
      index: 4,
      length: 4,
      text: "b=22",
      groups: [
        { name: "k", text: "b", matched: true },
        { name: "2", text: "22", matched: true },
      ],
    },
  ]);
});

it("uses the flags exactly as given: without g only the first match", async () => {
  const t = app(folder());
  expect(await t.call("regex.test", { pattern: "a", text: "aaa" })).toMatchObject({
    matchCount: 1,
    flags: "",
  });
});

it("returns the replaced text, and whether it changed", async () => {
  const t = app(folder());
  const input = {
    pattern: String.raw`(\w+)@(\w+)`,
    flags: "g",
    text: "ada@x bob@y",
    replacement: "$2:$1",
  };
  const out = await t.call("regex.test", input);
  valid("regex.test", input, out);
  expect(out).toMatchObject({ replaced: "x:ada y:bob", changed: true });
  expect(await t.call("regex.test", { pattern: "z", text: "abc", replacement: "q" })).toMatchObject(
    {
      replaced: "abc",
      changed: false,
    },
  );
});

it("reads a workspace file by path and refuses one outside the workspace", async () => {
  const root = folder({ "src/a.ts": "TODO one\nTODO two\n" });
  const t = app(root);
  expect(
    await t.call("regex.test", { pattern: "TODO", flags: "g", path: "src/a.ts" }),
  ).toMatchObject({
    ok: true,
    matchCount: 2,
  });
  const missing = await t.call("regex.test", { pattern: "x", path: "nope.txt" });
  expect(missing).toMatchObject({ ok: false, error: "Nothing at nope.txt in the workspace." });
  expect(await t.call("regex.test", { pattern: "x", path: "../outside" })).toMatchObject({
    ok: false,
  });
  expect(await t.call("regex.test", { pattern: "x" })).toMatchObject({
    ok: false,
    error: "Give the text to test, or a path of a workspace file.",
  });
});

it("a syntax error is a result, not a failed call", async () => {
  const t = app(folder());
  const input = { pattern: "(", text: "x" };
  const out = await t.call("regex.test", input);
  valid("regex.test", input, out);
  expect(out).toMatchObject({
    ok: false,
    error: expect.stringContaining("Invalid regular expression"),
  });
});

it("a catastrophic pattern comes back timed out with its risk, and the timeout is a setting", async () => {
  const t = app(folder(), { timeoutMs: 150 });
  const input = { pattern: "^(a+)+$", text: `${"a".repeat(60)}!` };
  const started = Date.now();
  const out = await t.call("regex.test", input);
  valid("regex.test", input, out);
  expect(out).toMatchObject({ ok: false, timedOut: true, elapsedMs: 150 });
  expect(out["risk"]).toMatchObject([{ level: "high" }]);
  expect(Date.now() - started).toBeLessThan(2500);
  t.nextConfig({ timeoutMs: 600 });
  expect(await t.call("regex.test", input)).toMatchObject({ elapsedMs: 600 });
});

it("maxMatches caps the list, and the setting caps what the model asks", async () => {
  const t = app(folder(), { maxMatches: 3 });
  const text = "a".repeat(10);
  expect(await t.call("regex.test", { pattern: "a", flags: "g", text })).toMatchObject({
    matchCount: 3,
    truncated: true,
  });
  const less = await t.call("regex.test", { pattern: "a", flags: "g", text, maxMatches: 2 });
  expect(less["matches"]).toHaveLength(2);
  const more = await t.call("regex.test", { pattern: "a", flags: "g", text, maxMatches: 200 });
  expect(more["matches"]).toHaveLength(3);
  t.nextConfig({ maxMatches: 8 });
  expect(
    (await t.call("regex.test", { pattern: "a", flags: "g", text, maxMatches: 200 }))["matches"],
  ).toHaveLength(8);
});

it("a huge result is cut to fit one host frame", async () => {
  const t = app(folder());
  const big = "word ".repeat(4000);
  const out = await t.call("regex.test", {
    pattern: String.raw`(\w)(\w)(\w)(\w)`,
    flags: "g",
    text: big,
    maxMatches: 200,
  });
  expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(60_000);
});

it("regex.explain lists tokens, groups, flags and risk", async () => {
  const t = app(folder());
  const input = { pattern: String.raw`^(?<n>\d+)(a+)+$`, flags: "gi" };
  const out = await t.call("regex.explain", input);
  valid("regex.explain", input, out);
  expect(out).toMatchObject({
    ok: true,
    groups: [
      { index: 1, name: "n" },
      { index: 2, name: "" },
    ],
    flags: [
      { flag: "g", meaning: "find every match, not just the first" },
      { flag: "i", meaning: "ignore letter case" },
    ],
  });
  expect((out["parts"] as { text: string; meaning: string }[])[0]).toEqual({
    text: "^",
    meaning: "the start of the input",
    depth: 0,
  });
  expect(out["risk"]).toMatchObject([{ level: "high" }]);
  const bad = await t.call("regex.explain", { pattern: "[" });
  valid("regex.explain", { pattern: "[" }, bad);
  expect(bad).toMatchObject({ ok: false, parts: [] });
});

it("rejects arguments it does not know", async () => {
  const t = app(folder());
  await expect(t.call("regex.test", { pattern: "a", text: "a", extra: 1 })).rejects.toThrow(
    /Invalid input/u,
  );
  await expect(t.call("regex.test", { pattern: "a", text: "a", maxMatches: 0 })).rejects.toThrow(
    /maxMatches/u,
  );
});
