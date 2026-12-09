import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { astSearch, type SearchInput } from "../src/ast-search.ts";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-ast-search-")));
  mkdirSync(join(workspace, "src/deep"), { recursive: true });
  mkdirSync(join(workspace, "node_modules/dep"), { recursive: true });
  writeFileSync(
    join(workspace, "src/a.ts"),
    [
      "const log = console;",
      "log.info('a');",
      "console.log('x', 1);",
      "console.log(",
      "  'multi',",
      "  2,",
      ");",
      "function add(a: number, b: number): number { return a + b; }",
      "const same = add(1, 1);",
      "const diff = add(1, 2);",
      "let mutable = 1; const fixed = 2;",
      "export async function run(): Promise<void> {}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(workspace, "src/deep/b.tsx"),
    "export const v = <div>{console.log(1)}</div>;\n",
  );
  writeFileSync(join(workspace, "src/c.js"), "console.log('js'); function f(x) { return x; }\n");
  writeFileSync(join(workspace, "node_modules/dep/index.ts"), "console.log('dep');\n");
  symlinkSync(join(workspace, "src"), join(workspace, "linked"));
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const search = (input: SearchInput, limits?: Limits) =>
  astSearch(workspace, input, new AbortController().signal, limits);

it("snippetLines and maxFileBytes bound what a search shows and reads", async () => {
  const two = await search({ pattern: "console.log($$$)" }, { ...DEFAULT_LIMITS, snippetLines: 2 });
  expect(two.matches[1]?.text.split("\n")).toHaveLength(2);
  expect(two.matches[1]?.text).toMatch(/…$/u);
  const tiny = await search(
    { pattern: "console.log($$$)" },
    { ...DEFAULT_LIMITS, maxFileBytes: 10 },
  );
  expect(tiny).toMatchObject({ count: 0, files: 0 });
});

it("matches call shapes with list wildcards across files, skipping dependencies and symlinks", async () => {
  const result = await search({ pattern: "console.log($$$)" });
  expect(result.matches.map((m) => `${m.path}:${m.startLine}-${m.endLine}`)).toEqual([
    "src/a.ts:3-3",
    "src/a.ts:4-7",
    "src/deep/b.tsx:1-1",
  ]);
  expect(result.matches[1]?.text).toContain("'multi'");
  expect(result).toMatchObject({ count: 3, files: 2, truncated: false });
});

it("a single metavariable matches exactly one node and reports what it captured", async () => {
  const result = await search({ pattern: "$A.info($B)" });
  expect(result.matches).toHaveLength(1);
  expect(result.matches[0]?.captures).toEqual([
    { key: "A", value: "log" },
    { key: "B", value: "'a'" },
  ]);
  expect(await search({ pattern: "console.log($A)" })).toMatchObject({ count: 1 });
  expect(await search({ pattern: "console.log($A, $B)" })).toMatchObject({ count: 2 });
});

it("a repeated metavariable must match identical text", async () => {
  const pair = await search({ pattern: "add($X, $X)" });
  expect(pair.matches.map((m) => m.text)).toEqual(["add(1, 1)"]);
  const any = await search({ pattern: "add($X, $Y)" });
  expect(any.count).toBe(2);
});

it("matches declarations and distinguishes literal differences", async () => {
  const fn = await search({ pattern: "function $F($$$ARGS): $R { $$$ }" });
  expect(fn.matches[0]?.captures).toEqual(
    expect.arrayContaining([
      { key: "F", value: "add" },
      { key: "ARGS", value: "a: number, b: number" },
    ]),
  );
  expect((await search({ pattern: "const $N = 2" })).matches.map((m) => m.text)).toEqual([
    "const fixed = 2;",
  ]);
  expect((await search({ pattern: "function $F(): Promise<$T> {}" })).matches[0]?.captures).toEqual(
    [
      { key: "F", value: "run" },
      { key: "T", value: "void" },
    ],
  );
  expect(await search({ pattern: "a - b" })).toMatchObject({ count: 0 });
  expect(await search({ pattern: "a + b" })).toMatchObject({ count: 1 });
  expect(await search({ pattern: "console.log('nope')" })).toMatchObject({ count: 0 });
});

it("language, paths and maxResults narrow the search", async () => {
  expect(
    (await search({ pattern: "console.log($$$)", language: "javascript" })).matches,
  ).toMatchObject([{ path: "src/c.js" }]);
  expect((await search({ pattern: "console.log($$$)", paths: ["src/deep"] })).count).toBe(1);
  expect((await search({ pattern: "console.log($$$)", paths: ["*.tsx"] })).count).toBe(1);
  expect((await search({ pattern: "console.log($$$)", paths: ["src/{a,c}.*"] })).count).toBe(2);
  const capped = await search({ pattern: "console.log($$$)", maxResults: 1 });
  expect(capped).toMatchObject({ count: 1, truncated: true });
});

it("other languages are reported unsupported rather than silently empty", async () => {
  const result = await search({ pattern: "fn $A() {}", language: "cobol" });
  expect(result).toMatchObject({ count: 0, supported: ["typescript", "javascript"] });
  expect(result.message).toMatch(/Unsupported language: cobol/u);
});

it("rejects unparsable and multi-statement patterns with a clear reason", async () => {
  await expect(search({ pattern: "function (" })).rejects.toThrow(/Invalid pattern/u);
  await expect(search({ pattern: "a(); b();" })).rejects.toThrow(/exactly one/u);
  await expect(search({})).rejects.toThrow(/Pattern required/u);
});

it("stops when cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(astSearch(workspace, { pattern: "$A" }, controller.signal)).rejects.toThrow(
    "Cancelled",
  );
});

it("skip pages past maxResults and the result says how to ask for the next page", async () => {
  const limits = { ...DEFAULT_LIMITS };
  const first = await search({ pattern: "console.log($$$)", maxResults: 2 }, limits);
  expect(first.matches).toHaveLength(2);
  expect(first.message).toContain("skip=2");
  const rest = await search({ pattern: "console.log($$$)", maxResults: 2, skip: 2 }, limits);
  const all = await search({ pattern: "console.log($$$)" });
  expect([...first.matches, ...rest.matches]).toEqual(all.matches.slice(0, 4));
  expect(rest.matches[0]?.path).toBe(all.matches[2]?.path);
});
