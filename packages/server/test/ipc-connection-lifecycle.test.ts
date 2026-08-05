import { mkdtempSync, rmSync } from "node:fs";
import { createConnection, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getSocketPath } from "../src/config.ts";
import {
  encodeMessage,
  type InstanceSummary,
  type ListResponse,
  type RpcClientMessage,
  type RpcReadyResponse,
  type ServerRequest,
} from "../src/ipc/protocol.ts";
import { type IpcRequestHandler, startIpcServer } from "../src/ipc/server.ts";

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];
let server: Server | undefined;

function useTempServerDir(): void {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-connection-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = join(directory, "server");
}

afterEach(() => {
  server?.close();
  server = undefined;
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

const instanceSummary: InstanceSummary = { id: "i1", status: "online", cwd: "/tmp/work" };

/** A plain function cannot satisfy the overloaded call signature on its own. */
function asHandler(
  respond: (request: ServerRequest) => unknown,
  openRpcStream: IpcRequestHandler["openRpcStream"] = () => undefined,
): IpcRequestHandler {
  return Object.assign(respond, { openRpcStream }) as unknown as IpcRequestHandler;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitFor(condition: () => boolean, budgetMs = 1_000): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!condition() && Date.now() < deadline) {
    await delay(10);
  }
}

describe("accepted socket lifetime", () => {
  // A response large enough to still be queued when the client disappears: the
  // failing write is what raises the socket error this test is about.
  function largeListResponse(): ListResponse {
    const cwd = "/tmp/".padEnd(128 * 1024, "w");
    return {
      type: "list_result",
      ok: true,
      instances: Array.from({ length: 64 }, (_unused, index) => ({
        ...instanceSummary,
        id: `i${index}`,
        cwd,
      })),
    };
  }

  // Without an `error` listener on the accepted socket, the failed write is
  // thrown as an uncaughtException, and serve()'s handler for that shuts the
  // server down — one client crashing would stop every supervised instance.
  it("survives a client that vanishes while its response is still in flight", async () => {
    useTempServerDir();
    const uncaught: unknown[] = [];
    const capture = (error: unknown): void => {
      uncaught.push(error);
    };
    process.on("uncaughtException", capture);

    try {
      server = await startIpcServer(asHandler(() => largeListResponse()));

      await new Promise<void>((resolve) => {
        const socket = createConnection(getSocketPath(), () => {
          socket.write(encodeMessage({ type: "list" }));
        });
        socket.on("error", () => {});
        socket.once("data", () => {
          socket.destroy();
          resolve();
        });
      });
      await delay(150);

      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", capture);
    }
  });

  it("keeps serving other clients after one of them disconnects abruptly", async () => {
    useTempServerDir();
    server = await startIpcServer(
      asHandler((request) =>
        request.type === "list"
          ? largeListResponse()
          : { type: "status_result", ok: true, instance: instanceSummary },
      ),
    );

    await new Promise<void>((resolve) => {
      const socket = createConnection(getSocketPath(), () => {
        socket.write(encodeMessage({ type: "list" }));
      });
      socket.on("error", () => {});
      socket.once("data", () => {
        socket.destroy();
        resolve();
      });
    });

    const reply = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(getSocketPath(), () => {
        socket.write(encodeMessage({ type: "status", instanceId: "i1" }));
      });
      let buffer = "";
      socket.on("error", reject);
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        if (buffer.includes("\n")) {
          socket.destroy();
          resolve(buffer);
        }
      });
    });

    expect(reply).toContain("status_result");
  });
});

describe("rpc stream handshake", () => {
  function readyHandler(received: RpcClientMessage[]): IpcRequestHandler {
    const ready: RpcReadyResponse = { type: "rpc_ready", ok: true, instance: instanceSummary };
    return asHandler(
      () => ready,
      () => ({
        handleRequest: async (request) => {
          received.push(request as RpcClientMessage);
        },
        close: () => {},
      }),
    );
  }

  // The handshake and the frames behind it can land in one chunk. Those bytes
  // are already buffered, so waiting for another `data` event to drain them
  // stalls a client that is waiting on the reply to the frame it already sent.
  it("handles frames that arrived in the same chunk as the handshake", async () => {
    useTempServerDir();
    const received: RpcClientMessage[] = [];
    server = await startIpcServer(readyHandler(received));

    const socket = createConnection(getSocketPath(), () => {
      socket.write(
        encodeMessage({ type: "rpc_stream", instanceId: "i1" }) +
          encodeMessage({ type: "abort", id: "c1" }),
      );
    });
    socket.on("error", () => {});

    try {
      await waitFor(() => received.length > 0);
      expect(received).toEqual([{ type: "abort", id: "c1" }]);
    } finally {
      socket.destroy();
    }
  });

  it("still handles frames that arrive after the handshake", async () => {
    useTempServerDir();
    const received: RpcClientMessage[] = [];
    server = await startIpcServer(readyHandler(received));

    const socket = createConnection(getSocketPath(), () => {
      socket.write(encodeMessage({ type: "rpc_stream", instanceId: "i1" }));
    });
    socket.on("error", () => {});

    try {
      socket.once("data", () => {
        socket.write(encodeMessage({ type: "abort", id: "c2" }));
      });
      await waitFor(() => received.length > 0);
      expect(received).toEqual([{ type: "abort", id: "c2" }]);
    } finally {
      socket.destroy();
    }
  });
});
