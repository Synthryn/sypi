import { describe, expect, it } from "vitest";
import {
  adjacentHunk,
  diffHunks,
  diffLayout,
  diffLineWindow,
  diffPageWidth,
  newHunkSource,
} from "./diff-layout.ts";
import { diffPage } from "./diff-page.ts";

const lines = [
  "--- 資料/notes.txt",
  "+++ 資料/notes.txt",
  "@@ -1,2 +1,2 @@",
  " context",
  "-old",
  "+new 💎",
  "@@ -30 +30,0 @@",
  "-removed",
  "--- next.txt",
  "+++ next.txt",
  "@@ -1 +1 @@",
  "-before",
  "+after",
];

describe("retained diff layout", () => {
  it("falls back at narrow widths and reserves room for controls", () => {
    expect(diffLayout(119, 24)).toEqual({ mode: "unified", pageSize: 8, contentColumns: 101 });
    expect(diffLayout(120, 24)).toEqual({ mode: "side-by-side", pageSize: 8, contentColumns: 42 });
    expect(diffLayout(160, 24, false).mode).toBe("unified");
    expect(diffLayout(48, 10).pageSize).toBe(1);
    expect(diffLayout(160, 200).pageSize).toBe(80);
  });

  it("navigates patch coordinates independently of pairing and viewport mode", () => {
    const hunks = diffHunks(lines);
    expect(hunks).toEqual([2, 6, 10]);
    expect(adjacentHunk(hunks, 0, 1)).toBe(2);
    expect(adjacentHunk(hunks, 2, 1)).toBe(6);
    expect(adjacentHunk(hunks, 8, -1)).toBe(6);
    expect(adjacentHunk(hunks, 10, 1)).toBe(10);
    expect(adjacentHunk(hunks, 0, -1)).toBe(0);
  });

  it("copies only the selected new hunk without gutters or other files", () => {
    const hunks = diffHunks(lines);
    expect(newHunkSource(lines, hunks, 0)).toBeUndefined();
    expect(newHunkSource(lines, hunks, 4)).toBe("context\nnew 💎");
    expect(newHunkSource(lines, hunks, 6)).toBe("");
    expect(newHunkSource(lines, hunks, 10)).toBe("after");
    const deletion = ["@@ -1 +1 @@", "--- old text", "+new text"];
    expect(newHunkSource(deletion, [0], 0)).toBe("new text");
  });

  it("bounds horizontal paging in terminal cells for wide and mixed lines", () => {
    expect(diffPageWidth(["界".repeat(100)], 0, 1)).toBe(200);
    expect(diffPageWidth(["+" + "界".repeat(100) + "TAIL💎é"], 0, 1)).toBe(208);
    expect(diffPageWidth(["界".repeat(100), "+short", "+界TAIL"], 1, 2)).toBe(7);
    expect(diffPageWidth([], 0, 1)).toBe(0);
  });

  it("makes long Unicode lines reachable without splitting graphemes or patch markers", () => {
    expect(diffLineWindow("+ab💎é終", 0, 3)).toBe("+ab");
    expect(diffLineWindow("+ab💎é終", 3, 3)).toBe("+💎é");
    expect(diffLineWindow("+ab💎é終", 6, 3)).toBe("+終");
    expect(diffLineWindow("+++ very-long-path", 5, 4)).toBe("+++ long");
    expect(diffLineWindow("@@ -1 +1 @@ function", 0, 5)).toBe("@@ -1 +1 @@ func");
  });
});

describe("bounded patch projection", () => {
  it("preserves source-side numbers and kinds at a late window", () => {
    expect(diffPage(lines, 4, 2, 0, 80)).toEqual([
      {
        id: 4,
        kind: "removed",
        content: "old",
        spans: [{ kind: "equal", text: "old" }],
        oldLine: 2,
      },
      {
        id: 5,
        kind: "added",
        content: "new 💎",
        spans: [{ kind: "equal", text: "new 💎" }],
        newLine: 2,
      },
    ]);
    expect(diffPage(lines, 8, 3, 0, 80).map((row) => row.kind)).toEqual(["meta", "meta", "hunk"]);
  });
  it("keeps content past the framework input ceiling reachable with bounded rows", () => {
    const large = [
      "@@ -1,9000 +1,9000 @@",
      ...Array.from({ length: 9000 }, (_, index) => ` source ${index + 1}`),
    ];
    expect(diffPage(large, 8999, 2, 0, 80)).toEqual([
      {
        id: 8999,
        kind: "context",
        content: "source 8999",
        spans: [{ kind: "equal", text: "source 8999" }],
        oldLine: 8999,
        newLine: 8999,
      },
      {
        id: 9000,
        kind: "context",
        content: "source 9000",
        spans: [{ kind: "equal", text: "source 9000" }],
        oldLine: 9000,
        newLine: 9000,
      },
    ]);
  });
});
