import type * as ChildProcesses from "node:child_process";
import type * as Util from "node:util";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { runOwnedCommand } from "./process-runner.ts";

const census = vi.hoisted(() => ({ empty: false }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcesses>();
  const { promisify } = await vi.importActual<typeof Util>("node:util");
  const real = promisify(actual.execFile);
  return {
    ...actual,
    execFile: Object.assign(
      (...args: Parameters<typeof actual.execFile>) => actual.execFile(...args),
      {
        // Under host load ps was observed to exit successfully with no rows at all.
        [promisify.custom]: (...args: Parameters<typeof real>) =>
          census.empty && args[0] === "/bin/ps"
            ? Promise.resolve({ stdout: "", stderr: "" })
            : real(...args),
      },
    ),
  };
});

it("an empty census listing cannot certify a live group empty or skip the final KILL", async () => {
  const controller = new AbortController();
  let ready = false;
  const result = await runOwnedCommand({
    executable: realpathSync(process.execPath),
    argv: [
      "-e",
      'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); process.stdout.write("ready\\n")',
    ],
    cwd: realpathSync(tmpdir()),
    env: {},
    signal: controller.signal,
    deadlineMs: 4_000,
    cleanupBudgetMs: 1_000,
    terminationGraceMs: 100,
    maxStdoutBytes: 256,
    maxStderrBytes: 256,
    onStdout: () => {
      if (ready) return;
      ready = true;
      census.empty = true;
      controller.abort();
    },
  });
  census.empty = false;
  expect(ready).toBe(true);
  expect(result.status).toBe("incomplete");
  expect(result.signal).toBe("SIGKILL");
  expect(result.cleanup).toMatchObject({
    status: "unknown",
    groupEmpty: null,
    signalSent: "SIGKILL",
  });
}, 8_000);
