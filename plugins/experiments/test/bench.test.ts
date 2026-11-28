import { describe, expect, it } from "vitest";
import { runBench } from "../src/bench.ts";

const options = (extra: Partial<Parameters<typeof runBench>[1]> = {}) => ({
  cwd: process.cwd(),
  env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  timeoutMs: 5000,
  outputBytes: 2000,
  ...extra,
});

describe("runBench", () => {
  it("reads METRIC and ASI lines, last value wins", async () => {
    const result = await runBench(
      "echo METRIC a=1; echo 'METRIC b=2.5e1'; echo METRIC a=3; echo ASI hypothesis=cache it; echo noise; printf 'METRIC tail=7'",
      options(),
    );
    expect(result.exitCode).toBe(0);
    expect([...result.metrics]).toEqual([
      ["a", 3],
      ["b", 25],
      ["tail", 7],
    ]);
    expect(result.asi).toEqual(["hypothesis=cache it"]);
  });

  it("ignores malformed metric lines", async () => {
    const result = await runBench(
      "echo 'METRIC a=abc'; echo 'METRIC =1'; echo 'xMETRIC a=1'",
      options(),
    );
    expect(result.metrics.size).toBe(0);
  });

  it("keeps the end of stdout and stderr and the exit code", async () => {
    const result = await runBench(
      "i=0; while [ $i -lt 500 ]; do echo line$i; i=$((i+1)); done; echo oops >&2; exit 3",
      options({ outputBytes: 100 }),
    );
    expect(result.exitCode).toBe(3);
    expect(result.output.length).toBeLessThanOrEqual(100);
    expect(result.output).toContain("oops");
    expect(result.output).toContain("line499");
  });

  it("stops a benchmark that runs too long, with its children", async () => {
    const result = await runBench("sleep 30 & echo started; wait", options({ timeoutMs: 300 }));
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(4000);
  });

  it("stops when the call is cancelled", async () => {
    const controller = new AbortController();
    const pending = runBench("sleep 30", options({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 100);
    const result = await pending;
    expect(result.exitCode).not.toBe(0);
    expect(result.durationMs).toBeLessThan(4000);
  });

  it("reports a missing shell command as an exit code", async () => {
    const result = await runBench("definitely-not-a-program-xyz", options());
    expect(result.exitCode).toBe(127);
  });
});
