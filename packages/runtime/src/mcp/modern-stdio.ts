import {
  encodeRpcNotification,
  parseRpcEnvelope,
  type RpcId,
} from "../../../protocol/src/rpc-envelope.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";
import { McpSubmissionDeniedError } from "./http-transport-shared.ts";

/** Ids of current-era requests are strings, so a channel can own the replies to its own. */
export const STDIO_REQUEST_PREFIX = "sypi-";
const MAX_QUEUED = 256;
/** Method not found, invalid params and unsupported version: how `initialize` is refused. */
const INITIALIZE_REFUSALS = new Set([-32601, -32602, -32022]);

/**
 * A process asked for `initialize` first. Once the server has refused that request, `close` spares
 * the process so it can be asked for the current protocol instead.
 */
export function watchInitialize(process: CurrentMcpTransport) {
  let asked: RpcId | undefined;
  let answered = false;
  let refused = false;
  const transport: CurrentMcpTransport = {
    send(frame) {
      if (asked === undefined) {
        const message = parseRpcEnvelope(frame);
        if (message.kind === "request" && message.method === "initialize") asked = message.id;
      }
      return process.send(frame);
    },
    async receive() {
      const frame = await process.receive();
      if (answered) return frame;
      const message = parseRpcEnvelope(frame);
      if (message.kind === "response" && message.id === asked) {
        answered = true;
        refused = "error" in message && INITIALIZE_REFUSALS.has(message.error.code);
      }
      return frame;
    },
    close() {
      if (!refused) process.close();
    },
  };
  return { process, transport, refused: () => refused };
}

interface Channel {
  readonly ids: Set<string>;
  listening: boolean;
  readonly frames: Uint8Array[];
  waiting?: { resolve(frame: Uint8Array): void; reject(error: Error): void } | undefined;
  closed?: Error;
}

export interface SharedMcpStdio {
  /** One request's own view of the process: its replies and notifications only. */
  channel(authorize?: () => boolean): CurrentMcpTransport;
  close(): void;
}

/** Current-era stdio has one stream for every request; this splits it by request id. */
export function shareMcpStdio(process: CurrentMcpTransport): SharedMcpStdio {
  const channels = new Set<Channel>();
  let failure: Error | undefined;

  const push = (channel: Channel, frame: Uint8Array) => {
    const waiting = channel.waiting;
    if (waiting) {
      channel.waiting = undefined;
      waiting.resolve(frame);
    } else if (channel.frames.push(frame) > MAX_QUEUED) {
      end(channel, new Error("MCP stdio queued output allowance exceeded"));
    }
  };
  const end = (channel: Channel, error: Error) => {
    channel.closed ??= error;
    channels.delete(channel);
    channel.waiting?.reject(error);
    channel.waiting = undefined;
  };
  const route = (frame: Uint8Array) => {
    const message = parseRpcEnvelope(frame);
    if (message.kind === "response") {
      for (const channel of channels)
        if (typeof message.id === "string" && channel.ids.delete(message.id)) push(channel, frame);
      return;
    }
    // A current-era server must not send requests; the client must not answer one.
    if (message.kind !== "notification") return;
    const meta = isControlObject(message.params) ? message.params["_meta"] : undefined;
    const subscription = isControlObject(meta)
      ? meta["io.modelcontextprotocol/subscriptionId"]
      : undefined;
    for (const channel of channels) {
      if (
        typeof subscription === "string"
          ? channel.ids.has(subscription)
          : !channel.listening && channel.ids.size > 0
      )
        push(channel, frame);
    }
  };
  void (async () => {
    try {
      for (;;) route(await process.receive());
    } catch (error) {
      failure = error instanceof Error ? error : new Error("MCP stdio ended");
      for (const channel of channels) end(channel, failure);
    }
  })();

  const open = (authorize?: () => boolean): CurrentMcpTransport => {
    const channel: Channel = { ids: new Set(), listening: false, frames: [] };
    if (failure) channel.closed = failure;
    else channels.add(channel);
    return {
      async send(frame) {
        if (channel.closed) throw channel.closed;
        const message = parseRpcEnvelope(frame);
        if (message.kind === "request") {
          if (authorize && !authorize())
            throw new McpSubmissionDeniedError("MCP submission authority is no longer current");
          if (typeof message.id === "string") channel.ids.add(message.id);
          channel.listening = message.method === "subscriptions/listen";
        }
        await process.send(frame);
      },
      receive() {
        const frame = channel.frames.shift();
        if (frame) return Promise.resolve(frame);
        if (channel.closed) return Promise.reject(channel.closed);
        return new Promise<Uint8Array>((resolve, reject) => {
          channel.waiting = { resolve, reject };
        });
      },
      close() {
        // Whatever is still unanswered is cancelled, so the server can stop working on it.
        for (const requestId of channel.ids)
          void process
            .send(encodeRpcNotification("notifications/cancelled", { requestId }))
            .catch(() => undefined);
        channel.ids.clear();
        end(channel, new Error("MCP stdio transport closed"));
      },
    };
  };
  return {
    channel: open,
    close: () => process.close(),
  };
}
