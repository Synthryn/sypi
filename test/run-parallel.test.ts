/**
 * The gate runner's failure semantics: a phase whose `npm` child cannot even
 * be spawned must settle as a failed phase with a message and a nonzero exit,
 * not hang the gate waiting on a `close` that never comes. The happy path
 * doubles as the receipt for per-phase duration reporting.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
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

function instrumentedScripts(count: number): Record<string, string> {
  const source = [
    "const fs=require('node:fs')",
    "const log=process.env.SYPI_RUN_PARALLEL_LOG",
    "const expected=Number(process.env.SYPI_RUN_PARALLEL_EXPECTED)",
    "const job=process.env.npm_lifecycle_event",
    "if(typeof log!=='string'||!Number.isInteger(expected)||expected<1||typeof job!=='string')process.exit(2)",
    "fs.appendFileSync(log,'start:'+job+'\\n')",
    "const deadline=Date.now()+5000",
    "const settle=()=>{const starts=fs.readFileSync(log,'utf8').split('\\n').filter((line)=>line.startsWith('start:')).length;if(starts>=expected||Date.now()>=deadline){fs.appendFileSync(log,'end:'+job+'\\n');return}setTimeout(settle,10)}",
    "settle()",
  ].join(";");
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `sytui:job-${index}`,
      `node -e ${JSON.stringify(source)}`,
    ]),
  );
}

function observedPeak(logPath: string): number {
  let active = 0;
  let peak = 0;
  for (const event of readFileSync(logPath, "utf8").trim().split("\n")) {
    if (event.startsWith("start:")) active += 1;
    if (event.startsWith("end:")) active -= 1;
    peak = Math.max(peak, active);
  }
  return peak;
}

describe("run-parallel", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("bounds all-SyTUI batches without changing ordinary batches", () => {
    const cwd = scratchPackage({
      "sytui:one": 'node -e "console.log(1)"',
      one: 'node -e "console.log(1)"',
    });
    const sytui = runParallel(cwd, ["sytui:one"]);
    expect(sytui.status).toBe(0);
    expect(sytui.output).toContain("run-parallel: SyTUI batch concurrency limit");

    const ordinary = runParallel(cwd, ["one"]);
    expect(ordinary.status).toBe(0);
    expect(ordinary.output).not.toContain("SyTUI batch concurrency limit");
  });

  it("observes the bounded SyTUI peak and honors an explicit limit", () => {
    const jobCount = 10;
    const scripts = instrumentedScripts(jobCount);
    const scriptNames = Object.keys(scripts);
    const cwd = scratchPackage(scripts);
    const defaultLog = join(cwd, "default-events.log");
    const expectedDefault = Math.min(8, availableParallelism(), jobCount);
    const defaultResult = runParallel(cwd, scriptNames, undefined, {
      SYPI_RUN_PARALLEL_EXPECTED: String(expectedDefault),
      SYPI_RUN_PARALLEL_LOG: defaultLog,
    });
    expect(defaultResult.status).toBe(0);
    expect(defaultResult.output).toContain(
      `run-parallel: SyTUI batch concurrency limit ${expectedDefault}`,
    );
    expect(observedPeak(defaultLog)).toBe(expectedDefault);

    const limitedLog = join(cwd, "limited-events.log");
    const explicitResult = runParallel(cwd, ["--limit", "2", ...scriptNames], undefined, {
      SYPI_RUN_PARALLEL_EXPECTED: "2",
      SYPI_RUN_PARALLEL_LOG: limitedLog,
    });
    expect(explicitResult.status).toBe(0);
    expect(explicitResult.output).not.toContain("SyTUI batch concurrency limit");
    expect(observedPeak(limitedLog)).toBe(2);
  });

  it("passes one worker to every SyTUI package test lane", () => {
    const source = [
      "const fs=require('node:fs')",
      "const log=process.env.SYPI_RUN_PARALLEL_LOG",
      "const job=process.env.npm_lifecycle_event",
      "if(typeof log!=='string'||typeof job!=='string')process.exit(2)",
      "fs.appendFileSync(log,job+':'+(process.env.SYTUI_VITEST_MAX_WORKERS??'unset')+'\\n')",
    ].join(";");
    const cwd = scratchPackage({
      "sytui:package:test:core": `node -e ${JSON.stringify(source)}`,
      "sytui:lint:core": `node -e ${JSON.stringify(source)}`,
    });
    const logPath = join(cwd, "workers.log");
    const result = runParallel(
      cwd,
      ["--limit", "2", "sytui:package:test:core", "sytui:lint:core"],
      undefined,
      {
        SYPI_RUN_PARALLEL_LOG: logPath,
        SYTUI_VITEST_MAX_WORKERS: "caller-override",
      },
    );
    expect(result.status).toBe(0);
    const entries = readFileSync(logPath, "utf8").trim().split("\n");
    expect(entries).toContain("sytui:package:test:core:1");
    expect(entries).toContain("sytui:lint:core:caller-override");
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
