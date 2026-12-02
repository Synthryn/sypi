import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { explorerConfig } from "../../../../../apps/sypi/src/config/domains/explorer.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { ignored } from "../../../../../apps/sypi/src/features/explorer/glob.ts";
import { cleanup, project } from "./fixture.ts";
import { resolveInside } from "../../../../../apps/sypi/src/features/explorer/model.ts";
import {
  listDirectory,
  searchRows,
  treeRows,
  type TreeOptions,
} from "../../../../../apps/sypi/src/features/explorer/tree.ts";

afterEach(cleanup);

const DEFAULTS: TreeOptions = explorerConfig((definition) => definition.default);
const names = async (root: string, folder = "", options = DEFAULTS, repo = false) =>
  (await listDirectory(root, folder, options, repo)).entries.map((entry) => entry.name);

describe("settings", () => {
  it("are registered under explorer.* with the plugin's defaults", () => {
    expect(SETTINGS.get("explorer.maxEntries")?.default).toBe(500);
    expect(DEFAULTS.ignore).toEqual(["node_modules", ".DS_Store"]);
    expect(SETTINGS.get("explorer.sort")?.parse("colour")).toMatchObject({
      error: expect.any(String),
    });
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

  it("puts folders first, hides dot names and the ignore list, and follows the settings", async () => {
    const root = project(FILES);
    expect(await names(root)).toEqual(["src", "a.txt", "b.txt"]);
    expect(await names(root, "", { ...DEFAULTS, showHidden: true })).toEqual([
      "src",
      ".env",
      "a.txt",
      "b.txt",
    ]);
    expect(await names(root, "", { ...DEFAULTS, ignore: ["*.txt"] })).toEqual([
      "node_modules",
      "src",
    ]);
    expect(await names(root, "", { ...DEFAULTS, foldersFirst: false })).toEqual([
      "a.txt",
      "b.txt",
      "src",
    ]);
    expect(await names(root, "", { ...DEFAULTS, sort: "size" })).toEqual(["src", "b.txt", "a.txt"]);
  });

  it("never lists git's own folder, even with hidden files on", async () => {
    const root = project({ "a.txt": "a" }, true);
    expect(await names(root, "", { ...DEFAULTS, showHidden: true })).toEqual(["a.txt"]);
  });

  it("leaves out what git ignores, unless told not to", async () => {
    const root = project(
      { ".gitignore": "build/\n*.log\n", "a.txt": "", "x.log": "", "build/o.js": "" },
      true,
    );
    expect(await names(root, "", { ...DEFAULTS, ignore: [] }, true)).toEqual(["a.txt"]);
    expect(
      await names(root, "", { ...DEFAULTS, ignore: [], respectGitignore: false }, true),
    ).toEqual(["build", "a.txt", "x.log"]);
  });

  it("cuts a huge folder to maxEntries and counts what is left", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 120 }, (_, at) => [`f${String(at).padStart(3, "0")}.txt`, ""]),
    );
    const root = project(files);
    const { entries, left } = await listDirectory(root, "", { ...DEFAULTS, maxEntries: 50 }, false);
    expect(entries).toHaveLength(50);
    expect(left).toBe(70);
    expect(entries[0]?.name).toBe("f000.txt");
  });
});

describe("the tree", () => {
  it("reads only the folders that are open, down to maxDepth", async () => {
    const root = project({ "a/b/c/d.txt": "", "a/x.txt": "", "z.txt": "" });
    const ids = async (open: string[], depth = 8) =>
      (await treeRows(root, new Set(open), { ...DEFAULTS, maxDepth: depth }, false)).rows.map(
        (row) => row.id,
      );
    expect(await ids([])).toEqual(["a", "z.txt"]);
    expect(await ids(["a"])).toEqual(["a", "a/b", "a/x.txt", "z.txt"]);
    expect(await ids(["a", "a/b", "a/b/c"])).toEqual([
      "a",
      "a/b",
      "a/b/c",
      "a/b/c/d.txt",
      "a/x.txt",
      "z.txt",
    ]);
    // A folder deeper than maxDepth does not open.
    expect(await ids(["a", "a/b"], 1)).toEqual(["a", "a/b", "a/x.txt", "z.txt"]);
  });

  it("filters across every folder by path words, name matches first", async () => {
    const root = project({
      "src/api/user.ts": "",
      "src/user/index.ts": "",
      "docs/user.md": "",
      "src/other.ts": "",
    });
    const found = (await searchRows(root, "user ts", DEFAULTS, false)).rows.map((row) => row.id);
    expect(found).toEqual(["src/api/user.ts", "src/user/index.ts"]);
    expect((await searchRows(root, "USER", DEFAULTS, false)).rows[0]?.id).toBe("docs/user.md");
    expect((await searchRows(root, "nothing", DEFAULTS, false)).rows).toEqual([]);
  });

  it("uses git's own list in a repository, so ignored files never match", async () => {
    const root = project({ ".gitignore": "out/\n", "src/a.ts": "", "out/a.ts": "" }, true);
    expect(
      (await searchRows(root, "a.ts", { ...DEFAULTS, ignore: [] }, true)).rows.map((row) => row.id),
    ).toEqual(["src/a.ts"]);
  });
});

describe("paths from the tree", () => {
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
