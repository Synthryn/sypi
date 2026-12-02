import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// Oxlint has no require-description rule, so the reason requirement is checked here.
const bareDirective = (line) =>
  /\/[/*]\s*(?:oxlint|eslint)-disable/.test(line) && !/\s--\s+\S/.test(line);

void test("a directive without a reason is caught and one with a reason is not", () => {
  assert.equal(bareDirective("  // oxlint-disable-next-line no-console"), true);
  assert.equal(bareDirective("/* eslint-disable no-empty */"), true);
  assert.equal(bareDirective("  // oxlint-disable-next-line no-console -- CLI output"), false);
});

void test("every oxlint or eslint disable directive states its reason after ` -- `", () => {
  const root = new URL("../../..", import.meta.url).pathname;
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mts", "*.cts", "*.mjs", "*.cjs", "*.js", "*.jsx"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
    .split("\0")
    .filter((file) => file !== "" && file !== "tests/unit/scripts/lint-disables.test.mjs");
  assert.ok(files.length > 100, "git ls-files found no sources to check");
  const bare = [];
  for (const file of files) {
    readFileSync(new URL(file, new URL("../../..", import.meta.url)), "utf8")
      .split("\n")
      .forEach((line, at) => {
        if (bareDirective(line)) bare.push(`${file}:${at + 1}`);
      });
  }
  assert.deepEqual(bare, []);
});
