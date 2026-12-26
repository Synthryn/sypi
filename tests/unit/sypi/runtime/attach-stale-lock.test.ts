import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { attachOrStartRuntime, runtimeAlive } from "../../../../apps/sypi/src/runtime/attach.ts";
import { acquirePrivateFileLock } from "../../../../packages/runtime/src/storage/private-files.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A state directory whose runtime lock names a live process that is not a runtime. */
function leftOverLock(startedAt?: number) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-lock-")));
  const other = spawn("sleep", ["60"]);
  cleanups.push(() => {
    other.kill();
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(
    join(directory, "runtime.sock.lock"),
    JSON.stringify({ pid: other.pid, token: "a".repeat(32), startedAt }),
    { mode: 0o600 },
  );
  return { directory, pid: other.pid };
}

test("a lock whose process id was given to a newer process is taken over", () => {
  const { directory } = leftOverLock(Date.now() - 3_600_000);

  expect(runtimeAlive(directory)).toBe(false);
  acquirePrivateFileLock(join(directory, "runtime.sock")).release();
});

test("a live process that never opens the socket ends the wait with its id", async () => {
  const { directory, pid } = leftOverLock();
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));

  await expect(
    attachOrStartRuntime(directory, directory, [], new URL("file:///unused.js")),
  ).rejects.toThrow(`process ${pid} holds the SyPi runtime`);
});
