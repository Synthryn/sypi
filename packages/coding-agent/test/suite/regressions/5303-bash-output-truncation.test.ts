import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, type Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnProcess, waitForChildProcess } from "../../../src/utils/child-process.ts";

type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough };

/** A child whose exit and stdio the test drives itself, with no process behind it. */
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  return child;
}

/**
 * Regression test for https://github.com/earendil-works/pi/issues/5303
 *
 * waitForChildProcess armed a fixed 100ms timer on `exit` and destroyed the
 * stdio streams when it fired. When a short-lived detached descendant kept the
 * stdout pipe open, `close` never fired, so that timer was the only thing that
 * resolved the wait, and any output written more than 100ms after exit was
 * binned. In practice every git commit whose pre-commit hook runs lint-staged
 * came back truncated mid-listr2 output, read by the model as a hang.
 *
 * The fix re-arms the grace on each chunk, so an actively writing pipe keeps us
 * reading while a genuinely idle held-open handle still releases after the
 * grace elapses. Both behaviours are covered below.
 */
describe.skipIf(process.platform === "win32")(
  "issue #5303 bash output truncation past exit",
  () => {
    let child: ChildProcessByStdio<null, Readable, Readable> | undefined;

    afterEach(() => {
      vi.useRealTimers();
      if (child?.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      child = undefined;
    });

    it("captures output emitted after exit while a writer holds stdout open", async () => {
      // Ticks are driven on fake time rather than by a real detached writer: a
      // real one has to boot before its first byte, and on a loaded machine that
      // boot outlasts the grace, so the test would measure process startup rather
      // than the re-arm it exists to cover.
      vi.useFakeTimers();
      const fake = fakeChild();
      let output = "";
      fake.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });

      const waiting = waitForChildProcess(fake as unknown as ChildProcess);
      fake.stdout.write("HEAD\n");
      fake.emit("exit", 0, null);

      // Every tick lands inside the grace and must push the deadline out, so the
      // last one arrives long after a deadline fixed at exit would have fired.
      for (let i = 1; i <= 6; i++) {
        await vi.advanceTimersByTimeAsync(30);
        fake.stdout.write(`TICK${i}\n`);
      }
      await vi.advanceTimersByTimeAsync(1000);

      await expect(waiting).resolves.toBe(0);
      expect(output).toContain("HEAD");
      expect(output).toContain("TICK6");
    });

    it("resolves promptly when a detached child holds stdout open but stays quiet", async () => {
      // The shell exits, but a backgrounded sleeper inherits the stdout pipe and
      // keeps it open for a long time without writing. `close` never fires, so we
      // must still release via the idle grace rather than hang on the open handle.
      const command = 'printf "DONE\\n"; ( sleep 30 ) &';
      child = spawnProcess("/bin/sh", ["-c", command], {
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }) as ChildProcessByStdio<null, Readable, Readable>;

      let output = "";
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });

      const start = Date.now();
      const exitCode = await waitForChildProcess(child);
      const elapsed = Date.now() - start;

      expect(exitCode).toBe(0);
      expect(output).toContain("DONE");
      // Must not wait for the 30s sleeper; the idle grace releases us in well under a second.
      expect(elapsed).toBeLessThan(2000);
    });
  },
);
