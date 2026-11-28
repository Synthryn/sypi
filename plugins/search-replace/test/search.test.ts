import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { compile, Refusal, search, type Query } from "../src/search.ts";
import { cleanup, project, settings } from "./helpers.ts";

afterEach(cleanup);

const ripgrep = (() => {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const ENGINES = ripgrep ? (["builtin", "ripgrep"] as const) : (["builtin"] as const);

const tree = () =>
  project({
    ".gitignore": "dist/\n*.log\n!keep.log\n/local.txt\n",
    "src/app.ts":
      "const total = add(1, 2);\nfunction add(a, b) { return a + b; }\n// TODO: Add more\n",
    "src/util.ts": "export const ADD = 1;\nvoid 0;\n",
    "src/nested/.gitignore": "secret.ts\n",
    "src/nested/secret.ts": "add(secret)\n",
    "src/nested/shown.ts": "add(shown)\n",
    "docs/guide.md": "Add things\nadding\nnothing\n",
    "dist/out.js": "add(1)\n",
    "debug.log": "add\n",
    "keep.log": "add\n",
    "local.txt": "add\n",
    "sub/local.txt": "add\n",
    "node_modules/pkg/index.js": "add\n",
    ".hidden/x.txt": "add\n",
    "bin.dat": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("add")]),
  });

const ask = (pattern: string, more: Partial<Query> = {}): Query => ({
  pattern,
  regex: false,
  caseSensitive: false,
  wholeWord: false,
  include: "",
  exclude: "",
  ...more,
});
const paths = (found: { files: readonly { path: string }[] }) => found.files.map((f) => f.path);

describe.each(ENGINES)("search with %s", (engine) => {
  const config = (given: Record<string, unknown> = {}) => settings({ engine, ...given });

  it("finds matches by file and line, in path order, and leaves out what git ignores", async () => {
    const found = await search(tree(), ask("add"), config());
    expect(found.engine).toBe(engine);
    expect(paths(found)).toEqual([
      "docs/guide.md",
      "keep.log",
      "src/app.ts",
      "src/nested/shown.ts",
      "src/util.ts",
      "sub/local.txt",
    ]);
    const app = found.files.find((f) => f.path === "src/app.ts");
    expect(app?.hits.map((hit) => [hit.line, hit.ranges])).toEqual([
      [1, [[14, 17]]],
      [2, [[9, 12]]],
      [3, [[9, 12]]],
    ]);
    expect(found.matches).toBe(9);
  });

  it("case, whole word and regex change what matches", async () => {
    const root = tree();
    const sensitive = await search(root, ask("add", { caseSensitive: true }), config());
    expect(sensitive.files.find((f) => f.path === "src/util.ts")).toBeUndefined();
    const word = await search(root, ask("add", { wholeWord: true }), config());
    expect(word.files.find((f) => f.path === "docs/guide.md")?.hits.map((h) => h.line)).toEqual([
      1,
    ]);
    const regex = await search(root, ask("^f\\w+ (add)\\(", { regex: true }), config());
    expect(paths(regex)).toEqual(["src/app.ts"]);
    const literal = await search(root, ask("add(1", { regex: false }), config());
    expect(paths(literal)).toEqual(["src/app.ts"]);
  });

  it("include and exclude globs narrow the files", async () => {
    const root = tree();
    expect(paths(await search(root, ask("add", { include: "*.md" }), config()))).toEqual([
      "docs/guide.md",
    ]);
    expect(
      paths(await search(root, ask("add", { include: "src/**/*.ts, *.md" }), config())),
    ).toEqual(["docs/guide.md", "src/app.ts", "src/nested/shown.ts", "src/util.ts"]);
    expect(paths(await search(root, ask("add", { exclude: "src docs" }), config()))).toEqual([
      "keep.log",
      "sub/local.txt",
    ]);
    expect(
      paths(await search(root, ask("add", { include: "src/{app,util}.ts" }), config())),
    ).toEqual(["src/app.ts", "src/util.ts"]);
  });

  it("settings decide hidden files, .gitignore and ignored names", async () => {
    const root = tree();
    const hidden = await search(root, ask("add"), config({ includeHidden: true }));
    expect(paths(hidden)).toContain(".hidden/x.txt");
    expect(paths(hidden)).not.toContain(".gitignore");
    const all = await search(root, ask("add"), config({ respectGitignore: false }));
    expect(paths(all)).toEqual(expect.arrayContaining(["debug.log", "dist/out.js", "local.txt"]));
    expect(paths(all)).not.toContain("node_modules/pkg/index.js");
    const named = await search(root, ask("add"), config({ ignore: ["docs", "node_modules"] }));
    expect(paths(named)).not.toContain("docs/guide.md");
  });

  it("caps the matches and says so", async () => {
    const root = project({ "a.txt": "x\n".repeat(50), "b.txt": "x\n".repeat(50) });
    const per = await search(root, ask("x"), config({ maxMatchesPerFile: 10, maxMatches: 1000 }));
    expect(per.files.map((f) => [f.count, f.capped])).toEqual([
      [10, true],
      [10, true],
    ]);
    const total = await search(root, ask("x"), config({ maxMatches: 60, maxMatchesPerFile: 50 }));
    expect(total.matches).toBe(100);
    const few = await search(root, ask("x"), config({ maxMatches: 10, maxMatchesPerFile: 6 }));
    expect(few.stopped).toMatch(/first 10 matches/u);
    expect(few.matches).toBe(12);
  });

  it("skips files over the size limit and lines over the line limit", async () => {
    const root = project({
      "big.txt": `needle ${"y".repeat(2048)}\n`,
      "long.txt": `needle ${"z".repeat(300)}\nneedle short\n`,
    });
    const found = await search(root, ask("needle"), config({ maxFileKiB: 1, maxLineChars: 200 }));
    expect(paths(found)).toEqual(["long.txt"]);
    expect(found.files[0]?.hits.map((h) => h.line)).toEqual([2]);
  });

  it("matches a file with Windows line endings without the carriage return", async () => {
    const found = await search(
      project({ "w.txt": "one\r\ntwo needle\r\n" }),
      ask("needle$", { regex: true }),
      config(),
    );
    expect(found.files[0]?.hits).toEqual([{ line: 2, text: "two needle", ranges: [[4, 10]] }]);
  });
});

describe("the request", () => {
  it("refuses empty, over-long and invalid patterns with words", async () => {
    expect(() => compile(ask(""))).toThrow(Refusal);
    expect(() => compile(ask("x".repeat(501)))).toThrow(/longer than 500/u);
    expect(() => compile(ask("(", { regex: true }))).toThrow(/Not a valid regular expression/u);
    expect(compile(ask("(")).test("a(b")).toBe(true);
  });

  it("a pattern ripgrep rejects falls back to the walker and still finds it", async () => {
    const root = project({ "a.txt": "foobar\nfoo baz\n" });
    const found = await search(
      root,
      ask("foo(?= baz)", { regex: true }),
      settings({ engine: "auto" }),
    );
    expect(found.files.map((f) => f.hits.map((h) => h.line))).toEqual([[2]]);
    expect(found.engine).toBe("builtin");
  });

  it("stops when the time is up", async () => {
    const root = project({ "a.txt": "x\n", "b.txt": "x\n" });
    let now = 0;
    const found = await search(root, ask("x"), settings({ timeoutSeconds: 1 }), () => (now += 600));
    expect(found.stopped).toMatch(/longer than 1 seconds/u);
  });
});
