import { describe, expect, it } from "vitest";
import {
  buildDiffRows,
  createDiffViewer,
  getRenderWindow,
  parseDiff,
  resolveDiffMode,
} from "./web/diff.js";

describe("remote diff viewer model", () => {
  it("parses multi-file git patches and preserves review metadata", () => {
    const document = parseDiff(
      [
        "diff --git a/src/<unsafe>.ts b/src/<unsafe>.ts",
        "index 1111111..2222222 100644",
        "--- a/src/<unsafe>.ts",
        "+++ b/src/<unsafe>.ts",
        "@@ -1,3 +1,4 @@ export function run()",
        ' const value = "<script>";',
        "-return value;",
        "+return value.trim();",
        " ",
        "diff --git a/assets/logo.png b/assets/logo.png",
        "new file mode 100644",
        "Binary files /dev/null and b/assets/logo.png differ",
      ].join("\n"),
    );

    expect(document.stats).toMatchObject({ files: 2, additions: 1, deletions: 1, binary: 1 });
    expect(document.files[0]).toMatchObject({
      path: "src/<unsafe>.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
    });
    expect(document.files[0]?.hunks[0]?.section).toBe("export function run()");
    expect(document.files[0]?.hunks[0]?.lines[0]?.text).toContain("<script>");
    expect(document.files[1]).toMatchObject({
      path: "assets/logo.png",
      binary: true,
      status: "added",
    });
  });

  it("recognizes added, deleted, and renamed files without text hunks", () => {
    const document = parseDiff(
      [
        "diff --git a/old.md b/new.md",
        "similarity index 100%",
        "rename from old.md",
        "rename to new.md",
        "diff --git a/removed.md b/removed.md",
        "deleted file mode 100644",
        "--- a/removed.md",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-gone",
        "diff --git a/created.md b/created.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/created.md",
        "@@ -0,0 +1 @@",
        "+new",
      ].join("\n"),
    );

    expect(document.files.map((file) => [file.path, file.status])).toEqual([
      ["new.md", "renamed"],
      ["removed.md", "deleted"],
      ["created.md", "added"],
    ]);
  });

  it("folds complete unchanged runs while retaining their expansion lines", () => {
    const file = {
      path: "src/app.ts",
      hunks: [
        {
          lines: [
            ...Array.from({ length: 10 }, (_, index) => ({
              kind: "context",
              text: `line ${index}`,
              oldLine: index + 1,
              newLine: index + 1,
            })),
            { kind: "add", text: "changed", newLine: 11 },
          ],
        },
      ],
    };

    const rows = buildDiffRows(file, { contextLines: 2 });
    expect(rows.map((row) => row.kind)).toEqual([
      "hunk",
      "context",
      "context",
      "collapse",
      "context",
      "context",
      "add",
    ]);
    expect(rows[3]).toMatchObject({ kind: "collapse", count: 6, expandable: true });
    expect(buildDiffRows(file, { collapseUnchanged: false })).toHaveLength(12);
  });

  it("represents omitted patch context as a non-expandable range", () => {
    const file = {
      path: "src/app.ts",
      hunks: [
        {
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 2,
          header: "@@ -1,2 +1,2 @@",
          lines: [{ kind: "context", text: "first" }],
        },
        {
          oldStart: 10,
          oldCount: 1,
          newStart: 10,
          newCount: 1,
          header: "@@ -10 +10 @@",
          lines: [{ kind: "context", text: "last" }],
        },
      ],
    };

    const rows = buildDiffRows(file);
    expect(rows.map((row) => row.kind)).toEqual(["hunk", "context", "collapse", "hunk", "context"]);
    expect(rows[2]).toMatchObject({ count: 7, expandable: false, lines: [] });
  });

  it("bounds huge-diff rendering to a deterministic viewport window", () => {
    const atStart = getRenderWindow(1_000_000, 0, 480, 12);
    const inMiddle = getRenderWindow(1_000_000, 500_000 * 24, 480, 12);
    const atEnd = getRenderWindow(1_000_000, Number.MAX_SAFE_INTEGER, 480, 12);

    expect(atStart).toEqual({ start: 0, end: 32 });
    expect(inMiddle).toEqual({ start: 499_988, end: 500_032 });
    expect(atEnd).toEqual({ start: 999_988, end: 1_000_000 });
    expect(inMiddle.end - inMiddle.start).toBeLessThan(64);
  });

  it("selects split mode only when auto layout has room", () => {
    expect(resolveDiffMode("auto", 839)).toBe("unified");
    expect(resolveDiffMode("auto", 840)).toBe("split");
    expect(resolveDiffMode("split", 320)).toBe("split");
    expect(resolveDiffMode("unified", 1200)).toBe("unified");
  });

  it("keeps the embeddable API usable without a browser global", () => {
    const viewer = createDiffViewer({
      diff: "@@ -1 +1 @@\n-old\n+new",
      mode: "unified",
      lineNumbers: false,
    });

    expect(viewer.getDocument().stats).toMatchObject({ files: 1, additions: 1, deletions: 1 });
    expect(viewer.getState()).toMatchObject({ mode: "unified", lineNumbers: false, files: 1 });
    expect(() => viewer.mount(undefined)).toThrow("mount target");
  });
});
