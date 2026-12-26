import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, afterAll } from "vitest";
import type { ReviewHunk } from "../../../../../apps/sypi/src/features/changes-review/model.ts";
import {
  planRevert,
  writeRevert,
} from "../../../../../apps/sypi/src/features/changes-review/revert.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const hunk = { before: "old", after: "new" } as ReviewHunk;

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-revert-")));
  temporaryRoots.push(root);
  mkdirSync(join(root, "real"));
  writeFileSync(join(root, "real", "a.ts"), "x\nnew\ny\n");
  return root;
}

it("writes through the resolved path when a directory on the way is a link inside the workspace", () => {
  const root = workspace();
  symlinkSync(join(root, "real"), join(root, "link"), "junction");
  const plan = planRevert(root, "link/a.ts", hunk);
  expect(plan.path).toBe(join(root, "real", "a.ts"));
  writeRevert(plan);
  expect(readFileSync(join(root, "real", "a.ts"), "utf8")).toBe("x\nold\ny\n");
});

it("refuses a directory link that leaves the workspace", () => {
  const root = workspace();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
  temporaryRoots.push(outside);
  writeFileSync(join(outside, "a.ts"), "x\nnew\ny\n");
  symlinkSync(outside, join(root, "out"), "junction");
  expect(() => planRevert(root, "out/a.ts", hunk)).toThrow("outside the workspace");
  expect(readFileSync(join(outside, "a.ts"), "utf8")).toBe("x\nnew\ny\n");
});

it("undoing a write that made the file deletes it, and an edit that added all of it does not", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-revert-")));
  temporaryRoots.push(root);
  writeFileSync(join(root, "made.txt"), "hello\n");
  const written = { before: "", after: "hello", created: true } as ReviewHunk;
  const plan = planRevert(root, "made.txt", written);
  expect(plan.remove).toBe(true);
  writeRevert(plan);
  expect(existsSync(join(root, "made.txt"))).toBe(false);

  writeFileSync(join(root, "kept.txt"), "hello\n");
  const edited = { before: "", after: "hello", created: false } as ReviewHunk;
  expect(planRevert(root, "kept.txt", edited).remove).toBe(false);
});

it("refuses a change whose saved text was masked and leaves the file untouched", () => {
  const root = workspace();
  const file = join(root, "real", "a.ts");
  writeFileSync(file, "token=fresh\n");
  const masked = { before: "token=[redacted]", after: "token=fresh" } as ReviewHunk;
  expect(() => planRevert(root, "real/a.ts", masked)).toThrow('contains "[redacted]"');
  expect(readFileSync(file, "utf8")).toBe("token=fresh\n");
});

it("refuses a file that is not UTF-8 instead of rewriting its bytes", () => {
  const root = workspace();
  const file = join(root, "real", "a.ts");
  writeFileSync(file, Buffer.from("x \xe9\nnew\n", "latin1"));
  expect(() => planRevert(root, "real/a.ts", hunk)).toThrow("not valid UTF-8");
});

it.skipIf(process.platform === "win32")("keeps the file's mode through a narrower umask", () => {
  const root = workspace();
  const file = join(root, "real", "a.ts");
  chmodSync(file, 0o664);
  const previous = process.umask(0o022);
  try {
    writeRevert(planRevert(root, "real/a.ts", hunk));
  } finally {
    process.umask(previous);
  }
  expect(statSync(file).mode & 0o777).toBe(0o664);
});
