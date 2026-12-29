import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Conflicts, type Write } from "../src/service.ts";
import { conflicted, sh, type TestRepo } from "./repo.ts";

interface Effect {
  path: string;
  expectedDigest: string;
  oldText: string;
  newText: string;
}
let repo: TestRepo | undefined;
afterEach(() => repo?.remove());

/** Does what the host does with an approved write: the digest must match and the text occur once. */
function host(root: string, approve = true) {
  const writes: Effect[] = [];
  const write: Write = async (_occurrence, effect) => {
    writes.push(effect);
    if (!approve) throw new Error("Not written (denied).");
    const file = join(root, effect.path);
    const text = readFileSync(file, "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(effect.expectedDigest);
    expect(text.split(effect.oldText)).toHaveLength(2);
    writeFileSync(
      file,
      text.replace(effect.oldText, () => effect.newText),
    );
  };
  return { writes, write };
}
const crlf = (text: string) => text.replaceAll("\n", "\r\n");
const read = (name: string) => readFileSync(join(repo?.root ?? "", name), "utf8");
// Git merges conflicts that are less than two lines apart into one block, so keep them apart.
const FIVE = {
  base: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n",
  main: "one\nmain2\nthree\nfour\nfive\nsix\nseven\nmain8\nnine\n",
  side: "one\nside2\nthree\nfour\nfive\nsix\nseven\nside8\nnine\n",
};
const make = (...args: Parameters<typeof conflicted>) => (repo = conflicted(...args));
const service = (approve = true, cwd?: string) => {
  const fake = host(repo?.root ?? "", approve);
  return { ...fake, conflicts: new Conflicts(cwd ?? repo?.root ?? "", fake.write) };
};

describe("list and show", () => {
  it("lists the conflicted file from git status with its conflict count and the operation", async () => {
    make({ "app.ts": FIVE, "clean.ts": { base: "x\n", main: "x\n", side: "x\n" } });
    const { conflicts } = service();
    expect(await conflicts.list()).toEqual({
      operation: "merge",
      files: [{ path: "app.ts", state: "both modified", hunks: 2, note: "", text: true }],
    });
  });

  it("shows each conflict with its labels, line numbers and context", async () => {
    make({ "app.ts": FIVE });
    const shown = await service().conflicts.show("app.ts", 1);
    expect(shown).toMatchObject({ path: "app.ts", crlf: false, total: 2, truncated: false });
    expect(shown.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(shown.hunks[0]).toMatchObject({
      hunk: 1,
      startLine: 2,
      oursLabel: "HEAD",
      theirsLabel: "side",
      ours: "main2",
      theirs: "side2",
      before: "one",
      after: "three",
    });
    expect((await service().conflicts.show("app.ts", 0, 2)).hunks.map((h) => h.hunk)).toEqual([2]);
  });

  it("shows the base of a diff3 conflict", async () => {
    make({ "app.ts": FIVE }, [["merge.conflictStyle", "diff3"]]);
    const [first] = (await service().conflicts.show("app.ts", 0)).hunks;
    expect(first).toMatchObject({ ours: "main2", base: "two", theirs: "side2" });
    expect(first?.baseLabel).not.toBe("");
  });

  it("reports a delete/modify conflict as not resolvable here and refuses to open it", async () => {
    make({ "gone.ts": { base: "a\nb\n", main: "a\nb\n", side: "a\nB\n" }, "app.ts": FIVE });
    sh(repo?.root ?? "", "merge", "--abort");
    sh(repo?.root ?? "", "rm", "-q", "gone.ts");
    sh(repo?.root ?? "", "commit", "-q", "-m", "delete");
    try {
      sh(repo?.root ?? "", "merge", "side");
    } catch {
      // The conflict is the fixture.
    }
    const { conflicts } = service();
    const gone = (await conflicts.list()).files.find((file) => file.path === "gone.ts");
    expect(gone).toMatchObject({ state: "deleted by us", hunks: 0, text: false });
    expect(gone?.note).toMatch(/git rm/u);
    await expect(conflicts.show("gone.ts", 3)).rejects.toThrow(/deleted by us/u);
  });

  it("refuses a binary conflict everywhere, naming the git way out", async () => {
    make({
      "app.ts": FIVE,
      "pic.bin": {
        base: Buffer.from([0, 1, 2]),
        main: Buffer.from([0, 3, 4]),
        side: Buffer.from([0, 5, 6]),
      },
    });
    const { conflicts, writes } = service();
    const pic = (await conflicts.list()).files.find((file) => file.path === "pic.bin");
    expect(pic).toMatchObject({ hunks: 0, text: false });
    expect(pic?.note).toMatch(/binary/u);
    await expect(conflicts.show("pic.bin", 3)).rejects.toThrow(/binary/u);
    await expect(
      conflicts.resolve("o", "pic.bin", [{ hunk: 1, choice: "ours" }], {
        allowMarkers: true,
        remainingMs: 1000,
      }),
    ).rejects.toThrow(/checkout --ours/u);
    await expect(conflicts.stage("pic.bin")).rejects.toThrow(/binary/u);
    expect(writes).toHaveLength(0);
  });

  it("works from a folder inside the repository, with paths relative to it", async () => {
    make({ "src/app.ts": FIVE, "top.ts": { base: "a\n", main: "b\n", side: "c\n" } });
    const { conflicts } = service(true, join(repo?.root ?? "", "src"));
    expect((await conflicts.list()).files.map((file) => file.path)).toEqual(["app.ts"]);
  });

  it("names a rebase, where ours and theirs swap roles", async () => {
    make({ "app.ts": FIVE });
    sh(repo?.root ?? "", "merge", "--abort");
    try {
      sh(repo?.root ?? "", "rebase", "side");
    } catch {
      // The conflict is the fixture.
    }
    expect((await service().conflicts.list()).operation).toBe("rebase");
  });

  it("lists nothing when there is nothing in conflict", async () => {
    make({ "app.ts": FIVE });
    sh(repo?.root ?? "", "merge", "--abort");
    expect(await service().conflicts.list()).toEqual({ operation: "none", files: [] });
  });
});

describe("resolve", () => {
  it("applies one decision per conflict as one approved write and keeps every other line", async () => {
    make({ "app.ts": FIVE });
    const { conflicts, writes } = service();
    const done = await conflicts.resolve(
      "o",
      "app.ts",
      [
        { hunk: 1, choice: "ours" },
        { hunk: 2, choice: "theirs" },
      ],
      { allowMarkers: false, remainingMs: 1000 },
    );
    expect(done).toEqual({ applied: 2, remaining: 0 });
    expect(writes).toHaveLength(1);
    expect(read("app.ts")).toBe("one\nmain2\nthree\nfour\nfive\nsix\nseven\nside8\nnine\n");
  });

  it("takes both in either order, or the typed text, and removing a block leaves no blank line", async () => {
    make({ "app.ts": FIVE });
    const { conflicts } = service();
    await conflicts.resolve("o", "app.ts", [{ hunk: 2, choice: "both-theirs-first" }], {
      allowMarkers: true,
      remainingMs: 1,
    });
    expect(read("app.ts")).toContain("seven\nside8\nmain8\nnine\n");
    await conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "text", text: "" }], {
      allowMarkers: false,
      remainingMs: 1,
    });
    expect(read("app.ts")).toBe("one\nthree\nfour\nfive\nsix\nseven\nside8\nmain8\nnine\n");
  });

  it("keeps a CRLF file's line ends, in the sides and in typed text", async () => {
    make({
      "win.txt": { base: crlf("a\nb\nc\n"), main: crlf("a\nM\nc\n"), side: crlf("a\nS\nc\n") },
    });
    const { conflicts } = service();
    expect((await conflicts.show("win.txt", 1)).crlf).toBe(true);
    await conflicts.resolve("o", "win.txt", [{ hunk: 1, choice: "text", text: "x\ny" }], {
      allowMarkers: false,
      remainingMs: 1,
    });
    expect(read("win.txt")).toBe("a\r\nx\r\ny\r\nc\r\n");
  });

  it("refuses a result that still has markers unless asked, and never writes then", async () => {
    make({ "app.ts": FIVE });
    const { conflicts, writes } = service();
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "ours" }], {
        allowMarkers: false,
        remainingMs: 1,
      }),
    ).rejects.toThrow(/still have conflict markers/u);
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "text", text: "<<<<<<< x" }], {
        allowMarkers: false,
        remainingMs: 1,
      }),
    ).rejects.toThrow(/still have conflict markers/u);
    expect(writes).toHaveLength(0);
    const done = await conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "ours" }], {
      allowMarkers: true,
      remainingMs: 1,
    });
    expect(done.remaining).toBe(1);
    expect(read("app.ts")).toContain(
      "one\nmain2\nthree\nfour\nfive\nsix\nseven\n<<<<<<< HEAD\nmain8",
    );
  });

  it("picks the right one of two identical conflict blocks", async () => {
    make({
      "dup.ts": {
        base: "head\nSAME\nm1\nm2\nm3\nm4\nm5\nSAME\ntail\n",
        main: "head\nM\nm1\nm2\nm3\nm4\nm5\nM\ntail\n",
        side: "head\nS\nm1\nm2\nm3\nm4\nm5\nS\ntail\n",
      },
    });
    const { conflicts, writes } = service();
    await conflicts.resolve("o", "dup.ts", [{ hunk: 2, choice: "theirs" }], {
      allowMarkers: true,
      remainingMs: 1,
    });
    expect(read("dup.ts")).toBe(
      "head\n<<<<<<< HEAD\nM\n=======\nS\n>>>>>>> side\nm1\nm2\nm3\nm4\nm5\nS\ntail\n",
    );
    expect(writes[0]?.oldText.startsWith("m5\n<<<<<<<")).toBe(true);
  });

  it("refuses unknown, repeated or mismatched decisions, a moved file and a file that is not in conflict", async () => {
    make({ "app.ts": FIVE, "clean.ts": { base: "x\n", main: "x\n", side: "x\n" } });
    const { conflicts, writes } = service();
    const options = { allowMarkers: true, remainingMs: 1 };
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 3, choice: "ours" }], options),
    ).rejects.toThrow(/no 3/u);
    await expect(
      conflicts.resolve(
        "o",
        "app.ts",
        [
          { hunk: 1, choice: "ours" },
          { hunk: 1, choice: "theirs" },
        ],
        options,
      ),
    ).rejects.toThrow(/twice/u);
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "text" }], options),
    ).rejects.toThrow(/text/u);
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "ours", text: "x" }], options),
    ).rejects.toThrow(/text/u);
    await expect(
      conflicts.resolve("o", "app.ts", [{ hunk: 1, choice: "ours" }], {
        ...options,
        digest: "0".repeat(64),
      }),
    ).rejects.toThrow(/changed since/u);
    await expect(
      conflicts.resolve("o", "clean.ts", [{ hunk: 1, choice: "ours" }], options),
    ).rejects.toThrow(/not a conflicted file/u);
    await expect(
      conflicts.resolve("o", "../outside", [{ hunk: 1, choice: "ours" }], options),
    ).rejects.toThrow(/not a conflicted file/u);
    expect(writes).toHaveLength(0);
  });

  it("writes nothing and says so when the user does not approve", async () => {
    make({ "app.ts": FIVE });
    const { conflicts } = service(false);
    await expect(
      conflicts.resolve(
        "o",
        "app.ts",
        [
          { hunk: 1, choice: "ours" },
          { hunk: 2, choice: "ours" },
        ],
        { allowMarkers: false, remainingMs: 1 },
      ),
    ).rejects.toThrow(/Not written/u);
    expect(read("app.ts")).toContain("<<<<<<<");
  });

  it("refuses a file whose markers are broken", async () => {
    make({ "app.ts": FIVE });
    writeFileSync(join(repo?.root ?? "", "app.ts"), "<<<<<<< HEAD\na\n");
    await expect(service().conflicts.show("app.ts", 1)).rejects.toThrow(/no closing marker/u);
  });
});

