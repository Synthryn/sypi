import { expect, it } from "vitest";
import { deriveFileChanges } from "./file-changes.ts";

it("sums edit summaries per file in first-seen order and ignores everything else", () => {
  expect(
    deriveFileChanges([
      { kind: "tool", content: "src/a.ts · +3 / -1 · collapsed diff" },
      { kind: "assistant", content: "src/z.ts · +9 / -9 · collapsed diff" },
      { kind: "tool", content: "Tool result · completed" },
      { kind: "tool", content: "src/b.ts · +0 / -2 · collapsed diff" },
      { kind: "tool", content: "src/a.ts · +2 / -0 · collapsed diff" },
    ]),
  ).toEqual([
    { path: "src/a.ts", added: 5, removed: 1 },
    { path: "src/b.ts", added: 0, removed: 2 },
  ]);
  expect(deriveFileChanges([])).toEqual([]);
});
