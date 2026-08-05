import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import type {
  AgentSessionEvent,
  RpcExtensionUIRequest,
  RpcResponse,
} from "@synthryn/sypi-coding-agent";
import { getSocketPath } from "../config.ts";
import {
  type ErrorResponse,
  encodeMessage,
  type ListRequest,
  type ListResponse,
  parseRequestLine,
  parseRpcStreamLine,
  type RpcBridgeResponse,
  type RpcReadyResponse,
  type RpcRequest,
  type RpcStreamRequest,
  type ServerRequest,
  type ServerResponse,
  type SpawnRequest,
  type SpawnResponse,
  type StatusRequest,
  type StatusResponse,
  type StopRequest,
  type StopResponse,
} from "./protocol.ts";

export interface IpcRequestHandler {
  (request: SpawnRequest): Promise<SpawnResponse | ErrorResponse> | SpawnResponse | ErrorResponse;
  (request: ListRequest): Promise<ListResponse | ErrorResponse> | ListResponse | ErrorResponse;
  (request: StopRequest): Promise<StopResponse | ErrorResponse> | StopResponse | ErrorResponse;
  (
    request: StatusRequest,
  ): Promise<StatusResponse | ErrorResponse> | StatusResponse | ErrorResponse;
  (
    request: RpcRequest,
  ): Promise<RpcBridgeResponse | ErrorResponse> | RpcBridgeResponse | ErrorResponse;
  (
    request: RpcStreamRequest,
  ): Promise<RpcReadyResponse | ErrorResponse> | RpcReadyResponse | ErrorResponse;
  (request: ServerRequest): Promise<ServerResponse> | ServerResponse;
  openRpcStream(
    instanceId: string,
    onResponse: (response: RpcResponse) => void,
    onSessionEvent: (event: AgentSessionEvent) => void,
    onUiRequest: (request: RpcExtensionUIRequest) => void,
  ):
    | {
        handleRequest(
          request: RpcRequest["command"] | { type: "extension_ui_response" },
        ): Promise<void>;
        close(): void;
      }
    | undefined;
}

export async function startIpcServer(handler: IpcRequestHandler): Promise<Server> {
  const socketPath = getSocketPath();
  await removeStaleSocketIfNeeded(socketPath);

  const server = createServer((socket) => {
    let buffer = "";

    // A client that disappears mid-exchange fails the server's in-flight write
    // with EPIPE. An `error` event with no listener is thrown as an
    // uncaughtException, which the serve() handler turns into a shutdown, so
    // one client crashing would stop every instance this server supervises.
    socket.on("error", () => {
      socket.destroy();
    });

    socket.on("data", async (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) {
        return;
      }

      try {
        const parsedRequest = parseRequestLine(line);
        if (!parsedRequest.ok) {
          socket.end(encodeMessage({ type: "error", ok: false, error: parsedRequest.error }));
          return;
        }

        const request = parsedRequest.request;
        if (request.type === "rpc_stream") {
          const response = await handler(request);
          if (!response.ok || response.type !== "rpc_ready" || !response.instance) {
            socket.end(encodeMessage(response));
            return;
          }

          socket.removeAllListeners("data");
          const rpcStream = handler.openRpcStream(
            request.instanceId,
            (rpcResponse) => {
              socket.write(encodeMessage(rpcResponse));
            },
            (event) => {
              socket.write(encodeMessage(event));
            },
            (uiRequest) => {
              socket.write(encodeMessage(uiRequest));
            },
          );
          if (!rpcStream) {
            socket.end(
              encodeMessage({
                type: "error",
                ok: false,
                error: `Unknown instance: ${request.instanceId}`,
              }),
            );
            return;
          }

          socket.write(encodeMessage(response));
          let rpcRequestQueue = Promise.resolve();
          const drainRpcFrames = (): void => {
            for (;;) {
              const rpcNewlineIndex = buffer.indexOf("\n");
              if (rpcNewlineIndex === -1) {
                break;
              }
              const rpcLine = buffer.slice(0, rpcNewlineIndex).trim();
              buffer = buffer.slice(rpcNewlineIndex + 1);
              if (!rpcLine) {
                continue;
              }
              rpcRequestQueue = rpcRequestQueue
                .then(async () => {
                  const parsedFrame = parseRpcStreamLine(rpcLine);
                  if (!parsedFrame.ok) {
                    socket.write(
                      encodeMessage({ type: "error", ok: false, error: parsedFrame.error }),
                    );
                    return undefined;
                  }
                  try {
                    await rpcStream.handleRequest(parsedFrame.message);
                  } catch (rpcError: unknown) {
                    socket.write(
                      encodeMessage({
                        type: "error",
                        ok: false,
                        error: sanitizeWireError(rpcError),
                      }),
                    );
                  }
                  return undefined;
                })
                .catch((rpcError: Error) => {
                  socket.write(
                    encodeMessage({
                      type: "error",
                      ok: false,
                      error: sanitizeWireError(rpcError),
                    }),
                  );
                });
            }
          };
          socket.on("data", (rpcChunk: Buffer | string) => {
            buffer += rpcChunk.toString();
            drainRpcFrames();
          });
          // The handshake and the frames that follow it can arrive in one
          // chunk. Those bytes are already buffered, and no further `data`
          // event is owed for them, so they are drained once here.
          drainRpcFrames();
          socket.once("close", () => rpcStream.close());
          return;
        }

        const response = await handler(request);
        socket.end(encodeMessage(response));
      } catch (error: unknown) {
        const response: ErrorResponse = {
          type: "error",
          ok: false,
          error: sanitizeWireError(error),
        };
        socket.end(encodeMessage(response));
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  chmodSync(socketPath, 0o700);

  return server;
}

const SOCKET_LIVENESS_TIMEOUT_MS = 2_000;

// Error messages from handlers cross the wire in newline-delimited JSON; strip
// control characters and cap length so a hostile message cannot corrupt framing.
const MAX_WIRE_ERROR_LENGTH = 1_000;

function sanitizeWireError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  let sanitized = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    sanitized += code < 0x20 || code === 0x7f ? " " : char;
  }
  return sanitized.slice(0, MAX_WIRE_ERROR_LENGTH);
}

async function removeStaleSocketIfNeeded(socketPath: string): Promise<void> {
  if (!existsSync(socketPath)) {
    return;
  }

  const isLive = await isSocketLive(socketPath);
  if (isLive) {
    throw new Error(`server is already running: ${socketPath}`);
  }

  unlinkSync(socketPath);
}

/** Connect errors that prove nothing is listening on the path. */
const DEAD_SOCKET_ERROR_CODES = new Set(["ECONNREFUSED", "ENOENT", "EPIPE", "ECONNRESET"]);

async function isSocketLive(socketPath: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const socket = createConnection(socketPath);
    let settled = false;

    const finish = (settle: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      settle();
    };

    // A connect that neither completes nor is refused proves nothing about who
    // owns the path. Reading that as "stale" would unlink a live server's
    // socket and leave clients split across two servers, so an undecided probe
    // fails closed and the caller refuses to start.
    socket.setTimeout(SOCKET_LIVENESS_TIMEOUT_MS, () =>
      finish(() =>
        reject(
          new Error(
            `cannot determine whether a server already owns ${socketPath}: connect did not settle within ${SOCKET_LIVENESS_TIMEOUT_MS}ms`,
          ),
        ),
      ),
    );

    socket.on("connect", () => finish(() => resolve(true)));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      finish(() => {
        if (error.code !== undefined && DEAD_SOCKET_ERROR_CODES.has(error.code)) {
          resolve(false);
          return;
        }
        reject(error);
      });
    });
  });
}
