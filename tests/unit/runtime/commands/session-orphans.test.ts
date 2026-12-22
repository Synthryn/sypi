import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  reapStaleSessions,
  sessionRegistryDirectory,
} from "../../../../packages/runtime/src/commands/session-registry.ts";

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const read = (path: string): number => Number(readFileSync(path, "utf8"));

it("a plugin host dies with the runtime that started it, whatever the runtime's end", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-orphans-")));
  const pidFile = join(root, "plugin.pid");
  const runtime = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
import { startOwnedSession } from ${JSON.stringify(new URL("../../../../packages/runtime/src/commands/process-runner.ts", import.meta.url).href)};
startOwnedSession({
  executable: process.execPath,
  argv: ["-e", "require('node:fs').writeFileSync(" + ${JSON.stringify(JSON.stringify(pidFile))} + ", String(process.pid)); setInterval(() => {}, 1000)"],
  cwd: ${JSON.stringify(root)},
  env: {},
  deadlineMs: 2147483647,
  maxStdoutBytes: 0,
  maxStderrBytes: 1024,
  maxPendingStdinBytes: 1024,
  registry: ${JSON.stringify(sessionRegistryDirectory(root))},
});
setInterval(() => {}, 1000);
`,
    ],
    { stdio: "ignore" },
  );
  try {
    // The file exists before its content: wait for the pid in it.
    await vi.waitFor(() => expect(read(pidFile)).toBeGreaterThan(0), { timeout: 10_000 });
    const plugin = read(pidFile);
    expect(alive(plugin)).toBe(true);
    runtime.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(plugin)).toBe(false), { timeout: 5000 });
  } finally {
    runtime.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

/** Stands in for an anchor: its own process group, and the marker in its command line. */
const leader = (): number => {
  const child = spawn(
    process.execPath,
    ["-e", "/* sypi.anchor.bootstrap */ setInterval(() => {}, 1000)"],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  return child.pid ?? 0;
};
it("a new runtime reaps a host whose runtime is gone, and leaves one whose runtime lives", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-reap-")));
  const directory = sessionRegistryDirectory(root);
  mkdirSync(directory, { recursive: true });
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const orphan = leader();
  const owned = leader();
  writeFileSync(join(directory, String(orphan)), String(gone));
  writeFileSync(join(directory, String(owned)), String(process.pid));
  try {
    expect(await reapStaleSessions(directory)).toBe(1);
    await vi.waitFor(() => expect(alive(orphan)).toBe(false), { timeout: 5000 });
    expect(alive(owned)).toBe(true);
    expect(existsSync(join(directory, String(orphan)))).toBe(false);
    expect(existsSync(join(directory, String(owned)))).toBe(true);
  } finally {
    for (const pid of [orphan, owned]) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already reaped.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

it("a job a killed runtime left running is reaped by the next runtime, and a reused pid is not", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-job-reap-")));
  const directory = sessionRegistryDirectory(root);
  const pidFile = join(root, "job.pid");
  const runtime = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
import { runOwnedCommand } from ${JSON.stringify(new URL("../../../../packages/runtime/src/commands/process-runner.ts", import.meta.url).href)};
void runOwnedCommand({
  executable: ${JSON.stringify(realpathSync("/bin/sh"))},
  argv: ["-c", "echo $$ > " + ${JSON.stringify(JSON.stringify(pidFile))} + "; exec sleep 600"],
  cwd: ${JSON.stringify(root)},
  env: {},
  deadlineMs: 2147483647,
  maxStdoutBytes: 0,
  maxStderrBytes: 1024,
  registry: ${JSON.stringify(directory)},
});
setInterval(() => {}, 1000);
`,
    ],
    { stdio: "ignore" },
  );
  const impostor = leader();
  try {
    await vi.waitFor(() => expect(read(pidFile)).toBeGreaterThan(0), { timeout: 10_000 });
    const job = read(pidFile);
    // The runtime lists the job only after spawning it, so the job can write its pid file first.
    await vi.waitFor(() => expect(existsSync(join(directory, String(job)))).toBe(true), {
      timeout: 5000,
    });
    runtime.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(runtime.pid ?? 0)).toBe(false), { timeout: 5000 });
    expect(alive(job)).toBe(true); // nothing watches the runtime: the job outlives it
    // A record whose pid now belongs to an unrelated program names a start time it does not have.
    writeFileSync(join(directory, String(impostor)), `${runtime.pid}\nMon Jan  1 00:00:00 2001`);
    expect(await reapStaleSessions(directory)).toBe(1);
    await vi.waitFor(() => expect(alive(job)).toBe(false), { timeout: 5000 });
    expect(alive(impostor)).toBe(true);
  } finally {
    for (const pid of [impostor, runtime.pid ?? 0]) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already reaped.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
