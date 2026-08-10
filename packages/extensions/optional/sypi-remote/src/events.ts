import type { ServerResponse } from "node:http";

export interface RemoteEvent {
  readonly revision: number;
  readonly timestamp: string;
  readonly type: string;
  readonly payload: unknown;
}

interface Stream {
  readonly response: ServerResponse;
  readonly deviceId: string;
  readonly heartbeat: ReturnType<typeof setInterval>;
}

const EVENT_LIMIT = 1_000;
const TRANSIENT_EVENTS = new Set(["message.updated", "tool.updated"]);

export class RemoteEventHub {
  readonly #events: RemoteEvent[] = [];
  readonly #streams = new Set<Stream>();
  #revision = 0;

  publish(type: string, payload: unknown): RemoteEvent {
    const event: RemoteEvent = {
      revision: (this.#revision += 1),
      timestamp: new Date().toISOString(),
      type,
      payload,
    };
    if (!TRANSIENT_EVENTS.has(type)) {
      this.#events.push(event);
      if (this.#events.length > EVENT_LIMIT)
        this.#events.splice(0, this.#events.length - EVENT_LIMIT);
    }
    for (const stream of this.#streams) this.#write(stream.response, event);
    return event;
  }

  open(response: ServerResponse, deviceId: string, after: number): () => void {
    response.writeHead(200, {
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "content-type": "text/event-stream; charset=utf-8",
      "x-accel-buffering": "no",
    });
    response.write("retry: 1500\n\n");
    const oldest = this.#events[0]?.revision ?? this.#revision;
    if (after > 0 && after < oldest - 1) {
      this.#write(response, {
        revision: this.#revision,
        timestamp: new Date().toISOString(),
        type: "gap",
        payload: { oldest, requested: after },
      });
    }
    for (const event of this.#events) if (event.revision > after) this.#write(response, event);
    const stream: Stream = {
      response,
      deviceId,
      heartbeat: setInterval(() => {
        if (!response.write(": keepalive\n\n")) response.destroy();
      }, 20_000),
    };
    stream.heartbeat.unref?.();
    this.#streams.add(stream);
    const close = (): void => {
      clearInterval(stream.heartbeat);
      this.#streams.delete(stream);
    };
    response.once("close", close);
    return close;
  }

  closeDevice(deviceId: string): void {
    for (const stream of this.#streams) {
      if (stream.deviceId === deviceId) stream.response.destroy();
    }
  }

  close(): void {
    for (const stream of this.#streams) stream.response.destroy();
    this.#streams.clear();
  }

  #write(response: ServerResponse, event: RemoteEvent): void {
    const frame = `id: ${event.revision}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    if (!response.write(frame)) response.destroy();
  }
}
