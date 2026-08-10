import type { ServerResponse } from "node:http";

export interface RemoteEvent {
  readonly revision: number;
  readonly timestamp: string;
  readonly type: string;
  readonly payload: unknown;
}

export type RemoteEventClass = "transient" | "replayable";

export interface RemoteEventHubOptions {
  readonly now?: () => string;
  readonly heartbeatMs?: number;
}

export const MAX_EVENT_FRAME_BYTES = 256 * 1024;
export const MAX_REPLAY_EVENTS = 1_000;
export const MAX_REPLAY_BYTES = 8 * 1024 * 1024;
export const MAX_STREAM_QUEUE_BYTES = 512 * 1024;

const MAX_EVENT_TYPE_BYTES = 128;
const MAX_PAYLOAD_STRING_BYTES = 16 * 1024;
const MAX_PAYLOAD_DEPTH = 6;
const MAX_PAYLOAD_ITEMS = 64;
const MAX_PAYLOAD_NODES = 512;
const DEFAULT_HEARTBEAT_MS = 20_000;
const TRANSIENT_EVENTS = new Set(["message.updated", "tool.updated", "terminal.output"]);
const TRUNCATED_PAYLOAD = "[event payload truncated]";

interface SerializedEvent {
  readonly revision: number;
  readonly kind: RemoteEventClass;
  readonly frame: string;
  readonly bytes: number;
}

interface Stream {
  readonly response: ServerResponse;
  readonly deviceId: string;
  heartbeat: ReturnType<typeof setInterval> | undefined;
  readonly pending: SerializedEvent[];
  pendingBytes: number;
  waitingDrain: boolean;
  closed: boolean;
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maxBytes) return value;
  return encoded.subarray(0, maxBytes).toString("utf8");
}

function boundedPayload(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet(),
  budget = { remaining: MAX_PAYLOAD_NODES },
): unknown {
  if (budget.remaining <= 0) return TRUNCATED_PAYLOAD;
  budget.remaining -= 1;
  if (value === null) return null;
  if (typeof value === "string") return truncateUtf8(value, MAX_PAYLOAD_STRING_BYTES);
  if (typeof value === "boolean" || typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "undefined") return null;
  if (typeof value === "function" || typeof value === "symbol") return "[unsupported value]";
  if (depth >= MAX_PAYLOAD_DEPTH) return TRUNCATED_PAYLOAD;

  const object = value as object;
  if (ancestors.has(object)) return "[circular value]";
  ancestors.add(object);
  let result: unknown;
  if (Array.isArray(value)) {
    const length = Math.min(value.length, MAX_PAYLOAD_ITEMS);
    const entries: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      entries.push(boundedPayload(value[index], depth + 1, ancestors, budget));
    }
    if (value.length > length) entries.push(TRUNCATED_PAYLOAD);
    result = entries;
  } else {
    const record: Record<string, unknown> = {};
    let count = 0;
    for (const key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (count >= MAX_PAYLOAD_ITEMS) {
        record["_truncated"] = TRUNCATED_PAYLOAD;
        break;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const child =
        descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
      record[truncateUtf8(key, MAX_PAYLOAD_STRING_BYTES)] =
        descriptor !== undefined && "value" in descriptor
          ? boundedPayload(child, depth + 1, ancestors, budget)
          : "[unavailable value]";
      count += 1;
    }
    result = record;
  }
  ancestors.delete(object);
  return result;
}

function frameFor(event: RemoteEvent, kind: RemoteEventClass): SerializedEvent {
  const type = truncateUtf8(event.type.replace(/[\r\n]/gu, ""), MAX_EVENT_TYPE_BYTES);
  const timestamp = truncateUtf8(event.timestamp, MAX_EVENT_TYPE_BYTES);
  const boundedEvent = {
    revision: event.revision,
    timestamp,
    type,
    payload: boundedPayload(event.payload),
  } satisfies RemoteEvent;
  const prefix = `id: ${event.revision}\nevent: ${type}\ndata: `;
  const suffix = "\n\n";
  let data = JSON.stringify(boundedEvent);
  let frame = `${prefix}${data}${suffix}`;
  if (Buffer.byteLength(frame, "utf8") > MAX_EVENT_FRAME_BYTES) {
    data = JSON.stringify({
      revision: event.revision,
      timestamp,
      type,
      payload: TRUNCATED_PAYLOAD,
    });
    frame = `${prefix}${data}${suffix}`;
  }
  if (Buffer.byteLength(frame, "utf8") > MAX_EVENT_FRAME_BYTES) {
    const minimal = JSON.stringify({
      revision: event.revision,
      timestamp: "",
      type: "event",
      payload: null,
    });
    frame = `id: ${event.revision}\nevent: event\ndata: ${minimal}\n\n`;
  }
  const bytes = Buffer.byteLength(frame, "utf8");
  return { revision: event.revision, kind, frame, bytes };
}

export function classifyRemoteEvent(type: string): RemoteEventClass {
  return TRANSIENT_EVENTS.has(type) ? "transient" : "replayable";
}

export class RemoteEventHub {
  readonly #events: Array<SerializedEvent | undefined> = [];
  readonly #streams = new Set<Stream>();
  readonly #now: () => string;
  readonly #heartbeatMs: number;
  #replayStart = 0;
  #replayCount = 0;
  #replayBytes = 0;
  #revision = 0;

