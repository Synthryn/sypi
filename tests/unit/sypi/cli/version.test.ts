import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { versionLine } from "../../../../apps/sypi/src/cli/version.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";

it("marks a source checkout as a dev build of its commit", () => {
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  expect(versionLine()).toBe(`${version()} (dev ${sha})`);
  expect(version()).not.toBe("unknown");
});
