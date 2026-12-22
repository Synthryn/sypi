import { describe, expect, it } from "vitest";
import { unifiedDiff } from "../src/diff.ts";

/** Applies a one-file unified diff to `before`, the way patch(1) would. */
function apply(before: string, diff: string): string {
  const lines = before.split("\n");
  const out: string[] = [];
  let at = 0;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+),(\d+) \+\d+,\d+ @@/u.exec(line);
    if (hunk) {
      const start = Number(hunk[1]) - (Number(hunk[2]) === 0 ? 0 : 1);
      out.push(...lines.slice(at, start));
      at = start;
    } else if (line.startsWith("+") && !line.startsWith("+++")) out.push(line.slice(1));
    else if (line.startsWith("-") && !line.startsWith("---")) at++;
    else if (line.startsWith(" ")) {
      out.push(lines[at] ?? "");
      at++;
    }
  }
  return [...out, ...lines.slice(at)].join("\n");
}

/** 3000 lines that differ from another prefix's in all but the middle one. */
const rewrite = (prefix: string) =>
  `${Array.from({ length: 3000 }, (_, n) => (n === 1500 ? "same" : `${prefix}${n}`)).join("\n")}\n`;

describe("unifiedDiff", () => {
  it("shows only the changed lines with context, as a git-style patch", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", ""].join("\n");
    const after = before.replace("f\n", "F\n");
    const change = unifiedDiff("src/x.ts", before, after);
    expect(change).toMatchObject({ added: 1, removed: 1 });
    expect(change.diff).toBe(
      [
        "diff --git a/src/x.ts b/src/x.ts",
        "--- a/src/x.ts",
        "+++ b/src/x.ts",
        "@@ -3,7 +3,7 @@",
        " c",
        " d",
        " e",
        "-f",
        "+F",
        " g",
        " h",
        " i",
        "",
      ].join("\n"),
    );
  });

  it("is empty when nothing changed", () => {
    expect(unifiedDiff("a.ts", "x\ny\n", "x\ny\n")).toEqual({ diff: "", added: 0, removed: 0 });
  });

  it("reproduces the new text when applied to the old one, across several hunks", () => {
    const before = Array.from({ length: 40 }, (_, n) => `line ${n}`).join("\n") + "\n";
    const after = before
      .replace("line 2\n", "line two\n")
      .replace("line 20\nline 21\n", "")
      .replace("line 35\n", "line 35\nextra\nmore\n");
    const { diff } = unifiedDiff("f.txt", before, after, 2);
    expect(diff.match(/^@@/gmu)).toHaveLength(3);
    expect(apply(before, diff)).toBe(after);
  });

  it("marks a file whose final newline was added", () => {
    const { diff } = unifiedDiff("a.ts", "x", "x\n");
    expect(diff).toContain("-x\n\\ No newline at end of file\n+x\n");
  });

  it("falls back to one replaced block for a huge rewrite instead of building a giant table", () => {
    const change = unifiedDiff("big.txt", rewrite("a"), rewrite("b"));
    // Line matching would keep the shared line and count 2999.
    expect(change).toMatchObject({ added: 3000, removed: 3000 });
  });
});
