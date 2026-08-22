import {
  NodeTerminalHostError,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownScheduler,
  type NodeHostTeardownTimer,
  type NodeTerminalHandle,
  type NodeTerminalHandleReadResult,
  type NodeTerminalHostState,
} from "./host-node-contracts.ts";
import type {
  InputParserEvent,
  InputParserFeedResult,
  InputParserRemainderContinuation,
} from "./input-parser-types.ts";
import {
  requireHandleReadResult,
  requireTeardownTimer,
  toHostError,
  unavailableReceipt,
} from "./host-node-validation.ts";
import {
  isInputRemainderEmpty,
  takeInputBytes,
  toInputRemainder,
  type InputRemainder,
} from "./input-parser-utils.ts";
import type { TerminalSession } from "./session.ts";
import { observeOperation, teardownIssue, type ObservedOperation } from "./host-node-teardown.ts";

interface InputDeadline {
  readonly expired: Promise<void>;
  readonly cancel: () => void;
}

type ReadRace =
  | Readonly<{ readonly kind: "closed" }>
  | Readonly<{ readonly kind: "deadline" }>
  | Readonly<{
      readonly kind: "read";
      readonly result: ObservedOperation<NodeTerminalHandleReadResult>;
    }>;

type PendingInput = InputRemainder | InputParserRemainderContinuation;

export interface NodeHostReaderOptions {
  readonly handle: NodeTerminalHandle;
  readonly session: TerminalSession;
  readonly scheduler: NodeHostTeardownScheduler;
  readonly readCancellation: Promise<void>;
  readonly readClock: () => number;
  readonly state: () => NodeTerminalHostState;
  readonly onLateIssue: (issue: NodeHostTeardownIssue) => void;
}

export class NodeHostReader {
  readonly #handle: NodeTerminalHandle;
  readonly #session: TerminalSession;
  readonly #scheduler: NodeHostTeardownScheduler;
  readonly #readCancellation: Promise<void>;
  readonly #readClock: () => number;
  readonly #state: () => NodeTerminalHostState;
  readonly #onLateIssue: (issue: NodeHostTeardownIssue) => void;
  #activeHandleRead: Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null = null;
  #eofReceipt: NodeHostReadReceipt | null = null;
  #pendingHandleRead: Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null = null;
  #pendingInput: PendingInput[] = [];
  #parserDrainPending = false;

  constructor(options: NodeHostReaderOptions) {
    this.#handle = options.handle;
    this.#session = options.session;
    this.#scheduler = options.scheduler;
    this.#readCancellation = options.readCancellation;
    this.#readClock = options.readClock;
    this.#state = options.state;
    this.#onLateIssue = options.onLateIssue;
  }

  get activeHandleRead(): Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null {
    return this.#activeHandleRead;
  }

  clearPendingInput(): void {
    this.#pendingInput = [];
    this.#parserDrainPending = false;
  }

