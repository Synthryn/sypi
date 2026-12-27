import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type * as WorkerThreads from "node:worker_threads";
import type * as CacheWarmer from "../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts";

// Every worker thread the runtime starts, so the test can see whether one outlives close().
const workers = vi.hoisted(() => [] as WorkerThreads.Worker[]);
vi.mock("node:worker_threads", async (importOriginal) => {
  const real = await importOriginal<typeof WorkerThreads>();
  class Worker extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      super(...args);
      workers.push(this);
    }
  }
  return { ...real, default: { ...real, Worker }, Worker };
});
const warmers = vi.hoisted(() => ({ fail: false }));
vi.mock(
  "../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts",
  async (importOriginal) => {
    const real = await importOriginal<typeof CacheWarmer>();
    return {
      ...real,
      closeAllWarmers: () => {
        if (warmers.fail) throw new Error("warmers would not stop");
        real.closeAllWarmers();
      },
    };
  },
);

const { startPrivateRuntimeApplication } =
  await import("../../../../packages/runtime/src/service/application.ts");

const roots: string[] = [];
afterEach(() => {
  warmers.fail = false;
  workers.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function start() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-app-close-"));
  roots.push(root);
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
    provider: {
      label: "Fixture",
      credentialReference: "selected-account",
      modelReference: "selected-model",
      selection: { accountId: "fixture", apiKey: "synthetic-close-secret", model: "fixture-model" },
      fetcher: async () => {
        throw new Error("No transport expected");
      },
    },
  });
  return { application, stateDirectory };
}

/** A worker that has exited reports threadId -1; a live one would hold the process open. */
const liveWorkers = () => workers.filter((worker) => worker.threadId !== -1);

// Windows does not let an open database be removed, so this cannot happen there; the test below
// shows close() stopping the worker on Windows.
it.skipIf(process.platform === "win32")(
  "closes cleanly and stops its journal worker when its state folder was removed",
  async () => {
    const { application, stateDirectory } = await start();
    expect(liveWorkers().length).toBeGreaterThan(0);
    rmSync(stateDirectory, { recursive: true, force: true });
    await expect(application.close()).resolves.toBeUndefined();
    expect(liveWorkers()).toEqual([]);
  },
);

it("still stops its journal worker when a teardown step fails, and reports that failure", async () => {
  const { application } = await start();
  warmers.fail = true;
  const closed = await application.close().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(closed).toBeInstanceOf(AggregateError);
  expect((closed as AggregateError).errors.map(String)).toEqual(["Error: warmers would not stop"]);
  expect(liveWorkers()).toEqual([]);
});
