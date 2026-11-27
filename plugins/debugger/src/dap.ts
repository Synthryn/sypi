import type { Readable, Writable } from "node:stream";
import { Decoder, encode } from "./wire.ts";

type Body = Record<string, unknown>;
interface Frame {
  readonly type: string;
  readonly seq: number;
  readonly request_seq?: number;
  readonly command?: string;
  readonly success?: boolean;
  readonly message?: string;
  readonly event?: string;
  readonly body?: Body;
}

/** A Debug Adapter Protocol client: requests with answers, events, and a clean end. */
export class DapClient {
  private seq = 0;
  private readonly waiting = new Map<
    number,
    { resolve(body: Body): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >();
  private readonly decoder = new Decoder();
  private ended = false;
  onEvent: (event: string, body: Body) => void = () => {};

  constructor(
    input: Readable,
    private readonly output: Writable,
    onEnd: () => void,
  ) {
    input.on("data", (chunk: Buffer) => {
      try {
        for (const message of this.decoder.push(chunk)) this.receive(message as Frame);
      } catch {
        this.end(onEnd);
      }
    });
    input.on("end", () => this.end(onEnd));
    input.on("error", () => this.end(onEnd));
    output.on("error", () => this.end(onEnd));
  }

  private end(onEnd: () => void) {
    if (this.ended) return;
    this.ended = true;
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("The debug adapter ended"));
    }
    this.waiting.clear();
    onEnd();
  }

  private receive(frame: Frame) {
    if (frame.type === "response") {
      const entry = this.waiting.get(frame.request_seq ?? -1);
      if (!entry) return;
      this.waiting.delete(frame.request_seq ?? -1);
      clearTimeout(entry.timer);
      if (frame.success === false)
        entry.reject(new Error(frame.message ?? `${frame.command} failed`));
      else entry.resolve(frame.body ?? {});
    } else if (frame.type === "event" && frame.event) this.onEvent(frame.event, frame.body ?? {});
    else if (frame.type === "request")
      // Reverse requests (a terminal, a second session) are not offered.
      this.output.write(
        encode({
          type: "response",
          seq: ++this.seq,
          request_seq: frame.seq,
          command: frame.command,
          success: false,
          message: "Not supported by this client",
        }),
      );
  }

  request(command: string, args: object = {}, timeoutMs = 20000): Promise<Body> {
    if (this.ended) return Promise.reject(new Error("The debug adapter ended"));
    return new Promise((resolve, reject) => {
      const seq = ++this.seq;
      const timer = setTimeout(() => {
        this.waiting.delete(seq);
        reject(new Error(`${command}: the debug adapter did not answer`));
      }, timeoutMs);
      this.waiting.set(seq, { resolve, reject, timer });
      this.output.write(encode({ type: "request", seq, command, arguments: args }));
    });
  }
}