  constructor(options: RemoteEventHubOptions = {}) {
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  }

  publish(type: string, payload: unknown): RemoteEvent {
    const event: RemoteEvent = {
      revision: (this.#revision += 1),
      timestamp: this.#now(),
      type,
      payload,
    };
    const frame = frameFor(event, classifyRemoteEvent(type));
    if (frame.kind === "replayable") this.#remember(frame);
    for (const stream of this.#streams) this.#send(stream, frame);
    return event;
  }

  open(response: ServerResponse, deviceId: string, after: number): () => void {
    response.writeHead(200, {
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
      "x-accel-buffering": "no",
    });
    const stream: Stream = {
      response,
      deviceId,
      heartbeat: undefined,
      pending: [],
      pendingBytes: 0,
      waitingDrain: false,
      closed: false,
    };
    const close = (): void => this.#closeStream(stream);
    response.once("close", close);
    response.once("error", close);
    this.#streams.add(stream);
    this.#sendRaw(stream, "retry: 1500\n\n");
    const oldest = this.#events[this.#replayStart]?.revision ?? this.#revision;
    if (after > 0 && after < oldest - 1) {
      this.#send(
        stream,
        frameFor(
          {
            revision: this.#revision,
            timestamp: this.#now(),
            type: "gap",
            payload: { oldest, requested: after },
          },
          "replayable",
        ),
      );
    }
    for (let index = this.#replayStart; index < this.#events.length; index += 1) {
      const event = this.#events[index];
      if (event !== undefined && event.revision > after) this.#send(stream, event);
    }
    if (!stream.closed && this.#heartbeatMs > 0) {
      const heartbeat = setInterval(() => this.#heartbeat(stream), this.#heartbeatMs);
      heartbeat.unref?.();
      stream.heartbeat = heartbeat;
    }
    return close;
  }

  closeDevice(deviceId: string): void {
    for (const stream of this.#streams) {
      if (stream.deviceId === deviceId) this.#closeStream(stream);
    }
  }

  close(): void {
    for (const stream of this.#streams) this.#closeStream(stream);
  }

  #remember(frame: SerializedEvent): void {
    this.#events.push(frame);
    this.#replayCount += 1;
    this.#replayBytes += frame.bytes;
    while (this.#replayCount > MAX_REPLAY_EVENTS || this.#replayBytes > MAX_REPLAY_BYTES) {
      const oldest = this.#events[this.#replayStart];
      this.#events[this.#replayStart] = undefined;
      this.#replayStart += 1;
      this.#replayCount -= 1;
      if (oldest !== undefined) this.#replayBytes -= oldest.bytes;
    }
    if (this.#replayStart > 256 && this.#replayStart * 2 > this.#events.length) {
      this.#events.splice(0, this.#replayStart);
      this.#replayStart = 0;
    }
  }

  #heartbeat(stream: Stream): void {
    if (stream.closed || stream.waitingDrain || stream.pending.length > 0) return;
    this.#sendRaw(stream, ": keepalive\n\n");
  }

  #send(stream: Stream, frame: SerializedEvent): void {
    if (stream.closed) return;
    if (stream.waitingDrain || stream.pending.length > 0) {
      this.#queue(stream, frame);
      return;
    }
    this.#write(stream, frame.frame);
  }

  #sendRaw(stream: Stream, frame: string): void {
    if (stream.closed || stream.waitingDrain || stream.pending.length > 0) return;
    this.#write(stream, frame);
  }

  #queue(stream: Stream, frame: SerializedEvent): void {
    if (stream.pendingBytes + frame.bytes > MAX_STREAM_QUEUE_BYTES) {
      this.#dropTransient(stream);
    }
    if (stream.pendingBytes + frame.bytes > MAX_STREAM_QUEUE_BYTES) {
      if (frame.kind === "transient") return;
      this.#closeStream(stream);
      return;
    }
    stream.pending.push(frame);
    stream.pendingBytes += frame.bytes;
  }

  #dropTransient(stream: Stream): void {
    if (stream.pending.length === 0) return;
    const retained: SerializedEvent[] = [];
    let bytes = 0;
    for (const frame of stream.pending) {
      if (frame.kind === "replayable") {
        retained.push(frame);
        bytes += frame.bytes;
      }
    }
    stream.pending.length = 0;
    stream.pending.push(...retained);
    stream.pendingBytes = bytes;
  }

  #write(stream: Stream, frame: string): void {
    if (stream.closed) return;
    if (!stream.response.write(frame)) {
      stream.waitingDrain = true;
      responseDrain(stream.response, () => {
        stream.waitingDrain = false;
        this.#flush(stream);
      });
    }
  }

  #flush(stream: Stream): void {
    if (stream.closed) return;
    while (stream.pending.length > 0 && !stream.waitingDrain) {
      const frame = stream.pending.shift();
      if (frame === undefined) break;
      stream.pendingBytes -= frame.bytes;
      this.#write(stream, frame.frame);
    }
  }

  #closeStream(stream: Stream): void {
    if (stream.closed) return;
    stream.closed = true;
    if (stream.heartbeat !== undefined) clearInterval(stream.heartbeat);
    stream.pending.length = 0;
    stream.pendingBytes = 0;
    stream.waitingDrain = false;
    this.#streams.delete(stream);
    stream.response.destroy();
  }
}

function responseDrain(response: ServerResponse, callback: () => void): void {
  response.once("drain", callback);
}
