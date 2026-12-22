import type * as ChildProcesses from "node:child_process";
import type * as Util from "node:util";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { runOwnedCommand } from "../../../../packages/runtime/src/commands/process-runner.ts";

const censusFailure = vi.hoisted(() => ({ enabled: false, queries: 0 }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcesses>();
  // The hoisted mock must load utilities before static imports initialize.
  const { promisify } = await vi.importActual<typeof Util>("node:util");
  const census = promisify(actual.execFile);
  return {
    ...actual,
    execFile: Object.assign(
      (...args: Parameters<typeof actual.execFile>) => actual.execFile(...args),
      {
        [promisify.custom]: (...args: Parameters<typeof census>) => {
          if (censusFailure.enabled && args[0] === "/bin/ps") {
            censusFailure.queries += 1;
            return Promise.reject(
              Object.assign(new Error("owned-group census unavailable"), {
                code: "EACCES",
              }),
            );
          }
          return census(...args);
        },
      },
    ),
  };
});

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

  const controller = new AbortController();
  let ownedPid: number | undefined;
  let observed = "";
  censusFailure.queries = 0;
  let ready = false;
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
      ownedPid = Number(match[1]);
      process.kill(-ownedPid, 0);
      ready = true;
      censusFailure.enabled = true;
      clearTimeout(readinessTimer);
      controller.abort();
    },
  });

  try {
    const result = await running;
    expect(ready).toBe(true);
    expect(censusFailure.queries).toBeGreaterThan(0);
    expect(result.status).toBe("incomplete");
    expect(result.cause).toBe("cancelled");
    expect(result.cleanup).toMatchObject({
      status: "unknown",
      scope: "posix-process-group-only",
      groupEmpty: null,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent: "SIGTERM",
    });
    expect(result.stdout.toString("utf8")).toBe(observed);
    expect(result.stdout.toString("utf8")).toContain("partial output\n");
    expect(result.stdoutTruncated).toBe(false);
  } finally {
    clearTimeout(readinessTimer);
    censusFailure.enabled = false;
    controller.abort();
    await running;
  }
  const pid = Number(ownedPid);
  await vi.waitFor(() => expect(() => process.kill(-pid, 0)).toThrow("ESRCH"));
}, 6_000);
