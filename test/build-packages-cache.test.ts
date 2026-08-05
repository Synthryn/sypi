/**
 * The build cache is only trustworthy while its inputs lists are complete: an
 * emit-affecting file missing from a package's inputs lets a stale dist be
 * skipped as "fresh". Every package build config extends tsconfig.base.json,
 * and coding-agent resolves storage types from the sqlite-node dist, so both
 * belong in the roster. Asserted on the script source because the script runs
 * its builds at import time and cannot be loaded as a module.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(ROOT, "scripts", "build-packages.mjs"), "utf8");

/** The PACKAGES roster entries as source text: dir name -> inputs list body. */
function packageInputs(): Map<string, string> {
  const entries = new Map<string, string>();
  for (const match of source.matchAll(/dir: "([^"]+)",[\s\S]*?inputs: \[([\s\S]*?)\]/gu)) {
    const [, dir, inputs] = match;
    if (dir !== undefined && inputs !== undefined) entries.set(dir, inputs);
  }
  return entries;
}

describe("build-packages cache inputs", () => {
  const inputs = packageInputs();

  it("finds the whole six-package roster, so a rewrite cannot make this vacuous", () => {
    expect([...inputs.keys()]).toEqual([
      "packages/tui",
      "packages/ai",
      "packages/agent",
      "packages/storage/sqlite-node",
      "packages/coding-agent",
      "packages/server",
    ]);
  });

  it.each([...inputs.keys()])("%s lists the shared tsconfig.base.json as an input", (dir) => {
    expect(inputs.get(dir)).toContain('"tsconfig.base.json"');
  });

  it("cascades the storage dist into the coding-agent inputs", () => {
    expect(inputs.get("packages/coding-agent")).toContain('"packages/storage/sqlite-node/dist"');
  });
});
