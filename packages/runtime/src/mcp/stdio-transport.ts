import { Buffer } from "node:buffer";
import { parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { OwnedSession, OwnedCommandResult } from "../commands/process-runner.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import { RECEIVE_WINDOW_MS } from "./http-transport-shared.ts";

interface OwnedMcpStdioTransport extends CurrentMcpTransport {
  /** Resolves only after the trusted launcher acquires an approved owned session. */
  readonly ready: Promise<void>;
  /** Includes actual owned-group cleanup; closing the transport alone is not proof. */
  readonly completed: Promise<OwnedCommandResult>;
}

/** The trusted launcher performs command approval before acquiring the session. */
export function openMcpStdioTransport(input: {
  readonly launch: (
    onStdout: (chunk: Buffer) => void,
    signal: AbortSignal,
  ) => Promise<OwnedSession>;
}): OwnedMcpStdioTransport {
  const controller = new AbortController();
  const frames: Uint8Array[] = [];
  const parts: Buffer[] = [];
  let partialBytes = 0;
  let queuedBytes = 0;
  let receivedBytes = 0;
  let receivedFrames = 0;
  let windowStart = performance.now();
  let closed: Error | undefined;
  let receiver: { resolve(frame: Uint8Array): void; reject(error: Error): void } | undefined;
  let session: OwnedSession | undefined;
  let primaryExited = false;
  let shutdownTimer: NodeJS.Timeout | undefined;
  const fail = (error: Error, preserveFrames = false, graceful = false) => {
    if (closed) return;
    closed = error;
    if (!graceful || !session) controller.abort(error);
    parts.length = 0;
    if (!preserveFrames) {
      frames.length = 0;
      queuedBytes = 0;
    }
    partialBytes = 0;
    receiver?.reject(error);
    receiver = undefined;
    if (session) {
      if (graceful) {
        session.closeInput();
        if (!primaryExited)
          shutdownTimer = setTimeout(() => {
            controller.abort(error);
            void session?.stop();
          }, 150);
      } else void session.stop();
    }
  };
  // Owned stdout callbacks are synchronous; retain whole frames without the async stream reader's copies.
  const stdout = (chunk: Buffer) => {
    if (closed) return;
    try {
      const now = performance.now();
      if (now - windowStart >= RECEIVE_WINDOW_MS) {
        windowStart = now;
        receivedBytes = 0;
        receivedFrames = 0;
      }
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_CONTROL_FRAME_BYTES * 64)
        throw new Error("MCP stdio receive allowance exceeded");
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(10, start);
        const fragment = chunk.subarray(start, end < 0 ? chunk.length : end + 1);
        partialBytes += fragment.length;
        if (partialBytes > MAX_CONTROL_FRAME_BYTES)
          throw new Error("MCP stdio frame allowance exceeded");
        if (fragment.length) parts.push(fragment);
        if (end < 0) break;
        const frame = parts.length === 1 ? parts[0] : Buffer.concat(parts, partialBytes);
        if (!frame) throw new Error("MCP stdio frame is unavailable");
        parseRpcEnvelope(frame);
        parts.length = 0;
        partialBytes = 0;
        if (++receivedFrames > 16384) throw new Error("MCP stdio frame count exceeded");
        if (receiver) {
          const pending = receiver;
          receiver = undefined;
          pending.resolve(frame);
        } else {
          if (frames.length >= 256 || queuedBytes + frame.length > MAX_CONTROL_FRAME_BYTES * 8)
            throw new Error("MCP stdio queued output allowance exceeded");
          frames.push(frame);
          queuedBytes += frame.length;
        }
        start = end + 1;
        if (start === chunk.length) break;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      fail(
        new Error(`MCP stdio emitted invalid or excessive protocol output: ${reason}`, {
          cause: error,
        }),
      );
    }
  };
  const launched = (async () => {
    try {
      const owned = await input.launch(stdout, controller.signal);
      session = owned;
      if (closed) void owned.stop();
      return owned;
    } catch (error) {
      fail(error instanceof Error ? error : new Error("MCP stdio launch refused"));
      throw error;
    }
  })();
  // Primary exit cancels the stop fallback, not the separate cleanup proof.
  void (async () => {
    const owned = await launched;
    await owned.exited;
    primaryExited = true;
    clearTimeout(shutdownTimer);
  })().catch(() => {});
  const completed = (async () => {
    const owned = await launched;
    try {
      const result = await owned.completed;
      clearTimeout(shutdownTimer);
      fail(new Error(partialBytes ? "MCP stdio ended inside a frame" : "MCP stdio exited"), true);
      return result;
    } catch (error) {
      clearTimeout(shutdownTimer);
      fail(error instanceof Error ? error : new Error("MCP stdio completion is unknown"));
      throw error;
    }
  })();
  // The owner may observe launch failure through send/receive before requesting cleanup.
  void completed.catch(() => {});
  const ready = launched.then(() => undefined);
  void ready.catch(() => {});
  return {
    ready,
    completed,
    async send(frame) {
      if (closed) throw closed;
      parseRpcEnvelope(frame);
      const owned = await launched;
      if (closed) throw closed;
      await owned.write(frame);
    },
    receive() {
      const frame = frames.shift();
      if (frame) {
        queuedBytes -= frame.length;
        return Promise.resolve(frame);
      }
      if (closed) return Promise.reject(closed);
      if (receiver) return Promise.reject(new Error("MCP stdio receive already pending"));
      return new Promise<Uint8Array>((resolve, reject) => {
        receiver = { resolve, reject };
      });
    },
    close() {
      frames.length = 0;
      queuedBytes = 0;
      fail(new Error("MCP stdio transport closed"), false, true);
    },
  };
}