describe("stage", () => {
  it("runs git add once no markers are left, and refuses before", async () => {
    make({ "app.ts": FIVE });
    const { conflicts } = service();
    await expect(conflicts.stage("app.ts")).rejects.toThrow(/still has conflict markers/u);
    await conflicts.resolve(
      "o",
      "app.ts",
      [
        { hunk: 1, choice: "ours" },
        { hunk: 2, choice: "both" },
      ],
      { allowMarkers: false, remainingMs: 1 },
    );
    await conflicts.stage("app.ts");
    expect(sh(repo?.root ?? "", "status", "--porcelain")).toBe("M  app.ts\n");
    expect((await conflicts.list()).files).toEqual([]);
  });

  it("stages only the named file when its name is a pathspec pattern", async () => {
    // As a pattern this also matches `app.ts` and `spp.ts`; Windows file names cannot hold `*`.
    make({ "[as]pp.ts": FIVE, "app.ts": FIVE });
    const root = repo?.root ?? "";
    writeFileSync(join(root, "[as]pp.ts"), "fixed\n");
    writeFileSync(join(root, "spp.ts"), "TOKEN=1\n");
    await service().conflicts.stage("[as]pp.ts");
    const status = sh(root, "status", "--porcelain");
    expect(status).toContain("M  [as]pp.ts\n");
    expect(status).toContain("UU app.ts\n");
    expect(status).toContain("?? spp.ts\n");
  });

  it("stages a file the person fixed by hand, which has no hunks left", async () => {
    make({ "app.ts": FIVE });
    writeFileSync(join(repo?.root ?? "", "app.ts"), "fixed\n");
    const { conflicts } = service();
    expect((await conflicts.list()).files[0]).toMatchObject({
      hunks: 0,
      text: true,
      note: "No markers left: mark it resolved.",
    });
    await conflicts.stage("app.ts");
    expect(sh(repo?.root ?? "", "status", "--porcelain")).toBe("M  app.ts\n");
  });
});
