import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { changedSince, filesystemNow } from "../src/fs-clock.ts";

const made: string[] = [];
const scratch = () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-fs-clock-test-")));
  made.push(directory);
  return directory;
};
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("treats a save made right after the reference as changed, every time", async () => {
  const directory = scratch();
  const file = join(directory, "saved.rs");
  // Linux file stamps trail Date.now() by up to a tick; repetition makes a fast save certain.
  const missed: number[] = [];
  for (let round = 0; round < 200; round++) {
    const reference = await filesystemNow(directory);
    writeFileSync(file, `fn round_${round}() {}\n`);
    if (!changedSince(file, reference)) missed.push(round);
  }
  expect(missed).toEqual([]);
});

it("treats a save made right before the reference as unchanged, every time", async () => {
  const directory = scratch();
  const file = join(directory, "saved.rs");
  // A retry straight after a save must not be refused for a save it already sees.
  const refused: number[] = [];
  for (let round = 0; round < 200; round++) {
    writeFileSync(file, `fn round_${round}() {}\n`);
    if (changedSince(file, await filesystemNow(directory))) refused.push(round);
  }
  expect(refused).toEqual([]);
});

it("counts a file stamped in the reference's own tick as changed", () => {
  const directory = scratch();
  const file = join(directory, "same-tick.rs");
  writeFileSync(file, "fn same() {}\n");
  expect(changedSince(file, statSync(file).mtimeMs)).toBe(true);
  expect(changedSince(file, statSync(file).mtimeMs + 1)).toBe(false);
});

it("leaves no probe behind and fails closed when no reference can be taken", async () => {
  const directory = scratch();
  expect(await filesystemNow(directory)).toEqual(expect.any(Number));
  expect(readdirSync(directory)).toEqual([]);
  const old = join(directory, "old.rs");
  writeFileSync(old, "fn old() {}\n");
  const reference = await filesystemNow(join(directory, "missing"));
  expect(reference).toBeUndefined();
  expect(changedSince(old, reference)).toBe(true);
});
