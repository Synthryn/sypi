import type { AssistantMessage, AssistantMessageEvent } from "../types.ts";
import { StreamWatchdogError, streamEofError } from "./stream-watchdog.ts";

export class EventStream<T, R = T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private queueHead = 0;
  private waiting: (((value: IteratorResult<T>) => void) | undefined)[] = [];
  private waitingHead = 0;
  private done = false;
  private settled = false;
  private finalResultPromise: Promise<R>;
  private resolveFinalResult!: (result: R) => void;
  private rejectFinalResult!: (error: Error) => void;
  private isComplete: (event: T) => boolean;
  private extractResult: (event: T) => R;

  constructor(isComplete: (event: T) => boolean, extractResult: (event: T) => R) {
    this.isComplete = isComplete;
    this.extractResult = extractResult;
    this.finalResultPromise = new Promise((resolve, reject) => {
      this.resolveFinalResult = resolve;
      this.rejectFinalResult = reject;
    });
    // A consumer may only iterate and never call result(). Attaching a handler
    // now keeps the rejection below from surfacing as an unhandled rejection.
    void this.finalResultPromise.catch(() => {});
  }

  private settle(result: R): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveFinalResult(result);
  }

  private takeWaiter(): ((value: IteratorResult<T>) => void) | undefined {
    if (this.waitingHead >= this.waiting.length) return undefined;
    const waiter = this.waiting[this.waitingHead];
    this.waiting[this.waitingHead] = undefined;
    this.waitingHead += 1;
    if (this.waitingHead === this.waiting.length) {
      this.waiting = [];
      this.waitingHead = 0;
    }
    return waiter;
  }

  private takeQueued(): T | undefined {
    if (this.queueHead >= this.queue.length) return undefined;
    const event = this.queue[this.queueHead];
    this.queueHead += 1;
    if (this.queueHead === this.queue.length) {
      this.queue = [];
      this.queueHead = 0;
    } else if (this.queueHead >= 1024 && this.queueHead * 2 >= this.queue.length) {
      this.queue = this.queue.slice(this.queueHead);
      this.queueHead = 0;
    }
    return event;
  }

  push(event: T): void {
    if (this.done) return;

    if (this.isComplete(event)) {
      this.done = true;
      this.settle(this.extractResult(event));
    }

    const waiter = this.takeWaiter();
    if (waiter) {
      waiter({ value: event, done: false });
    } else {
      this.queue.push(event);
    }
  }

  end(result?: R): void {
    this.done = true;
    if (result !== undefined) {
      this.settle(result);
    }
    // Fail closed: a stream that ended without a terminal event has no outcome
    // to report, and leaving the promise pending would hang every awaiter.
    if (!this.settled) {
      this.settled = true;
      this.rejectFinalResult(streamEofError("Stream ended without a final result"));
    }
    for (let index = this.waitingHead; index < this.waiting.length; index += 1) {
      this.waiting[index]?.({ value: undefined, done: true });
    }
    this.waiting = [];
    this.waitingHead = 0;
  }

  fail(error: unknown): void {
    if (this.done) return;
    this.done = true;
    this.settled = true;
    this.rejectFinalResult(error instanceof Error ? error : new Error(String(error)));
    for (let index = this.waitingHead; index < this.waiting.length; index += 1) {
      this.waiting[index]?.({ value: undefined, done: true });
    }
    this.waiting = [];
    this.waitingHead = 0;
  }

  abort(reason?: unknown): void {
    this.fail(new StreamWatchdogError("aborted", "Stream aborted by caller", reason));
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) {
      if (this.queueHead < this.queue.length) {
        const next = this.takeQueued();
        if (next !== undefined) {
          yield next;
          continue;
        }
      } else if (this.done) {
        return;
      } else {
        const result = await new Promise<IteratorResult<T>>((resolve) =>
          this.waiting.push(resolve),
        );
        if (result.done) return;
        yield result.value;
      }
    }
  }

  result(): Promise<R> {
    return this.finalResultPromise;
  }
}

export class AssistantMessageEventStream extends EventStream<
  AssistantMessageEvent,
  AssistantMessage
> {
  constructor() {
    super(
      (event) => event.type === "done" || event.type === "error",
      (event) => {
        if (event.type === "done") {
          return event.message;
        } else if (event.type === "error") {
          return event.error;
        }
        throw new Error("Unexpected event type for final result");
      },
    );
  }
}

/** Extensions construct their streams through this rather than the class. */
export function createAssistantMessageEventStream(): AssistantMessageEventStream {
  return new AssistantMessageEventStream();
}
