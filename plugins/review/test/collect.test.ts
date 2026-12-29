import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { batches, collect, splitDiff, type ChangedFile } from "../src/collect.ts";
import { DEFAULTS } from "../src/config.ts";
import { BASE, makeRepo } from "./repo.ts";

let repo: ReturnType<typeof makeRepo>;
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

  it("text that is not a ref or path is the request, and option-looking text never reaches git", async () => {
    repo.put("src/b.ts", "export const b = 3;\n");
    const prompt = await collect(repo.root, "look for races", DEFAULTS);
    expect(prompt.request).toBe("look for races");
    expect(prompt.source).toBe("uncommitted changes");
    expect(prompt.files.map((file) => file.path)).toEqual(["src/b.ts"]);
    const option = await collect(repo.root, "-x", DEFAULTS);
    expect(option.request).toBe("-x");
    expect(option.source).toBe("uncommitted changes");
  });

  it("a ref named like an option is never read as one", async () => {
    const out = join(repo.root, "pwned");
    // Relative to the repository git runs in: a ref name cannot hold a Windows path.
    const name = "--output=pwned";
    repo.git("update-ref", `refs/heads/${name}`, "HEAD");
    for (const arg of [name, `main ${name}`, `${name} main`]) {
      const got = await collect(repo.root, arg, DEFAULTS);
      expect(got.files).toEqual([]);
    }
    expect(existsSync(out)).toBe(false);
  });

  describe("two refs", () => {
    beforeEach(() => {
      repo.git("branch", "a");
      repo.git("checkout", "-q", "-b", "b");
      repo.put("src/new.ts", "export const n = 1;\n");
      repo.git("add", "-A");
      repo.git("commit", "-qm", "b work");
      repo.git("checkout", "-q", "a");
      repo.put("src/b.ts", "export const b = 9;\n");
      repo.put("untracked.ts", "export const u = 1;\n");
    });

    it("reviews what the second ref changed since the common ancestor, not the working tree", async () => {
      const got = await collect(repo.root, "a b", DEFAULTS);
      expect(got.files.map((file) => file.path)).toEqual(["src/new.ts"]);
      expect(got.source).toBe("changes on b since a");
      expect(got.request).toBeUndefined();
    });

    it("the words after the two refs are the request", async () => {
      const got = await collect(repo.root, "a b check  error paths", DEFAULTS);
      expect(got.files.map((file) => file.path)).toEqual(["src/new.ts"]);
      expect(got.request).toBe("check  error paths");
    });

    it("a second word that is not a commit makes the whole text a request", async () => {
      const got = await collect(repo.root, "a nosuchref", DEFAULTS);
      expect(got.request).toBe("a nosuchref");
      expect(got.source).toBe("uncommitted changes");
      expect(got.files.map((file) => file.path)).toEqual(["src/b.ts", "untracked.ts"]);
    });

    it("leaves out commits only the first ref has", async () => {
      repo.put("src/a.ts", "export const a = 7;\n");
      repo.git("add", "src/a.ts");
      repo.git("commit", "-qm", "a only");
      expect(await paths("a b")).toEqual(["src/new.ts"]);
    });

    it("a first word that is not a commit makes the whole text a request", async () => {
      const got = await collect(repo.root, "against b", DEFAULTS);
      expect(got.request).toBe("against b");
      expect(got.source).toBe("uncommitted changes");
      expect(got.files.map((file) => file.path)).toEqual(["src/b.ts", "untracked.ts"]);
    });

    it("names both refs when they share no ancestor", async () => {
      repo.git("checkout", "-q", "--orphan", "orphan");
      repo.git("commit", "-qm", "root", "--allow-empty");
      await expect(collect(repo.root, "a orphan", DEFAULTS)).rejects.toThrow(
        /No common ancestor between a and orphan/u,
      );
    });
  });

  it("a branch named main is a base ref, not a request", async () => {
    repo.git("checkout", "-q", "-b", "topic");
    repo.put("src/a.ts", "export const a = 2;\n");
    repo.git("commit", "-qam", "change a");
    const got = await collect(repo.root, "main", DEFAULTS);
    expect(got.source).toBe("changes since main");
    expect(got.request).toBeUndefined();
    expect(got.files.map((file) => file.path)).toEqual(["src/a.ts"]);
  });

  it("a branch and a file with one name: the path wins, and each can be forced", async () => {
    repo.git("checkout", "-q", "-b", "topic");
    repo.put("src/b.ts", "export const b = 3;\n");
    repo.git("commit", "-qam", "topic work");
    repo.put("topic", "plain file\n");
    repo.git("add", "topic");
    repo.git("commit", "-qm", "add file topic");
    repo.git("checkout", "-q", "main");
    repo.put("topic", "edited file\n");
    expect((await collect(repo.root, "topic", DEFAULTS)).source).toBe("topic");
    expect((await collect(repo.root, "./topic", DEFAULTS)).source).toBe("topic");
    const branch = await collect(repo.root, "refs/heads/topic", DEFAULTS);
    expect(branch.source).toBe("changes since refs/heads/topic");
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
