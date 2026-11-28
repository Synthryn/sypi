import { afterEach, describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { Scanner } from "../src/scan.ts";
import { cleanup, project, write } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  "src/a.ts": [
    "const s = 'TODO not a comment';",
    "// TODO: wire the cache",
    "/* FIXME(ann) handle empty */",
    " * HACK - works around the parser */",
  ].join("\n"),
  "src/b.py": "x = 1  # NOTE keep in sync\n# XXX remove\n",
  "node_modules/dep/index.js": "// TODO vendored\n",
  "dist/out.js": "// TODO generated\n",
  "bin.dat": "// TODO\0binary",
};

const found = (root: string, config: unknown = null) =>
  new Scanner(root)
    .scan(configuration(config), true)
    .items.map((item) => `${item.path}:${item.line} ${item.tag} ${item.text}`);

describe("scanner", () => {
  it("finds tags in comments only, skipping ignored folders and binary files", () => {
    expect(found(project(FILES))).toEqual([
      "src/a.ts:2 TODO wire the cache",
      "src/a.ts:3 FIXME handle empty",
      "src/a.ts:4 HACK works around the parser",
      "src/b.py:1 NOTE keep in sync",
      "src/b.py:2 XXX remove",
    ]);
  });

  it("follows .gitignore inside a repository", () => {
    const root = project(
      { ...FILES, ".gitignore": "src/b.py\n" },
      { date: "2020-01-01T00:00:00Z" },
    );
    expect(found(root).map((line) => line.split(" ")[0])).not.toContain("src/b.py:1");
    expect(found(root)).toHaveLength(3);
  });

  it("follows the tags, the comment rule, the case rule and the ignore list", () => {
    const root = project(FILES);
    expect(found(root, { tags: ["FIXME"] })).toEqual(["src/a.ts:3 FIXME handle empty"]);
    expect(found(root, { commentsOnly: false, tags: ["TODO"] })).toContain(
      "src/a.ts:1 TODO not a comment';",
    );
    expect(found(project({ "a.ts": "// todo lower\n" }), { caseSensitive: false })).toEqual([
      "a.ts:1 TODO lower",
    ]);
    // The list replaces the defaults: src is skipped, dist and node_modules are no longer.
    expect(found(root, { ignore: ["src"] }).map((line) => line.split(":")[0])).toEqual([
      "dist/out.js",
      "node_modules/dep/index.js",
    ]);
  });

  it("takes a custom pattern with tag and text groups", () => {
    const root = project({ "a.ts": "// @ticket(OPS-12): rotate keys\n// TODO plain\n" });
    expect(found(root, { pattern: String.raw`@(?<tag>ticket)\((?<text>[^)]*)\)` })).toEqual([
      "a.ts:1 ticket OPS-12",
    ]);
  });

  it("rescans only changed files and notices new and removed ones", () => {
    const root = project({ "a.ts": "// TODO one\n", "b.ts": "// TODO two\n" });
    const scanner = new Scanner(root);
    const config = configuration(null);
    expect(scanner.scan(config, true).items).toHaveLength(2);
    write(root, { "a.ts": "// TODO one\n// FIXME three\n", "c.ts": "// HACK four\n" });
    const next = scanner.scan(config, true);
    expect(next.items.map((item) => item.text)).toEqual(["one", "three", "two", "four"]);
    expect(next.files).toBe(3);
  });

  it("reuses a scan inside scanSeconds and rescans when forced", () => {
    const root = project({ "a.ts": "// TODO one\n" });
    const scanner = new Scanner(root, () => 1000);
    const config = configuration({ scanSeconds: 60 });
    scanner.scan(config);
    write(root, { "b.ts": "// TODO two\n" });
    expect(scanner.scan(config).items).toHaveLength(1);
    expect(scanner.scan(config, true).items).toHaveLength(2);
  });

  it("stops at the limits and says so", () => {
    const files = Object.fromEntries(
      Array.from({ length: 60 }, (_, n) => [`f${n}.ts`, "// TODO x\n"]),
    );
    const scan = new Scanner(project(files)).scan(configuration({ maxItems: 50 }), true);
    expect(scan.items).toHaveLength(50);
    expect(scan.capped).toBe(true);
    expect(DEFAULTS.maxItems).toBeGreaterThan(50);
  });
});

describe("blame", () => {
  it("gives committed markers an author and age, and flags uncommitted ones", () => {
    const root = project({ "a.ts": "// TODO old\n" }, { date: "2025-01-01T00:00:00Z" });
    write(root, { "a.ts": "// TODO old\n// FIXME new\n" });
    const scanner = new Scanner(root, () => Date.parse("2026-06-01"));
    const config = configuration(null);
    const { items } = scanner.scan(config, true);
    scanner.blame(items, config);
    expect(items[0]).toMatchObject({ author: "Ada", uncommitted: false });
    expect(Math.round(((items[0]?.changedAt ?? 0) - Date.parse("2025-01-01")) / 86400000)).toBe(0);
    expect(items[1]).toMatchObject({ author: "uncommitted", uncommitted: true });
  });

  it("is off with blame false and outside git", () => {
    const root = project({ "a.ts": "// TODO old\n" }, { date: "2025-01-01T00:00:00Z" });
    const scanner = new Scanner(root);
    const off = configuration({ blame: false });
    const { items } = scanner.scan(off, true);
    scanner.blame(items, off);
    expect(items[0]?.author).toBeUndefined();
    const plain = new Scanner(project({ "a.ts": "// TODO x\n" }));
    const scan = plain.scan(configuration(null), true);
    plain.blame(scan.items, configuration(null));
    expect(scan.items[0]?.author).toBeUndefined();
  });
});

describe("configuration", () => {
  it("refuses unknown keys, bad values and a pattern that does not compile", () => {
    expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ itemsShown: 99 })).toThrow(/itemsShown/u);
    expect(() => configuration({ groupBy: "folder" })).toThrow(/groupBy/u);
    expect(() => configuration({ pattern: "(" })).toThrow(/regular expression/u);
    expect(() => configuration({ tags: [] })).toThrow(/tags/u);
    expect(() => configuration({ tagTones: { TODO: "loud" } })).toThrow(/tagTones/u);
  });
});
