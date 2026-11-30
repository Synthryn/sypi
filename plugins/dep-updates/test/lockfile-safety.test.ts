import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readInside, readLockfiles } from "../src/lockfiles.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);

it("skips a symlink to /dev/zero, a FIFO and a link outside the workspace with a reason", () => {
  const { root } = project({});
  symlinkSync("/dev/zero", join(root, "Cargo.lock"));
  execFileSync("mkfifo", [join(root, "yarn.lock")]);
  const outside = mkdtempSync(join(tmpdir(), "sypi-outside-"));
  writeFileSync(join(outside, "lock.json"), "SECRET-FRAGMENT {not json");
  symlinkSync(join(outside, "lock.json"), join(root, "package-lock.json"));
  const locked = readLockfiles(root);
  expect(locked.files).toEqual([]);
  expect(locked.problems).toHaveLength(3);
  expect(locked.problems.join("\n")).not.toContain("SECRET-FRAGMENT");
});

it("does not echo lockfile text in a parse error", () => {
  const { root } = project({ "package-lock.json": '{"secret-token": nope' });
  const [problem] = readLockfiles(root).problems;
  expect(problem).toContain("package-lock.json");
  expect(problem).not.toContain("secret-token");
});

it("refuses a file swapped after it was opened, one that grew, and one over the cap", () => {
  const { root } = project({});
  const base = realpathSync(root);
  const file = join(root, "go.sum");
  writeFileSync(file, "abcde");
  expect(readInside(base, file)).toBe("abcde");
  expect(() =>
    readInside(base, file, 20_000_000, (real) => {
      renameSync(real, `${real}.old`);
      writeFileSync(real, "other");
    }),
  ).toThrow("changed while being read");
  writeFileSync(file, "abcde");
  expect(() => readInside(base, file, 20_000_000, (real) => appendFileSync(real, "more"))).toThrow(
    "changed while being read",
  );
  expect(() => readInside(base, file, 4)).toThrow("larger than");
});
