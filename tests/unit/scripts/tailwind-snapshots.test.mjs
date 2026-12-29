import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classesIn } from "../../../scripts/tailwind-snapshots.mjs";

function scan(source) {
  const directory = mkdtempSync(join(tmpdir(), "sypi-tailwind-scan-"));
  try {
    writeFileSync(join(directory, "chunk.js"), source);
    return classesIn(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

void test("collects the classes a first frame draws from built code", () => {
  const found = scan(
    [
      'const ink = (value) => (value === "" ? "text-placeholder" : "text-ink");',
      'const grid = `${touch ? "flex flex-col" : "grid grid-cols-2"} ${gapOf(1)}`;',
      'const focus = ["data-[focus-visible]:bg-[color-mix(in_srgb,var(--color-primary)_70%,var(--color-surface))]"];',
      "const plain = 'shrink-0 w-[2ch]';",
    ].join("\n"),
  );
  for (const name of [
    "text-placeholder",
    "text-ink",
    "flex-col",
    "grid",
    "grid-cols-2",
    "data-[focus-visible]:bg-[color-mix(in_srgb,var(--color-primary)_70%,var(--color-surface))]",
    "shrink-0",
    "w-[2ch]",
  ]) {
    assert.ok(found.has(name), `missing ${name}`);
  }
});

void test("leaves out code that is no class", () => {
  const found = scan('const join = (a) => `${a}`; const call = "x(1);"; const html = "<b>";');
  for (const word of ["${a}", "${", "x(1);", "<b>", ""])
    assert.ok(!found.has(word), `kept ${word}`);
});
