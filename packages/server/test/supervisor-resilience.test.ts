import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcResponse } from "@synthryn/sypi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcProcessInstance } from "../src/rpc-process.ts";
import type * as StorageModule from "../src/storage.ts";
import { loadInstances, saveInstances } from "../src/storage.ts";
import { ServerSupervisor } from "../src/supervisor.ts";
import type { InstanceRecord } from "../src/types.ts";

// vi.mock calls are hoisted above these imports, so `supervisor.ts` picks up
// the fakes below instead of spawning a real child or calling Radius.
const { createRpcProcessInstance, radiusControl, storageControl } = vi.hoisted(() => ({
  createRpcProcessInstance: vi.fn<() => RpcProcessInstance>(),
  radiusControl: { disconnectError: undefined as Error | undefined },
  storageControl: { upsertError: undefined as Error | undefined },
}));

vi.mock("../src/rpc-process.ts", () => ({ createRpcProcessInstance }));
vi.mock("../src/radius.ts", () => ({
  radiusPresence: {
    registerPi: vi.fn<(instance: InstanceRecord) => Promise<InstanceRecord>>(
      async (instance) => instance,
    ),
    disconnectPi: vi.fn<() => Promise<void>>(async () => {
      if (radiusControl.disconnectError) throw radiusControl.disconnectError;
    }),
    setCoordinator: vi.fn<() => void>(),
  },
}));
vi.mock("../src/storage.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof StorageModule>();
  return {
    ...actual,
    upsertInstance: (instance: InstanceRecord) => {
      if (storageControl.upsertError) throw storageControl.upsertError;
      actual.upsertInstance(instance);
    },
  };
});

class FakeRpcProcess {
  setUiRequestHandler(): void {}

  onEvent(): () => void {
    return () => {};
  }

  onExit(): () => void {
    return () => {};
  }

  async send(command: { type: string }): Promise<RpcResponse> {
    return { success: true, command: command.type } as unknown as RpcResponse;
  }

  handleUiResponse(): void {}

  async dispose(): Promise<void> {}
}

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-resilience-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = directory;
  radiusControl.disconnectError = undefined;
  storageControl.upsertError = undefined;
  createRpcProcessInstance.mockImplementation(
    () => new FakeRpcProcess() as unknown as RpcProcessInstance,
  );
});

afterEach(() => {
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
  vi.clearAllMocks();
});

function storedInstance(id: string, status: InstanceRecord["status"]): InstanceRecord {
  return {
    id,
    status,
    cwd: `/tmp/${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    radiusPiId: `pi-${id}`,
  };
}

describe("ServerSupervisor.recoverAfterRestart", () => {
  // Radius is an optional integration. Letting its outage escape aborted boot
  // before the recovered records were written, so the server stayed down for
  // as long as the outage lasted.
  it("boots and persists the recovered records when Radius is unreachable", async () => {
    saveInstances([storedInstance("a", "online"), storedInstance("b", "starting")]);
    radiusControl.disconnectError = new Error("connect ECONNREFUSED radius.pi.dev");

    await expect(new ServerSupervisor().recoverAfterRestart()).resolves.toBeUndefined();

    expect(loadInstances().map((instance) => [instance.id, instance.status])).toEqual([
      ["a", "stopped"],
      ["b", "stopped"],
    ]);
  });

  it("keeps disconnecting the remaining instances after one of them fails", async () => {
    saveInstances([storedInstance("a", "online"), storedInstance("b", "online")]);
    const { radiusPresence } = await import("../src/radius.ts");
    radiusControl.disconnectError = new Error("radius down");

    await new ServerSupervisor().recoverAfterRestart();

    expect(radiusPresence.disconnectPi).toHaveBeenCalledTimes(2);
  });

  it("leaves a status that was not running alone", async () => {
    saveInstances([storedInstance("a", "error")]);

    await new ServerSupervisor().recoverAfterRestart();

    expect(loadInstances()[0]?.status).toBe("error");
  });
});

describe("ServerSupervisor.spawnInstance", () => {
  // Nothing clears an entry whose first write never landed: it would be
  // reported as running and re-registered with Radius for the life of the
  // process, with no stored record behind it.
  it("keeps no live instance when the first persist fails", async () => {
    const supervisor = new ServerSupervisor();
    storageControl.upsertError = new Error("ENOSPC: no space left on device");

    await expect(supervisor.spawnInstance({ cwd: "/tmp/work" })).rejects.toThrow("ENOSPC");

    expect(supervisor.listLiveInstances()).toEqual([]);
    expect(createRpcProcessInstance).not.toHaveBeenCalled();
  });

  it("registers a live instance when the persist succeeds", async () => {
    const supervisor = new ServerSupervisor();

    const record = await supervisor.spawnInstance({ cwd: "/tmp/work" });

    expect(supervisor.listLiveInstances().map((instance) => instance.id)).toEqual([record.id]);
    expect(loadInstances().map((instance) => instance.id)).toEqual([record.id]);
  });
});
