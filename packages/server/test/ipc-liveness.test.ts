import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type * as NodeNet from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSocketPath } from "../src/config.ts";
import type { ErrorResponse } from "../src/ipc/protocol.ts";
import { type IpcRequestHandler, startIpcServer } from "../src/ipc/server.ts";

// The liveness probe connects to the path it is deciding about, so the only
// way to hold that connect undecided is to stand in for the socket itself.
const { connectionControl } = vi.hoisted(() => ({
  connectionControl: { create: undefined as (() => unknown) | undefined },
}));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeNet>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) =>
      connectionControl.create ? connectionControl.create() : actual.createConnection(...args),
  };
});

/** A connect that has neither completed nor been refused. */
class UndecidedSocket extends EventEmitter {
  private timeoutHandler: (() => void) | undefined;

  setTimeout(_delayMs: number, handler: () => void): this {
    this.timeoutHandler = handler;
    return this;
  }

  destroy(): this {
    return this;
  }

  fireTimeout(): void {
    this.timeoutHandler?.();
  }

  fireError(code: string): void {
    this.emit("error", Object.assign(new Error(code), { code }));
  }
}

const rejectRequest = (): ErrorResponse => ({ type: "error", ok: false, error: "test stub" });

/** A plain function cannot satisfy the overloaded call signature on its own. */
function stubHandler(): IpcRequestHandler {
  return Object.assign(rejectRequest, { openRpcStream: () => undefined }) as IpcRequestHandler;
}

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];
const servers: Server[] = [];

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-liveness-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = join(directory, "server");
  connectionControl.create = undefined;
});

afterEach(() => {
  while (servers.length > 0) servers.pop()?.close();
  connectionControl.create = undefined;
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function claimSocketPath(): string {
  const socketPath = getSocketPath();
  mkdirSync(dirname(socketPath), { recursive: true });
  writeFileSync(socketPath, "");
  return socketPath;
}

describe("stale socket removal", () => {
  // Reading an undecided probe as "stale" removes the live server's socket:
  // the running server keeps its connections while every new client reaches
  // the second server, and neither knows about the other's instances.
  it("refuses to start when the probe cannot decide who owns the socket", async () => {
    const socketPath = claimSocketPath();
    let probe: UndecidedSocket | undefined;
    connectionControl.create = () => {
      probe = new UndecidedSocket();
      return probe;
    };

    const starting = startIpcServer(stubHandler());
    expect(probe).toBeDefined();
    probe?.fireTimeout();

    await expect(starting).rejects.toThrow(/cannot determine whether a server already owns/);
    expect(existsSync(socketPath)).toBe(true);
  });

  it("refuses to start when a live server already owns the socket", async () => {
    const socketPath = getSocketPath();
    const running = await startIpcServer(stubHandler());
    servers.push(running);

    await expect(startIpcServer(stubHandler())).rejects.toThrow("server is already running");
    expect(existsSync(socketPath)).toBe(true);
  });

  it("removes a socket whose owner is gone and starts", async () => {
    const socketPath = claimSocketPath();
    connectionControl.create = () => {
      const probe = new UndecidedSocket();
      queueMicrotask(() => probe.fireError("ECONNREFUSED"));
      return probe;
    };

    const started = await startIpcServer(stubHandler());
    servers.push(started);

    expect(existsSync(socketPath)).toBe(true);
    expect(started.listening).toBe(true);
  });

  it("reports a probe error that decides nothing", async () => {
    claimSocketPath();
    connectionControl.create = () => {
      const probe = new UndecidedSocket();
      queueMicrotask(() => probe.fireError("EACCES"));
      return probe;
    };

    await expect(startIpcServer(stubHandler())).rejects.toThrow("EACCES");
  });
});
