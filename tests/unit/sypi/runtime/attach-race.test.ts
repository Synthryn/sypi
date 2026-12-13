import { fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ChildProcessModule from "node:child_process";
import type * as PrivateFiles from "../../../../packages/runtime/src/storage/private-files.ts";
import { runtimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  attachOrStartRuntime,
  beginEarlyLaunch,
  cancelEarlyLaunch,
  takeEarlyLaunch,
} from "../../../../apps/sypi/src/runtime/attach.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";

// Two launchers for different workspaces on one state directory: the runtime one of them started
// must survive the other until its own window is on it. Real forks; afterEach ends them.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

// The seam between a launcher's first look and its taking the launch lease.
const beforeLease = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }));
vi.mock("../../../../packages/runtime/src/storage/private-files.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PrivateFiles>();
  return {
    ...actual,
    acquirePrivateFileLock: (...args: Parameters<typeof actual.acquirePrivateFileLock>) => {
      const run = beforeLease.run;
      beforeLease.run = undefined;
      run?.();
      return actual.acquirePrivateFileLock(...args);
    },
  };
});

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
let root: string;
let state: string;
let first: string;
let second: string;

beforeEach(() => {
  vi.mocked(fork).mockClear();
  beforeLease.run = undefined;
  root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-attach-race-")));
  state = join(root, "state");
  first = join(root, "first");
  second = join(root, "second");
  for (const directory of [state, first, second]) mkdirSync(directory, { mode: 0o700 });
});

afterEach(async () => {
  cancelEarlyLaunch();
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") result.value.kill("SIGTERM");
  await vi.waitFor(
    () => {
      if (existsSync(join(state, "runtime-user.token"))) throw new Error("runtime still running");
    },
    { timeout: 10_000, interval: 50 },
  );
  rmSync(root, { recursive: true, force: true });
});

const endpoint = () => ({
  socketPath: join(state, "runtime.sock"),
  userCredentialPath: join(state, "runtime-user.token"),
});
const serving = (workspace: string) => [
  "--state-directory",
  state,
  "--workspace",
  workspace,
  "--idle-timeout-ms",
  "60000",
];
const early = () => ["--state-directory", state, "--workspace", first];
const lock = () => join(state, "runtime-launch.lock");
const justStarted = () =>
  new RegExp(`was just started for ${first}; choose another --state-directory`, "u");

/** A promise the test opens by hand, to hold a launcher between steps. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("a launcher for another workspace", () => {
  it("another workspace's launcher cannot retire a runtime before its launcher's window is on it", async () => {
    const entered = gate();
    const hold = gate();
    const own = attachOrStartRuntime(state, first, serving(first), RUNTIME, async (ready) => {
      entered.open();
      await hold.opened;
      return connectPrivateLocalService({
        socketPath: ready.socketPath,
        credentialPath: ready.userCredentialPath,
      });
    });
    await entered.opened;
    await expect(
      attachOrStartRuntime(state, second, serving(second), RUNTIME),
    ).rejects.toThrowError(justStarted());
    expect(runtimeWorkspace(state)).toBe(first);
    hold.open();
    const connection = await own;
    try {
      expect(runtimeWorkspace(state)).toBe(first);
      expect(vi.mocked(fork)).toHaveBeenCalledOnce();
    } finally {
      await connection.close();
    }
  });

  it("refuses a runtime that came up for another workspace between its first look and its lease", async () => {
    const connection = await attachOrStartRuntime(state, first, serving(first), RUNTIME, (ready) =>
      connectPrivateLocalService({
        socketPath: ready.socketPath,
        credentialPath: ready.userCredentialPath,
      }),
    );
    // Hidden from the first look, back in place by the time the lease is taken.
    const shown = [join(state, "runtime.sock"), join(state, "runtime.sock.lock")];
    for (const path of shown) renameSync(path, `${path}.hidden`);
    beforeLease.run = () => {
      for (const path of shown) renameSync(`${path}.hidden`, path);
    };
    try {
      await expect(
        attachOrStartRuntime(state, second, serving(second), RUNTIME),
      ).rejects.toThrowError(justStarted());
      expect(beforeLease.run).toBeUndefined();
      expect(runtimeWorkspace(state)).toBe(first);
      expect(vi.mocked(fork)).toHaveBeenCalledOnce();
    } finally {
      await connection.close();
    }
  });

  it("a runtime whose launcher's window has come and gone is replaced for another workspace", async () => {
    await attachOrStartRuntime(state, first, serving(first), RUNTIME, async (ready) => {
      const connection = await connectPrivateLocalService({
        socketPath: ready.socketPath,
        credentialPath: ready.userCredentialPath,
      });
      await connection.close();
    });
    await expect(attachOrStartRuntime(state, second, serving(second), RUNTIME)).resolves.toEqual(
      endpoint(),
    );
    expect(runtimeWorkspace(state)).toBe(second);
    expect(vi.mocked(fork)).toHaveBeenCalledTimes(2);
  });

  it("leaves an early launch's lease held until its claimer's window is on the runtime", async () => {
    beginEarlyLaunch(state, first, early(), RUNTIME);
    const entered = gate();
    const hold = gate();
    const claimed = takeEarlyLaunch(state, first, early(), async (ready) => {
      entered.open();
      await hold.opened;
      return ready;
    });
    await entered.opened;
    const other = ["--state-directory", state, "--workspace", second];
    await expect(attachOrStartRuntime(state, second, other, RUNTIME)).rejects.toThrowError(
      justStarted(),
    );
    expect(existsSync(lock())).toBe(true);
    hold.open();
    await expect(claimed).resolves.toEqual(endpoint());
    expect(existsSync(lock())).toBe(false);
    expect(runtimeWorkspace(state)).toBe(first);
    expect(vi.mocked(fork)).toHaveBeenCalledOnce();
  });
});
