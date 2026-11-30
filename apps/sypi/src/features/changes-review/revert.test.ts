import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ReviewHunk } from "./model.ts";
import { planRevert, writeRevert } from "./revert.ts";

const hunk = { before: "old", after: "new" } as ReviewHunk;

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-revert-")));
  mkdirSync(join(root, "real"));
  writeFileSync(join(root, "real", "a.ts"), "x\nnew\ny\n");
  return root;
}

it("writes through the resolved path when a directory on the way is a link inside the workspace", () => {
  const root = workspace();
  symlinkSync(join(root, "real"), join(root, "link"));
  const plan = planRevert(root, "link/a.ts", hunk);
  expect(plan.path).toBe(join(root, "real", "a.ts"));
  writeRevert(plan);
  expect(readFileSync(join(root, "real", "a.ts"), "utf8")).toBe("x\nold\ny\n");
});

it("refuses a directory link that leaves the workspace", () => {
  const root = workspace();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
  writeFileSync(join(outside, "a.ts"), "x\nnew\ny\n");
  symlinkSync(outside, join(root, "out"));
  expect(() => planRevert(root, "out/a.ts", hunk)).toThrow("outside the workspace");
  expect(readFileSync(join(outside, "a.ts"), "utf8")).toBe("x\nnew\ny\n");
});
