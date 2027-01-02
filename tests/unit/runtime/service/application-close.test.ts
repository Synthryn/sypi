import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type * as WorkerThreads from "node:worker_threads";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type * as CacheWarmer from "../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { object, result } from "../../../helpers/service-provider-rpc.ts";
import { gate } from "../sessions/child-work.fixture.ts";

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
const warmers = vi.hoisted(() => ({ fail: false, closed: 0 }));
vi.mock(
  "../../../../packages/runtime/src/providers/anthropic/cache-warmer.ts",
  async (importOriginal) => {
    const real = await importOriginal<typeof CacheWarmer>();
    return {
      ...real,
      closeAllWarmers: () => {
        warmers.closed++;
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

async function start(
  fetcher: typeof fetch = async () => {
    throw new Error("No transport expected");
  },
) {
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
      fetcher,
    },
  });
  return { application, stateDirectory, workspaceDirectory };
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

it("a second close() releases the socket a request still running kept, and repeats nothing else", async () => {
  const model = gate<void>();
  let asked = 0;
  const { application, stateDirectory, workspaceDirectory } = await start(async () => {
    asked++;
    await model.promise;
    throw new Error("the model is gone");
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const opened = object(
    result(
      parseRpcEnvelope(await client.sendFrame(encodeRpcRequest("client.runtime.open", "open", {}))),
    ),
  );
  const sessionId = object(opened["session"])["id"] ?? null;
  const question = { sessionId, askId: "side", question: "Why?" };
  const answer = client
    .sendFrame(encodeRpcRequest("client.side.ask", "side", question))
    .catch(() => undefined);
  await eventually(() => expect(asked).toBe(1));
  warmers.closed = 0;
  await expect(application.close()).rejects.toThrow("could not cleanly close the runtime");
  expect(existsSync(application.socketPath)).toBe(true);
  model.resolve();
  await answer;
  await application.close();
  expect(existsSync(application.socketPath)).toBe(false);
  expect(Object.values(application.credentialPaths).filter((path) => existsSync(path))).toEqual([]);
  expect(warmers.closed).toBe(1);
  await client.close();
  // The state folder is free for the next runtime.
  const next = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  await next.close();
});
