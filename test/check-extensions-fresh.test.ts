/**
 * Red and green paths for the extension runtime freshness gate: a build that
 * reproduces the committed `.js` passes and leaves its mtime untouched (the
 * build-packages cache reads mtimes), while a build whose output drifts from
 * the tracked bytes fails naming the stale file.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "check-extensions-fresh.mjs",
);

const PINNED_MTIME = new Date("2020-01-02T03:04:05Z");

const dirs: string[] = [];

/** A git-tracked package whose build writes `built` over the committed index.js. */
function fixturePackage(committed: string, built: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-ext-fresh-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fresh-fixture", private: true, scripts: { build: "node build.mjs" } }),
  );
  writeFileSync(
    join(dir, "build.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync("index.js", ${JSON.stringify(built)});\n`,
  );
  writeFileSync(join(dir, "index.js"), committed);
  utimesSync(join(dir, "index.js"), PINNED_MTIME, PINNED_MTIME);
  execFileSync("git", ["add", "package.json", "build.mjs", "index.js"], { cwd: dir });
  return dir;
}

function runChecker(packageDir: string): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [SCRIPT, packageDir], { encoding: "utf8" });
    return { status: 0, output };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? -1,
      output: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
    };
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("check-extensions-fresh", () => {
  it("passes a build that reproduces the committed runtime and restores mtimes", () => {
    const dir = fixturePackage("export const answer = 42;\n", "export const answer = 42;\n");
    const result = runChecker(dir);
    expect(result.output).toContain("1 package(s) rebuilt with no runtime drift");
    expect(result.status).toBe(0);
    // Restored to the pinned time: the rebuild must not invalidate the
    // build-packages mtime cache. utimes carries sub-millisecond loss.
    expect(statSync(join(dir, "index.js")).mtimeMs).toBeCloseTo(PINNED_MTIME.getTime(), 0);
  });

  it("fails a build whose output drifts from the tracked bytes, naming the file", () => {
    const dir = fixturePackage("export const answer = 42;\n", "export const answer = 43;\n");
    const result = runChecker(dir);
    expect(result.status).toBe(1);
    expect(result.output).toContain("stale committed runtime");
    expect(result.output).toContain("index.js");
  });
});
