import { Buffer } from "node:buffer";
import { parseRpcEnvelope, type RpcId } from "../../../protocol/src/rpc-envelope.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { OwnedSession, OwnedCommandResult } from "../commands/process-runner.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import { errorReplyFrame, isMcpNotice, RECEIVE_WINDOW_MS } from "./http-transport-shared.ts";

interface OwnedMcpStdioTransport extends CurrentMcpTransport {
  /** Resolves only after the trusted launcher acquires an approved owned session. */
  readonly ready: Promise<void>;
  /** Includes actual owned-group cleanup; closing the transport alone is not proof. */
  readonly completed: Promise<OwnedCommandResult>;
}

/** The trusted launcher performs command approval before acquiring the session. */
const MAX_SKIPPED_LINES = 100;

/** Throws unless no process remains: cleanup confirmed, or a cancel before anything started. */
export function requireCleanup({ status, cleanup }: OwnedCommandResult): undefined {
  const unstarted = status === "cancelled" && cleanup.status === "not_started";
  if (!unstarted && cleanup.status !== "complete")
    throw new Error("MCP process cleanup is incomplete");
}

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
  let outstanding: RpcId | undefined;
  let skippedLines = 0;
  // The head of an oversized line, kept while the rest of it is thrown away.
  let oversized: string | undefined;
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
  const deliver = (frame: Uint8Array) => {
    if (receiver) {
      const pending = receiver;
      receiver = undefined;
      pending.resolve(frame);
    } else {
      frames.push(frame);
      queuedBytes += frame.length;
    }
  };
  const full = (bytes: number, share = 1) =>
    !receiver &&
    (frames.length >= 256 * share || queuedBytes + bytes > MAX_CONTROL_FRAME_BYTES * 8 * share);
  const accept = (frame: Uint8Array) => {
    const text = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength).toString();
    try {
      JSON.parse(text);
    } catch {
      // Servers print banners and warnings on stdout; a few are tolerated, a stream of them is not.
      if (++skippedLines > MAX_SKIPPED_LINES) throw new Error("MCP stdio printed too many lines");
      process.emitWarning(`Skipped a non-JSON line from an MCP server (${skippedLines})`);
      return;
    }
    const message = parseRpcEnvelope(frame);
    if (isMcpNotice(message)) {
      // Notices are bounded by the byte window and dropped, not fatal, when nobody keeps up.
      // Half the queue at most: a flood of notices must leave room for the reply behind it.
      if (!full(frame.length, 0.5)) deliver(frame);
      return;
    }
    if (message.kind === "response" && message.id === outstanding) outstanding = undefined;
    if (++receivedFrames > 16384) throw new Error("MCP stdio frame count exceeded");
    if (full(frame.length)) throw new Error("MCP stdio queued output allowance exceeded");
    deliver(frame);
  };
  /** Fails the request an oversized reply belonged to; an oversized notice is just dropped. */
  const refuseOversized = (head: string) => {
    if (outstanding === undefined || (/"method"\s*:/u.test(head) && !/"result"\s*:/u.test(head)))
      return;
    const id = outstanding;
    outstanding = undefined;
    deliver(errorReplyFrame(id, "MCP result exceeded the size limit and was discarded"));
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
        skippedLines = 0;
      }
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_CONTROL_FRAME_BYTES * 64)
        throw new Error("MCP stdio receive allowance exceeded");
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(10, start);
        const fragment = chunk.subarray(start, end < 0 ? chunk.length : end + 1);
        if (oversized === undefined) {
          partialBytes += fragment.length;
          if (fragment.length) parts.push(fragment);
          if (partialBytes > MAX_CONTROL_FRAME_BYTES) {
            oversized = Buffer.concat(parts, Math.min(partialBytes, 512)).toString();
            parts.length = 0;
            partialBytes = 0;
          }
        }
        if (end < 0) break;
        if (oversized === undefined) {
          const frame = parts.length === 1 ? parts[0] : Buffer.concat(parts, partialBytes);
          if (!frame) throw new Error("MCP stdio frame is unavailable");
          parts.length = 0;
          partialBytes = 0;
          accept(frame);
        } else {
          refuseOversized(oversized);
          oversized = undefined;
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
      const ended = partialBytes ? "MCP stdio ended inside a frame" : "MCP stdio exited";
      // A launch refused before anything started says why.
      const why = result.cleanup.status === "not_started" ? result.stderr.toString() : "";
      fail(new Error(why || ended), true);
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
      const message = parseRpcEnvelope(frame);
      if (message.kind === "request") outstanding = message.id;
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
