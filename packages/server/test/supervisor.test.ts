import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RpcExtensionUIRequest, RpcResponse } from "@synthryn/sypi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcProcessInstance } from "../src/rpc-process.ts";
import { ServerSupervisor } from "../src/supervisor.ts";
import type { InstanceRecord } from "../src/types.ts";

// vi.mock calls are hoisted above these imports by vitest, so `supervisor.ts`
// picks up the fakes below instead of spawning a real child / calling Radius.
const { createRpcProcessInstance } = vi.hoisted(() => ({
  createRpcProcessInstance: vi.fn<() => RpcProcessInstance>(),
}));

vi.mock("../src/rpc-process.ts", () => ({ createRpcProcessInstance }));
vi.mock("../src/radius.ts", () => ({
  radiusPresence: {
    registerPi: vi.fn<(instance: InstanceRecord) => Promise<InstanceRecord>>(
      async (instance) => instance,
    ),
    disconnectPi: vi.fn<() => Promise<void>>(async () => {}),
    setCoordinator: vi.fn<() => void>(),
  },
}));

/** Stands in for `RpcProcessInstance` without spawning a real child: exposes
 *  the same surface `ServerSupervisor` calls, plus `emitUiRequest` so a test
 *  can simulate the child pushing an `extension_ui_request` line. */
class FakeRpcProcess {
  private uiHandler: ((request: RpcExtensionUIRequest) => void) | undefined;

  setUiRequestHandler(handler?: (request: RpcExtensionUIRequest) => void): void {
    this.uiHandler = handler;
  }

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

  emitUiRequest(request: RpcExtensionUIRequest): void {
    this.uiHandler?.(request);
  }
}

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];

function useTempServerDir(): void {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-supervisor-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = directory;
}

let fakes: FakeRpcProcess[];

beforeEach(() => {
  useTempServerDir();
  fakes = [];
  createRpcProcessInstance.mockImplementation(() => {
    const fake = new FakeRpcProcess();
    fakes.push(fake);
    return fake as unknown as RpcProcessInstance;
  });
});

afterEach(() => {
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
  vi.clearAllMocks();
});

describe("ServerSupervisor.openRpcStream ui request fan-out", () => {
  it("delivers extension_ui_request to every attached stream, not just the latest", async () => {
    const supervisor = new ServerSupervisor();
    const record = await supervisor.spawnInstance({ cwd: "/tmp/instance-a" });
    const fake = fakes[0];
    if (!fake) throw new Error("expected a fake rpc process");

    const firstReceived: RpcExtensionUIRequest[] = [];
    const secondReceived: RpcExtensionUIRequest[] = [];
    const first = supervisor.openRpcStream(
      record.id,
      () => {},
      (request) => firstReceived.push(request),
    );
    const second = supervisor.openRpcStream(
      record.id,
      () => {},
      (request) => secondReceived.push(request),
    );
    expect(first).toBeDefined();
    expect(second).toBeDefined();

    const request: RpcExtensionUIRequest = {
      type: "extension_ui_request",
      id: "req-1",
      method: "confirm",
      title: "proceed?",
      message: "allow this action",
    };
    fake.emitUiRequest(request);

    // A single `onUiRequest` slot would let a second `openRpcStream` overwrite
    // the first, so only the most recently attached stream would see this
    // event and the first would silently stop receiving them.
    expect(firstReceived).toEqual([request]);
    expect(secondReceived).toEqual([request]);
  });

  it("closing one stream stops only its own handler, leaving the other attached", async () => {
    const supervisor = new ServerSupervisor();
    const record = await supervisor.spawnInstance({ cwd: "/tmp/instance-b" });
    const fake = fakes[0];
    if (!fake) throw new Error("expected a fake rpc process");

    const firstReceived: RpcExtensionUIRequest[] = [];
    const secondReceived: RpcExtensionUIRequest[] = [];
    const first = supervisor.openRpcStream(
      record.id,
      () => {},
      (request) => firstReceived.push(request),
    );
    const second = supervisor.openRpcStream(
      record.id,
      () => {},
      (request) => secondReceived.push(request),
    );
    first?.close();

    const request: RpcExtensionUIRequest = {
      type: "extension_ui_request",
      id: "req-2",
      method: "confirm",
      title: "proceed?",
      message: "allow this action",
    };
    fake.emitUiRequest(request);

    expect(firstReceived).toEqual([]);
    expect(secondReceived).toEqual([request]);
    second?.close();
  });
});
