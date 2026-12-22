import { spawn, type ChildProcess } from "node:child_process";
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
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { sessionRegistryDirectory } from "../../../packages/runtime/src/commands/session-registry.ts";

const mainPath = fileURLToPath(new URL("../../../packages/runtime/src/main.ts", import.meta.url));
const runnerUrl = new URL(
  "../../../packages/runtime/src/commands/process-runner.ts",
  import.meta.url,
).href;
// Longer than the runtime's 15 s shutdown grace, so exceeding it fails the test.
const EXIT_BUDGET_MS = 20_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Starts a runtime whose startup never finishes (its first token-file open hangs) after a
 * stand-in plugin host is running under it. The runtime has no socket and never reports ready.
 */
async function endStalledRuntime(end: (child: ChildProcess) => void) {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-startup-signal-")));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace);
  const hostPidFile = join(root, "host.pid");
  const preload = join(root, "preload.mjs");
  writeFileSync(
    preload,
    `
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { startOwnedSession } from ${JSON.stringify(runnerUrl)};
startOwnedSession({
  executable: process.execPath,
  argv: ["-e", "require('node:fs').writeFileSync(" + ${JSON.stringify(JSON.stringify(hostPidFile))} + ", String(process.pid)); setInterval(() => {}, 1000)"],
  cwd: ${JSON.stringify(root)},
  env: {},
  deadlineMs: 2147483647,
  maxStdoutBytes: 0,
  maxStderrBytes: 1024,
  maxPendingStdinBytes: 1024,
  registry: ${JSON.stringify(sessionRegistryDirectory(root))},
});
const open = fsp.open;
fsp.open = (path, ...rest) =>
  String(path).endsWith("runtime-user.token") ? new Promise(() => {}) : open(path, ...rest);
syncBuiltinESMExports();
`,
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      preload,
      "--experimental-strip-types",
      mainPath,
      "--state-directory",
      state,
      "--workspace",
      workspace,
      "--fixture-provider",
    ],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  try {
    // The file exists before its content: wait for the pid in it.
    await vi.waitFor(() => expect(Number(readFileSync(hostPidFile, "utf8"))).toBeGreaterThan(0), {
      timeout: 15_000,
    });
    const host = Number(readFileSync(hostPidFile, "utf8"));
    // Startup is stuck by construction: the preload never lets the token open return.
    expect([alive(host), child.exitCode, existsSync(join(state, "runtime.sock"))]).toEqual([
      true,
      null,
      false,
    ]);
    end(child);
    const result = await Promise.race([
      exited.then(() => "exited"),
      new Promise<"timeout">((resolve) => setTimeout(resolve, EXIT_BUDGET_MS, "timeout")),
    ]);
    let hostGone = false;
    try {
      await vi.waitFor(() => expect(alive(host)).toBe(false), { timeout: 5000 });
      hostGone = true;
    } catch {
      // Reported through the result.
    }
    return { result, hostGone };
  } finally {
    child.kill("SIGKILL");
    const host = Number(existsSync(hostPidFile) && readFileSync(hostPidFile, "utf8"));
    if (host > 0 && alive(host)) process.kill(host, "SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
}

const ENDED = { result: "exited", hostGone: true };

it.concurrent("a runtime signalled before it is ready exits and takes its plugin host with it", async () => {
  expect(await endStalledRuntime((child) => child.kill("SIGTERM"))).toEqual(ENDED);
}, 60_000);

it.concurrent("a runtime whose launching client vanishes before it is ready exits and takes its plugin host with it", async () => {
  expect(await endStalledRuntime((child) => child.disconnect())).toEqual(ENDED);
}, 60_000);
