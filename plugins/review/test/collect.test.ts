import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { batches, collect, splitDiff, type ChangedFile } from "../src/collect.ts";
import { DEFAULTS } from "../src/config.ts";
import { BASE, makeRepo } from "./repo.ts";

let repo = makeRepo(BASE);
beforeEach(() => {
  repo = makeRepo(BASE);
});
afterEach(() => repo.remove());

const paths = async (arg: string, config = DEFAULTS) =>
  (await collect(repo.root, arg, config)).files.map((file) => file.path).toSorted();

describe("collect", () => {
  it("reviews staged and unstaged changes together, and new files", async () => {
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.git("add", "src/a.ts");
    repo.put("src/b.ts", "export const b = 3;\n");
    repo.put("src/new.ts", "export const n = 1;\n");
    expect(await paths("")).toEqual(["src/a.ts", "src/b.ts", "src/new.ts"]);
  });

  it("commit reviews only that commit; custom reviews the working tree with the request", async () => {
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.git("commit", "-qam", "second");
    repo.put("src/b.ts", "export const b = 3;\n");
    expect(await paths("commit HEAD")).toEqual(["src/a.ts"]);
    const custom = await collect(repo.root, "custom  check the locking", DEFAULTS);
    expect(custom.request).toBe("check the locking");
    expect(custom.files.map((file) => file.path)).toEqual(["src/b.ts"]);
    await expect(collect(repo.root, "commit nope", DEFAULTS)).rejects.toThrow(/not a commit/u);
  });

  it("staged looks only at the index", async () => {
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.git("add", "src/a.ts");
    repo.put("src/b.ts", "export const b = 3;\n");
    expect(await paths("staged")).toEqual(["src/a.ts"]);
  });

  it("the untracked setting decides whether new files are reviewed", async () => {
    repo.put("src/new.ts", "export const n = 1;\n");
    expect(await paths("")).toEqual(["src/new.ts"]);
    expect(await paths("", { ...DEFAULTS, includeUntracked: false })).toEqual([]);
  });

  it("a base ref covers commits since the common ancestor plus the working tree", async () => {
    repo.git("checkout", "-q", "-b", "topic");
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.git("commit", "-qam", "change a");
    repo.put("src/b.ts", "export const b = 3;\n");
    expect(await paths("main")).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("a path limits the diff, and an unchanged file is reviewed whole", async () => {
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.put("src/b.ts", "export const b = 3;\n");
    expect(await paths("src/a.ts")).toEqual(["src/a.ts"]);
    repo.git("commit", "-qam", "all");
    const whole = await collect(repo.root, "src/b.ts", DEFAULTS);
    expect(whole.files[0]?.diff).toContain("+export const b = 3;");
  });

  it("refuses an unknown revision and option-looking text without running git on it", async () => {
    await expect(collect(repo.root, "nope", DEFAULTS)).rejects.toThrow(/neither a path/u);
    await expect(collect(repo.root, "--output=/tmp/x", DEFAULTS)).rejects.toThrow(
      /neither a path/u,
    );
  });

  it("skips binary files and says why", async () => {
    writeFileSync(join(repo.root, "img.bin"), Buffer.from([0, 1, 2, 3]));
    repo.git("add", "img.bin");
    const result = await collect(repo.root, "staged", DEFAULTS);
    expect(result.files).toEqual([]);
    expect(result.skipped).toEqual([{ path: "img.bin", why: "binary" }]);
  });
});

const diff = (name: string, body: string) =>
  `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+${body}\n`;
const changed = (path: string, size: number): ChangedFile => ({
  path,
  diff: "x".repeat(size),
  deleted: false,
});

describe("splitDiff and batches", () => {
  it("cuts one diff per file and flags deletions", () => {
    const gone =
      "diff --git a/x b/x\ndeleted file mode 100644\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
    const { files } = splitDiff(diff("a.ts", "new") + gone, 1000);
    expect(files.map((file) => [file.path, file.deleted])).toEqual([
      ["a.ts", false],
      ["x", true],
    ]);
  });

  it("packs files into batches and leaves the overflow unreviewed", () => {
    const files = [changed("a", 60), changed("b", 60), changed("c", 60), changed("d", 60)];
    const packed = batches(files, 100, 2);
    expect(packed.batches.map((batch) => batch.map((f) => f.path))).toEqual([["a"], ["b"]]);
    expect(packed.left.map((f) => f.path)).toEqual(["c", "d"]);
    expect(batches(files, 130, 4).batches.map((batch) => batch.length)).toEqual([2, 2]);
  });
});
