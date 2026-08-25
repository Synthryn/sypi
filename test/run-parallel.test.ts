/**
 * The gate runner's failure semantics: a phase whose `npm` child cannot even
 * be spawned must settle as a failed phase with a message and a nonzero exit,
 * not hang the gate waiting on a `close` that never comes. The happy path
 * doubles as the receipt for per-phase duration reporting.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "run-parallel.mjs");

interface RunResult {
  status: number;
  output: string;
}

interface RunFailure {
  status?: number;
  stdout?: string;
  stderr?: string;
}

const dirs: string[] = [];

function scratchPackage(scripts: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-run-parallel-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "run-parallel-fixture", private: true, scripts }),
  );
  return dir;
}

function runParallel(
  cwd: string,
  args: readonly string[],
  path?: string,
  environment?: Record<string, string>,
): RunResult {
  try {
    const output = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        ...(path === undefined ? {} : { PATH: path }),
        ...environment,
      },
    });
    return { status: 0, output };
  } catch (error) {
    const failure: RunFailure = isRunFailure(error) ? error : {};
    return {
      status: failure.status ?? -1,
      output: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
    };
  }
}

function isRunFailure(error: unknown): error is RunFailure {
  if (error === null || typeof error !== "object") return false;
  return (
    (!("status" in error) || error.status === undefined || typeof error.status === "number") &&
    (!("stdout" in error) || error.stdout === undefined || typeof error.stdout === "string") &&
    (!("stderr" in error) || error.stderr === undefined || typeof error.stderr === "string")
  );
}

describe("run-parallel", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("runs every phase and reports a duration for each", () => {
    const cwd = scratchPackage({
      one: 'node -e "console.log(1)"',
      two: 'node -e "console.log(2)"',
    });
    const result = runParallel(cwd, ["--limit", "2", "one", "two"]);
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/run-parallel: one ok in \d+\.\ds/u);
    expect(result.output).toMatch(/run-parallel: two ok in \d+\.\ds/u);
    expect(result.output).toContain("all 2 phase(s) passed");
  });

  // On win32 the runner spawns through a shell (npm.cmd), so a missing npm
  // reports as an ordinary nonzero exit rather than a spawn error; the ENOENT
  // red path exists only where npm is spawned directly.
  it.skipIf(process.platform === "win32")(
    "settles a phase whose npm child cannot spawn as failed instead of hanging",
    () => {
      const cwd = scratchPackage({ one: 'node -e ""' });
      // A PATH holding only node makes `spawn("npm", ...)` fail with ENOENT.
      const bin = join(cwd, "node-only-bin");
      mkdirSync(bin);
      symlinkSync(process.execPath, join(bin, "node"));
      const result = runParallel(cwd, ["one"], bin);
      expect(result.status).toBe(1);
      expect(result.output).toContain("[one] spawn failed:");
      expect(result.output).toContain("run-parallel: 1 of 1 phase(s) failed: one");
    },
  );

  it("waits for dependencies before launching a phase", () => {
    const cwd = scratchPackage({
      prepare: "node -e \"console.log('prepare-finished')\"",
      verify: "node -e \"console.log('verify-started')\"",
    });
    const result = runParallel(cwd, [
      "--limit",
      "2",
      "--needs",
      "verify=prepare",
      "prepare",
      "verify",
    ]);
    expect(result.status).toBe(0);
    expect(result.output.indexOf("[prepare] prepare-finished")).toBeLessThan(
      result.output.indexOf("[verify] verify-started"),
    );
  });

  it("skips a dependent phase with its failed dependency in the diagnostic", () => {
    const cwd = scratchPackage({
      broken: 'node -e "process.exit(1)"',
      downstream: "node -e \"console.log('should-not-run')\"",
    });
    const result = runParallel(cwd, ["--needs", "downstream=broken", "broken", "downstream"]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("downstream skipped; dependency failed: broken");
    expect(result.output).not.toContain("should-not-run");
    expect(result.output).toContain("failed: broken, downstream");
  });

  it("rejects cyclic gate dependencies before launching a phase", () => {
    const cwd = scratchPackage({ one: 'node -e ""', two: 'node -e ""' });
    const result = runParallel(cwd, ["--needs", "one=two", "--needs", "two=one", "one", "two"]);
    expect(result.status).toBe(2);
    expect(result.output).toContain("dependency cycle one -> two -> one");
  });
});
