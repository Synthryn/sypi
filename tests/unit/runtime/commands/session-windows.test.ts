import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setCommandHost } from "../../../../packages/runtime/src/commands/command-platform.ts";
import {
  runOwnedCommand,
  startOwnedSession,
} from "../../../../packages/runtime/src/commands/process-runner.ts";
import { setProcessJobs } from "../../../../packages/runtime/src/commands/windows-job.ts";

// On Windows a process starts only after the job helper is up, which its caller does not wait for.
let ready: () => void;
beforeEach(() => {
  setCommandHost({ platform: "win32", env: { SystemRoot: "C:\\Windows" } });
  const up = new Promise<void>((resolve) => (ready = resolve));
  setProcessJobs({
    ready: () => up,
    // The job here is the anchor alone: the program it starts has ended by the time it is killed.
    add: async (pid) => ({
      count: async () => 0,
      kill: async () => void process.kill(pid, "SIGKILL"),
      close: () => {},
    }),
  });
});
afterEach(() => {
  setCommandHost();
  setProcessJobs();
});

const input = {
  executable: process.execPath,
  argv: ["-e", "process.stdin.pipe(process.stdout)"],
  cwd: realpathSync(tmpdir()),
  env: {},
  deadlineMs: 20_000,
  maxStdoutBytes: 100,
  maxStderrBytes: 1000,
};
const session = () =>
  startOwnedSession({
    ...input,
    signal: new AbortController().signal,
    maxPendingStdinBytes: 100,
    onStdout: () => {},
  });

it("delivers what a session is sent before its process exists", async () => {
  const owned = session();
  const written = owned.write(Buffer.from("hello"));
  owned.closeInput();
  ready();
  await written;
  expect((await owned.completed).stdout.toString()).toBe("hello");
});

it("delivers what a command's stdin is sent before its process exists", async () => {
  let send: ((text: string) => void) | undefined;
  const done = runOwnedCommand({
    ...input,
    onStdin(write, end) {
      send = (text) => {
        write(text);
        end();
      };
    },
  });
  if (!send) throw new Error("no stdin was handed over");
  send("hello");
  ready();
  expect((await done).stdout.toString()).toBe("hello");
});

it("starts nothing for a session stopped while the helper comes up", async () => {
  const owned = session();
  const written = owned.write(Buffer.from("x")).catch(String);
  const stopped = owned.stop();
  ready();
  expect(await stopped).toMatchObject({
    status: "cancelled",
    cleanup: { status: "not_started" },
  });
  expect(await written).toContain("stdin closed");
});
