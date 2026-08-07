import type { AssistantMessage, AssistantMessageEvent } from "../types.ts";

export class EventStream<T, R = T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private waiting: ((value: IteratorResult<T>) => void)[] = [];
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

  push(event: T): void {
    if (this.done) return;

    if (this.isComplete(event)) {
      this.done = true;
      this.settle(this.extractResult(event));
    }

    const waiter = this.waiting.shift();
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
      this.rejectFinalResult(new Error("Stream ended without a final result"));
    }
    while (this.waiting.length > 0) {
      const waiter = this.waiting.shift();
      if (waiter) {
        waiter({ value: undefined, done: true });
      }
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) {
      if (this.queue.length > 0) {
        const next = this.queue.shift();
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
