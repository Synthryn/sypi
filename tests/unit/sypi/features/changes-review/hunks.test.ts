import { describe, expect, it } from "vitest";
import { hunksOf } from "../../../../../apps/sypi/src/features/changes-review/hunks.ts";

describe("hunksOf", () => {
  it("splits a unified diff by file and hunk, with each side's text and the first line after the edit", () => {
    const files = hunksOf(
      [
        "diff --git a/a.ts b/a.ts",
        "index 1..2 100644",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -3,3 +3,3 @@",
        " one",
        "-two",
        "+TWO",
        " three",
        "@@ -20,2 +21,3 @@",
        " x",
        "+y",
        " z",
        "--- a/b.ts",
        "+++ b/b.ts",
        "@@ -1 +1 @@",
        "-p",
        "+q",
      ].join("\n"),
      "",
    );
    expect(files.map((file) => [file.path, file.hunks.length])).toEqual([
      ["a.ts", 2],
      ["b.ts", 1],
    ]);
    const first = files[0]?.hunks[0];
    expect(first).toMatchObject({
      before: "one\ntwo\nthree",
      after: "one\nTWO\nthree",
      line: 3,
      added: 1,
      removed: 1,
    });
    expect(files[0]?.hunks[1]).toMatchObject({ line: 21, before: "x\nz", after: "x\ny\nz" });
    expect(files[1]?.hunks[0]).toMatchObject({ before: "p", after: "q" });
  });

  it("takes bare removed and added lines as one hunk of the named file, with a header built from the counts and no line", () => {
    const [file] = hunksOf("-a\n-b\n+c", "src/x.ts");
    expect(file?.path).toBe("src/x.ts");
    expect(file?.hunks[0]).toMatchObject({
      header: "@@ -1,2 +1,1 @@",
      line: undefined,
      before: "a\nb",
      after: "c",
    });
  });

  it("finds no file in an edit that changed nothing", () => {
    expect(hunksOf("", "a.ts")).toEqual([]);
  });
});
