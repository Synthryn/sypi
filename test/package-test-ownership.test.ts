/**
 * A suite that exercises one package belongs to that package, where its own
 * runner and config already cover it; the root suite is reserved for tests
 * that span packages. A root file sharing a basename with a package suite is
 * the shape a re-homed test takes when it drifts back to the root, and the
 * duplicate then runs under a config that was never written for it.
 */
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function trackedSuites(prefix: string): string[] {
  return execFileSync("git", ["ls-files", `${prefix}/**/*.test.ts`, `${prefix}/*.test.ts`], {
    encoding: "utf8",
    cwd: ROOT,
  })
    .trim()
    .split("\n")
    .filter((path) => path !== "");
}

describe("package test ownership", () => {
  it("finds both suites so a silent glob failure cannot pass this", () => {
    expect(trackedSuites("test").length).toBeGreaterThan(0);
    expect(trackedSuites("packages").length).toBeGreaterThan(0);
  });

  it("keeps no root suite that duplicates a package-owned one", () => {
    const owned = new Map(trackedSuites("packages").map((path) => [basename(path), path]));
    const duplicated = trackedSuites("test").flatMap((path) => {
      const home = owned.get(basename(path));
      return home === undefined ? [] : [`${path} duplicates ${home}`];
    });
    expect(duplicated).toEqual([]);
  });
});
