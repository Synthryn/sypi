import { describe, expect, it } from "vitest";
import { newHunkSources } from "../../../../../apps/sypi/src/features/tool-cards/hunks.ts";

const PATCH = [
  "--- notes.txt",
  "+++ notes.txt",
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
].join("\n");

describe("newHunkSources", () => {
  it("returns the new side of each hunk without gutters, removed lines or other files", () => {
    expect(newHunkSources(PATCH)).toEqual(["context\nnew 💎", "", "after"]);
  });

  it("keeps a line that merely looks like a file header inside its hunk", () => {
    expect(newHunkSources("@@ -1 +1 @@\n--- old text\n+new text")).toEqual(["new text"]);
  });
});
