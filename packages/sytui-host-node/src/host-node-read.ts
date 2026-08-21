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
import {
  requireHandleReadResult,
  requireTeardownTimer,
  toHostError,
  unavailableReceipt,
} from "./host-node-validation.ts";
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
        return Object.freeze({
          outcome: "events",
          events: this.#session.advanceInput(deadlineAtMs ?? this.#readClock()),
          error: null,
        });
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
    try {
      const result = requireHandleReadResult(observed.result.value);
      const timestamp = this.#readClock();
      if (result.outcome === "input") {
        const events = this.#session.feedInput(result.input, { atMs: timestamp });
        if (events.length === 0 && this.#session.pendingInputDeadlineAtMs !== null) {
          return this.readPendingInput();
        }
        return Object.freeze({
          outcome: "events",
          events,
          error: null,
        });
      }
      if (result.outcome === "resize") {
        return Object.freeze({
          outcome: "events",
          events: this.#session.resize(result.columns, result.rows, timestamp),
          error: null,
        });
      }
      if (result.outcome === "eof") {
        const receipt = Object.freeze({
          outcome: "eof" as const,
          events: this.#session.eof(timestamp),
          error: null,
        });
        this.#eofReceipt = receipt;
        return receipt;
      }
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private async readPendingInput(): Promise<NodeHostReadReceipt> {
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
        return Object.freeze({
          outcome: "events",
          events: this.#session.advanceInput(deadlineAtMs ?? this.#readClock()),
          error: null,
        });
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
    try {
      const result = requireHandleReadResult(observed.result.value);
      const timestamp = this.#readClock();
      if (result.outcome === "input") {
        const events = this.#session.feedInput(result.input, { atMs: timestamp });
        if (events.length === 0 && this.#session.pendingInputDeadlineAtMs !== null) {
          return this.readPendingInput();
        }
        return Object.freeze({ outcome: "events" as const, events, error: null });
      }
      if (result.outcome === "resize") {
        return Object.freeze({
          outcome: "events" as const,
          events: this.#session.resize(result.columns, result.rows, timestamp),
          error: null,
        });
      }
      if (result.outcome === "eof") {
        const receipt = Object.freeze({
          outcome: "eof" as const,
          events: this.#session.eof(timestamp),
          error: null,
        });
        this.#eofReceipt = receipt;
        return receipt;
      }
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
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
