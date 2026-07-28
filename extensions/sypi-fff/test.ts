import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { type DirEntry, fuzzyScore, rankPaths, walk } from "./index.ts";

/** Files laid out under a temp fixture tree; ignored dirs interleaved. */
const FIXTURE_FILES = [
  "src/user/controller.ts",
  "src/utils/other.ts",
  "README.md",
  "package.json",
  "node_modules/left-pad/index.js",
  "dist/app.js",
  "build/out.js",
  ".git/HEAD",
  ".cache/tmp.txt",
  "ios/Pods/ReactNativeDependencies/dep.h",
  "vendor/bundle/gem.rb",
];

function makeTree(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "jardopi-fff-"));
  for (const rel of files) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, "x");
  }
  return root;
}

describe("jardopi-fff", () => {
  let h: Harness;
  let root: string;

  beforeEach(async () => {
    root = makeTree(FIXTURE_FILES);
    h = createHarness({ cwd: root });
    await h.load(extension);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("loads as an extension without throwing and registers exactly one tool", () => {
    expect([...h.tools.keys()]).toEqual(["fff"]);
  });

  it("walks the tree and excludes ignored dirs", () => {
    const paths = walk(root);
    expect(paths).toContain("src/user/controller.ts");
    expect(paths).toContain("README.md");
    for (const p of paths) {
      expect(p).not.toMatch(/(^|\/)(node_modules|dist|build|\.git|\.cache)\//);
    }
  });

  it("prunes vendored/build noise dirs like Pods and vendor", () => {
    const paths = walk(root);
    expect(paths.some((p) => p.includes("Pods/"))).toBe(false);
    expect(paths.some((p) => p.includes("vendor/"))).toBe(false);
  });

  it("ranks the best fuzzy match first (usrctl → controller, not utils/other)", () => {
    const ranked = rankPaths("usrctl", walk(root), 20);
    expect(ranked[0]?.path).toBe("src/user/controller.ts");
    expect(ranked.some((r) => r.path === "src/utils/other.ts")).toBe(false);
  });

  it("prefers a basename match over the same letters buried in the path", () => {
    const inBasename = fuzzyScore("controller", "src/user/controller.ts");
    const inDirs = fuzzyScore("controller", "controller/user/src.ts");
    expect(inBasename).toBeDefined();
    expect(inDirs).toBeDefined();
    if (inBasename !== undefined && inDirs !== undefined) {
      expect(inBasename).toBeGreaterThan(inDirs);
    }
  });

  it("returns undefined when the query is not a subsequence", () => {
    expect(fuzzyScore("zzq", "src/user/controller.ts")).toBeUndefined();
  });

  it("respects the limit", () => {
    expect(rankPaths("t", walk(root), 2).length).toBeLessThanOrEqual(2);
    expect(rankPaths("t", walk(root), 1).length).toBe(1);
  });

  it("finds files via the tool and ranks the target first", async () => {
    const result = await h.callTool("fff", { query: "usrctl" });
    expect(result.isError).not.toBe(true);
    const lines = (result.content[0]?.text ?? "").split("\n");
    expect(lines[0]).toBe("src/user/controller.ts");
    const details = result.details as { matched: number; scanned: number };
    expect(details.matched).toBeGreaterThanOrEqual(1);
    expect(details.scanned).toBeGreaterThan(0);
  });

  it("honours the tool limit", async () => {
    const result = await h.callTool("fff", { query: "t", limit: 2 });
    const lines = (result.content[0]?.text ?? "").split("\n");
    expect(lines.length).toBeLessThanOrEqual(2);
  });

  it("reports a clean miss with no match", async () => {
    const result = await h.callTool("fff", { query: "zzqxnomatch" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("no files matching");
    expect((result.details as { matched: number }).matched).toBe(0);
  });

  it("errors on a non-existent root", async () => {
    const result = await h.callTool("fff", { query: "x", root: "does/not/exist" });
    expect(result.isError).toBe(true);
  });

  it("does not follow symlinks (loop guard)", () => {
    const linked = makeTree(["real/file.ts"]);
    try {
      symlinkSync(linked, join(linked, "loop")); // symlink pointing back into the tree
      const paths = walk(linked);
      expect(paths).toContain("real/file.ts");
      expect(paths.some((p) => p.startsWith("loop/"))).toBe(false);
    } finally {
      rmSync(linked, { recursive: true, force: true });
    }
  });

  it("walks a pure injected tree without touching disk", () => {
    const tree: Record<string, DirEntry[]> = {
      "/x": [
        { name: "a.ts", isDirectory: false, isSymbolicLink: false },
        { name: "sub", isDirectory: true, isSymbolicLink: false },
        { name: "node_modules", isDirectory: true, isSymbolicLink: false },
      ],
      "/x/sub": [{ name: "b.ts", isDirectory: false, isSymbolicLink: false }],
    };
    const paths = walk("/x", { readDir: (dir) => tree[dir] ?? [] });
    expect(paths).toEqual(["a.ts", "sub/b.ts"]);
  });
});
