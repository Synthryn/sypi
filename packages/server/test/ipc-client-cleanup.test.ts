import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type * as NodeNet from "node:net";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSocketPath } from "../src/config.ts";
import { sendIpcRequest } from "../src/ipc/client.ts";

// The socket the client opens is internal to `sendIpcRequest`, so it is
// captured here rather than inferred from what the server observes.
const { openedSockets } = vi.hoisted(() => ({ openedSockets: [] as unknown[] }));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeNet>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) => {
      const socket = actual.createConnection(...args);
      openedSockets.push(socket);
      return socket;
    },
  };
});

const previousServerDir = process.env.SYPI_SERVER_DIR;
const tempDirs: string[] = [];
let server: Server | undefined;

/**
 * Answers on its own terms and never closes the connection, the way a server
 * that has stopped reading its socket would. `allowHalfOpen` keeps it from
 * completing the close for a client that only half-closed.
 */
async function startRawServer(reply: string): Promise<void> {
  const socketPath = getSocketPath();
  mkdirSync(dirname(socketPath), { recursive: true });
  server = createServer({ allowHalfOpen: true }, (socket: Socket) => {
    socket.on("error", () => {});
    socket.once("data", () => socket.write(reply));
  });
  await new Promise<void>((resolve) => {
    server?.listen(socketPath, resolve);
  });
}

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-server-client-test-"));
  tempDirs.push(directory);
  process.env.SYPI_SERVER_DIR = join(directory, "server");
  openedSockets.length = 0;
});

afterEach(() => {
  server?.close();
  server = undefined;
  if (previousServerDir === undefined) delete process.env.SYPI_SERVER_DIR;
  else process.env.SYPI_SERVER_DIR = previousServerDir;
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function onlyOpenedSocket(): Socket {
  expect(openedSockets).toHaveLength(1);
  return openedSockets[0] as Socket;
}

describe("sendIpcRequest connection cleanup", () => {
  // `end` only half-closes. Against a server that never closes its own side,
  // the caller's process kept a live handle for a request it had already
  // given up on.
  it("closes the connection when the response cannot be parsed", async () => {
    await startRawServer("not a response\n");

    await expect(sendIpcRequest({ type: "list" })).rejects.toThrow("ipc: response");

    expect(onlyOpenedSocket().destroyed).toBe(true);
  });

  // The 2000ms test timeout is well under REQUEST_TIMEOUT_MS: a blank line
  // used to wedge the client until that 30s timeout fired instead of failing
  // as the protocol error it is, so this bounds the regression rather than
  // merely tolerating it.
  it("rejects promptly instead of waiting out the timeout when the server sends a blank first line", async () => {
    await startRawServer(`\n${JSON.stringify({ type: "list_result", ok: true, instances: [] })}\n`);

    await expect(sendIpcRequest({ type: "list" })).rejects.toThrow("ipc: response");

    expect(onlyOpenedSocket().destroyed).toBe(true);
  }, 2000);

  it("closes the connection after a successful response", async () => {
    await startRawServer(`${JSON.stringify({ type: "list_result", ok: true, instances: [] })}\n`);

    await expect(sendIpcRequest({ type: "list" })).resolves.toEqual({
      type: "list_result",
      ok: true,
      instances: [],
    });

    expect(onlyOpenedSocket().destroyed).toBe(true);
  });

  it("closes the connection when the server hangs up first", async () => {
    const socketPath = getSocketPath();
    mkdirSync(dirname(socketPath), { recursive: true });
    server = createServer((socket: Socket) => {
      socket.on("error", () => {});
      socket.once("data", () => socket.end());
    });
    await new Promise<void>((resolve) => {
      server?.listen(socketPath, resolve);
    });

    await expect(sendIpcRequest({ type: "list" })).rejects.toThrow("closed before a response");

    expect(onlyOpenedSocket().destroyed).toBe(true);
  });
});
