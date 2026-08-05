import { createConnection } from "node:net";
import { getSocketPath } from "../config.ts";
import {
  encodeMessage,
  parseResponseLine,
  type ServerRequest,
  type ServerResponse,
} from "./protocol.ts";

const REQUEST_TIMEOUT_MS = 30_000;

export async function sendIpcRequest(request: ServerRequest): Promise<ServerResponse> {
  const socketPath = getSocketPath();

  return new Promise<ServerResponse>((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    let settled = false;

    // `end` only half-closes: the socket stays readable until the peer closes
    // too, so a server that stops answering leaves the caller's process with a
    // live handle it can never settle. Nothing is owed to a settled request.
    const cleanup = () => {
      socket.removeAllListeners();
      socket.setTimeout(0);
      socket.destroy();
    };

    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
      cleanup();
    };

    socket.setTimeout(REQUEST_TIMEOUT_MS, () => {
      fail(new Error(`IPC request timed out after ${REQUEST_TIMEOUT_MS}ms: ${socketPath}`));
    });

    socket.on("connect", () => {
      socket.write(encodeMessage(request));
    });

    socket.on("data", (chunk: Buffer | string) => {
      buffer += chunk.toString();
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      const line = buffer.slice(0, newlineIndex).trim();
      if (!line) {
        return;
      }

      const parsed = parseResponseLine(line);
      if (!parsed.ok) {
        fail(new Error(parsed.error));
        return;
      }
      settled = true;
      cleanup();
      resolve(parsed.response);
    });

    socket.on("error", fail);

    socket.on("end", () => {
      fail(new Error(`Server socket closed before a response was received: ${socketPath}`));
    });
  });
}