  async read(): Promise<NodeHostReadReceipt> {
    if (this.#eofReceipt !== null) return this.#eofReceipt;
    if (this.#state() !== "active") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state(),
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    if (this.#pendingInput.length > 0 || this.#parserDrainPending) {
      try {
        const queued = this.drainPendingInput(this.#readClock());
        if (queued !== null) return queued;
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("read terminal input", cause));
      }
    }
    return this.readFromHandle();
  }

  private async readFromHandle(): Promise<NodeHostReadReceipt> {
    const pending = this.#pendingHandleRead;
    this.#pendingHandleRead = null;
    const operation = pending ?? observeOperation(() => this.#handle.read());
    if (pending === null) {
      this.#activeHandleRead = operation;
      void operation.then(() => {
        if (this.#activeHandleRead === operation) this.#activeHandleRead = null;
        return undefined;
      });
    }
    const deadlineAtMs = this.#session.pendingInputDeadlineAtMs;
    let deadline: InputDeadline | null = null;
    if (deadlineAtMs !== null) {
      try {
        deadline = this.createInputDeadline(deadlineAtMs, this.#readClock());
      } catch (cause: unknown) {
        this.#pendingHandleRead = operation;
        return unavailableReceipt(toHostError("schedule parser deadline", cause));
      }
    }
    const races: Promise<ReadRace>[] = [
      operation.then((result) => Object.freeze({ kind: "read" as const, result })),
      this.#readCancellation.then(() => Object.freeze({ kind: "closed" as const })),
    ];
    if (deadline !== null) {
      races.push(deadline.expired.then(() => Object.freeze({ kind: "deadline" as const })));
    }
    const observed = await Promise.race(races);
    deadline?.cancel();
    if (observed.kind === "deadline") {
      this.#pendingHandleRead = operation;
      try {
        return eventsReceipt(this.#session.advanceInput(deadlineAtMs ?? this.#readClock()));
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("advance terminal input parser", cause));
      }
    }
    if (observed.kind === "closed") {
      this.trackLateRead(operation);
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state(),
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    if (observed.result.kind === "rejected") {
      return unavailableReceipt(toHostError("read terminal input", observed.result.cause));
    }
    if (this.#state() !== "active") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state(),
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    let result: NodeTerminalHandleReadResult;
    try {
      result = requireHandleReadResult(observed.result.value);
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    if (result.outcome === "unavailable") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    }
    let timestamp: number;
    try {
      timestamp = this.#readClock();
    } catch (cause: unknown) {
      if (result.outcome === "input") {
        this.enqueueInput(result.input);
      } else {
        this.#pendingHandleRead = Promise.resolve(observed.result);
      }
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    try {
      if (result.outcome === "input") {
        this.enqueueInput(result.input);
        const events = this.drainPendingInput(timestamp);
        if (events !== null) return events;
        if (this.#session.pendingInputDeadlineAtMs !== null) return this.readFromHandle();
        return eventsReceipt([]);
      }
      if (result.outcome === "resize") {
        return Object.freeze({
          outcome: "events",
          events: this.#session.resize(result.columns, result.rows, timestamp),
          error: null,
        });
      }
      const receipt = Object.freeze({
        outcome: "eof" as const,
        events: this.#session.eof(timestamp),
        error: null,
      });
      this.#eofReceipt = receipt;
      return receipt;
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private enqueueInput(input: Uint8Array | string): void {
    const remainder = toInputRemainder(input);
    if (!isInputRemainderEmpty(remainder)) this.#pendingInput.push(remainder);
  }

  private drainPendingInput(timestamp: number): NodeHostReadReceipt | null {
    let consumedInput = false;
    while (true) {
      const chunk = this.takeInputChunk();
      if (chunk === null) {
        if (!consumedInput && !this.#parserDrainPending) return null;
        this.#parserDrainPending = false;
        const feed = this.#session.feedInput(new Uint8Array(), { atMs: timestamp });
        this.recordFeedRemainder(feed);
        if (feed.length > 0) return eventsReceipt(feed.events);
        return null;
      }
      consumedInput = true;
      let feed: InputParserFeedResult;
      try {
        feed = this.#session.feedInput(chunk, { atMs: timestamp });
      } catch (cause: unknown) {
        this.#pendingInput.unshift(chunk);
        throw cause;
      }
      this.recordFeedRemainder(feed);
      if (feed.length > 0) return eventsReceipt(feed.events);
      if (feed.acceptedByteOffset === 0 && hasFeedRemainder(feed)) {
        return eventsReceipt([]);
      }
    }
  }

  private takeInputChunk(): Uint8Array | null {
    const first = this.#pendingInput[0];
    if (first === undefined) return null;
    if (isRemainderContinuation(first)) {
      this.#pendingInput.shift();
      const chunk = first.next();
      if (chunk.bytes.byteLength === 0) return null;
      if (chunk.continuation !== null) this.#pendingInput.unshift(chunk.continuation);
      return chunk.bytes;
    }
    const taken = takeInputBytes(first, this.#session.inputChunkBytes);
    const chunk = taken.bytes;
    if (isInputRemainderEmpty(taken.remainder)) {
      this.#pendingInput.shift();
    } else {
      this.#pendingInput[0] = taken.remainder;
    }
    return chunk.byteLength > 0 ? chunk : null;
  }

  private recordFeedRemainder(feed: InputParserFeedResult): void {
    this.#parserDrainPending = feed.some(
      (event) => event.type === "error" && event.code === "SYTUI_INPUT_LIMIT_EXCEEDED",
    );
    if (feed.remainderContinuation !== null) {
      this.#pendingInput.unshift(feed.remainderContinuation);
    }
    const remainder = toInputRemainder(feed.remainder);
    if (!isInputRemainderEmpty(remainder)) this.#pendingInput.unshift(remainder);
  }

  private createInputDeadline(deadlineAtMs: number, now: number): InputDeadline {
    const timeoutMs = Math.max(0, deadlineAtMs - now);
    let timer: NodeHostTeardownTimer;
    try {
      timer = requireTeardownTimer(this.#scheduler.schedule(timeoutMs));
    } catch {
      return Object.freeze({
        expired: Promise.resolve(),
        cancel: () => undefined,
      });
    }
    return Object.freeze({
      expired: timer.expired,
      cancel: () => {
        try {
          timer.cancel();
        } catch {
          return;
        }
      },
    });
  }

  private trackLateRead(operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>): void {
    void operation.then((result) => {
      const outcome = result.kind === "rejected" ? "failed" : "uncertain";
      this.#onLateIssue(
        teardownIssue(
          "handle",
          outcome,
          new NodeTerminalHostError(
            outcome === "failed" ? "SYTUI_HOST_TEARDOWN_FAILURE" : "SYTUI_HOST_TEARDOWN_UNCERTAIN",
            "a terminal handle with no active read after close",
            "a terminal handle read settled after close",
            "discard the route and verify terminal input cleanup before reopening it",
          ),
        ),
      );
      return undefined;
    });
  }
}

function isRemainderContinuation(value: PendingInput): value is InputParserRemainderContinuation {
  return typeof value === "object" && value !== null && "next" in value;
}

function hasFeedRemainder(feed: InputParserFeedResult): boolean {
  return feed.remainder.byteLength > 0 || feed.remainderContinuation !== null;
}

function eventsReceipt(events: readonly InputParserEvent[]): NodeHostReadReceipt {
  return Object.freeze({ outcome: "events" as const, events, error: null });
}
