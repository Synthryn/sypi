import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";
import { resolveInside } from "../src/files.ts";
import { ignored } from "../src/glob.ts";
import { listDirectory, searchRows, treeRows } from "../src/tree.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);
const names = (root: string, folder = "", config = DEFAULTS, repo = false) =>
  listDirectory(root, folder, config, repo).entries.map((entry) => entry.name);

describe("settings", () => {
  it("use the defaults and say which setting is wrong", () => {
    expect(configuration(undefined)).toBe(DEFAULTS);
    expect(configuration({ sort: "size", rowsShown: 5 })).toMatchObject({
      sort: "size",
      rowsShown: 5,
    });
    expect(() => configuration({ rowsShown: 99 })).toThrow(
      "rowsShown must be a whole number from 3 to 30",
    );
    expect(() => configuration({ sort: "colour" })).toThrow("sort must be one of");
    expect(() => configuration({ actions: ["delete"] })).toThrow("actions has unknown delete");
    expect(() => configuration({ nope: 1 })).toThrow("unknown nope");
  });
});

describe("ignore globs", () => {
  it("match names at any depth, paths from the root and ** across folders", () => {
    expect(ignored("a/b/node_modules", ["node_modules"])).toBe(true);
    expect(ignored("src/x.log", ["*.log"])).toBe(true);
    expect(ignored("src/x.logs", ["*.log"])).toBe(false);
    expect(ignored("dist/a/b.js", ["dist/**"])).toBe(true);
    expect(ignored("dist", ["dist/**"])).toBe(true);
    expect(ignored("src/dist/a.js", ["dist/**"])).toBe(false);
    expect(ignored("a.c", ["?.c"])).toBe(true);
  });
});

describe("listing a folder", () => {
  const FILES = {
    "b.txt": "bb",
    "a.txt": "a",
    ".env": "x",
    "src/z.ts": "z",
    "node_modules/m/i.js": "",
  };

  it("puts folders first, hides dot names and the ignore list, and follows the settings", () => {
    const root = project(FILES);
    expect(names(root)).toEqual(["src", "a.txt", "b.txt"]);
    expect(names(root, "", { ...DEFAULTS, showHidden: true })).toEqual([
      "src",
      ".env",
      "a.txt",
      "b.txt",
    ]);
    expect(names(root, "", { ...DEFAULTS, ignore: ["*.txt"] })).toEqual(["node_modules", "src"]);
    expect(names(root, "", { ...DEFAULTS, foldersFirst: false })).toEqual([
      "a.txt",
      "b.txt",
      "src",
    ]);
    expect(names(root, "", { ...DEFAULTS, sort: "size" })).toEqual(["src", "b.txt", "a.txt"]);
  });

  it("never lists git's own folder, even with hidden files on", () => {
    const root = project({ "a.txt": "a" }, true);
    expect(names(root, "", { ...DEFAULTS, showHidden: true })).toEqual(["a.txt"]);
  });

  it("leaves out what git ignores, unless told not to", () => {
    const root = project(
      { ".gitignore": "build/\n*.log\n", "a.txt": "", "x.log": "", "build/o.js": "" },
      true,
    );
    expect(names(root, "", { ...DEFAULTS, ignore: [] }, true)).toEqual(["a.txt"]);
    expect(names(root, "", { ...DEFAULTS, ignore: [], respectGitignore: false }, true)).toEqual([
      "build",
      "a.txt",
      "x.log",
    ]);
  });

  it("cuts a huge folder to maxEntries and counts what is left", () => {
    const files = Object.fromEntries(
      Array.from({ length: 120 }, (_, at) => [`f${String(at).padStart(3, "0")}.txt`, ""]),
    );
    const root = project(files);
    const { entries, left } = listDirectory(root, "", { ...DEFAULTS, maxEntries: 50 }, false);
    expect(entries).toHaveLength(50);
    expect(left).toBe(70);
    expect(entries[0]?.name).toBe("f000.txt");
  });
});

describe("the tree", () => {
  it("reads only the folders that are open, down to maxDepth", () => {
    const root = project({ "a/b/c/d.txt": "", "a/x.txt": "", "z.txt": "" });
    const ids = (open: string[], depth = 8) =>
      treeRows(root, new Set(open), { ...DEFAULTS, maxDepth: depth }, false).rows.map(
        (row) => row.id,
      );
    expect(ids([])).toEqual(["a", "z.txt"]);
    expect(ids(["a"])).toEqual(["a", "a/b", "a/x.txt", "z.txt"]);
    expect(ids(["a", "a/b", "a/b/c"])).toEqual([
      "a",
      "a/b",
      "a/b/c",
      "a/b/c/d.txt",
      "a/x.txt",
      "z.txt",
    ]);
    // A folder deeper than maxDepth does not open.
    expect(ids(["a", "a/b"], 1)).toEqual(["a", "a/b", "a/x.txt", "z.txt"]);
  });

  it("filters across every folder by path words, name matches first", () => {
    const root = project({
      "src/api/user.ts": "",
      "src/user/index.ts": "",
      "docs/user.md": "",
      "src/other.ts": "",
    });
    const found = searchRows(root, "user ts", DEFAULTS, false).rows.map((row) => row.id);
    expect(found).toEqual(["src/api/user.ts", "src/user/index.ts"]);
    expect(searchRows(root, "USER", DEFAULTS, false).rows[0]?.id).toBe("docs/user.md");
    expect(searchRows(root, "nothing", DEFAULTS, false).rows).toEqual([]);
  });

  it("uses git's own list in a repository, so ignored files never match", () => {
    const root = project({ ".gitignore": "out/\n", "src/a.ts": "", "out/a.ts": "" }, true);
    expect(
      searchRows(root, "a.ts", { ...DEFAULTS, ignore: [] }, true).rows.map((row) => row.id),
    ).toEqual(["src/a.ts"]);
  });
});

describe("paths from the panel", () => {
  it("stay inside the workspace, even through a link, and never reach git's folder", () => {
    const root = project({ "a.txt": "a", "dir/b.txt": "b" }, true);
    const outside = project({ "secret.txt": "s" });
    symlinkSync(outside, join(root, "link"));
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "f"), "");
    expect(resolveInside(root, "a.txt")).toBe(join(root, "a.txt"));
    expect(resolveInside(root, "../x")).toBeUndefined();
    expect(resolveInside(root, "/etc/passwd")).toBeUndefined();
    expect(resolveInside(root, "link/secret.txt")).toBeUndefined();
    expect(resolveInside(root, ".git/config")).toBeUndefined();
    expect(resolveInside(root, "missing")).toBeUndefined();
  });
});
