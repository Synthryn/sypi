import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// Oxlint has no require-description rule, so the reason requirement is checked here.
void test("every oxlint-disable directive states its reason after ` -- `", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mjs", "*.js"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && file !== "scripts/lint-disables.test.mjs");
  const bare = [];
  for (const file of files) {
    readFileSync(new URL(file, new URL("..", import.meta.url)), "utf8")
      .split("\n")
      .forEach((line, at) => {
        if (/\/[/*]\s*oxlint-disable/.test(line) && !/\s--\s+\S/.test(line))
          bare.push(`${file}:${at + 1}`);
      });
  }
  assert.deepEqual(bare, []);
});
