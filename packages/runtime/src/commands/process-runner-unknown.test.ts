import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { runOwnedCommand } from "./process-runner.ts";

it("unavailable owned-group census cannot certify successful cleanup", async () => {
  const input = {
    executable: realpathSync(process.execPath),
    cwd: realpathSync(tmpdir()),
    env: {},
    deadlineMs: 2_000,
    cleanupBudgetMs: 800,
    terminationGraceMs: 80,
    maxStdoutBytes: 256,
    maxStderrBytes: 256,
  };
  const normal = await runOwnedCommand({
    ...input,
    argv: ["-e", 'process.stdout.write("permitted control\\n")'],
  });
  expect(normal.status).toBe("exited");
  expect(normal.exitCode).toBe(0);
  expect(normal.cleanup).toMatchObject({ status: "complete", groupEmpty: true, stdioClosed: true });
  expect(normal.stdout.toString("utf8")).toBe("permitted control\n");

  const originalKill = process.kill.bind(process);
  const controller = new AbortController();
  let ownedPid: number | undefined;
  let observed = "";
  let deniedQueries = 0;
  let ready = false;
  const syscall = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (ownedPid !== undefined && pid === -ownedPid && signal === 0) {
      deniedQueries += 1;
      throw Object.assign(new Error("owned-group census unavailable"), { code: "EACCES" });
    }
    return originalKill(pid, signal);
  });
  // These deadlines bound a real child and OS census; fake timers cannot advance either.
  const readinessTimer = setTimeout(() => controller.abort(), 1_000);
  const running = runOwnedCommand({
    ...input,
    argv: [
      "-e",
      "setTimeout(() => process.exit(0), 500); process.stdout.write(`owned-ready:${process.pid}\\npartial output\\n`)",
    ],
    signal: controller.signal,
    onStdout: (chunk) => {
      observed = `${observed}${chunk.toString("utf8")}`.slice(-256);
      if (ready) return;
      const match = /^owned-ready:(\d+)\npartial output\n$/u.exec(observed);
      if (!match) return;
      const pid = Number(match[1]);
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("invalid owned child PID");
      ownedPid = pid;
      originalKill(-pid, 0);
      ready = true;
      clearTimeout(readinessTimer);
      controller.abort();
    },
  });

  const failures: unknown[] = [];
  const verifyEmptyOwnedGroup = async (): Promise<void> => {
    if (ownedPid === undefined)
      throw new Error("owned group identity unavailable; retain ownership");
    const cleanupUntil = performance.now() + 1_000;
    while (performance.now() < cleanupUntil) {
      try {
        originalKill(-ownedPid, 0);
      } catch (error) {
        if (
          error !== null &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ESRCH"
        )
          return;
        throw new Error("independent owned-group census unavailable; retain ownership", {
          cause: error,
        });
      }
      await delay(Math.min(20, Math.max(1, cleanupUntil - performance.now())));
    }
    throw new Error("owned group remains present; retain ownership");
  };
  try {
    const result = await running;
    expect(ready).toBe(true);
    expect(deniedQueries).toBeGreaterThan(0);
    expect(result.status).toBe("incomplete");
    expect(result.cause).toBe("cancelled");
    expect(result.cleanup).toMatchObject({
      status: "unknown",
      scope: "posix-process-group-only",
      groupEmpty: null,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: null,
    });
    expect(result.stdout.toString("utf8")).toBe(observed);
    expect(result.stdout.toString("utf8")).toContain("partial output\n");
    expect(result.stdoutTruncated).toBe(false);
  } catch (error) {
    failures.push(error);
  } finally {
    clearTimeout(readinessTimer);
    try {
      syscall.mockRestore();
    } catch (error) {
      failures.push(error);
    }
    try {
      controller.abort();
    } catch (error) {
      failures.push(error);
    }
    try {
      await running;
    } catch (error) {
      if (!failures.includes(error)) failures.push(error);
    }
    try {
      await verifyEmptyOwnedGroup();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, "owned command assertions, settlement or cleanup failed");
  }
}, 6_000);
