export type TerminalMode =
  | "alternate-screen"
  | "bracketed-paste"
  | "cursor"
  | "focus"
  | "mouse"
  | "raw";

export type ModeSurfaceKind = "fullscreen" | "inline" | "fixed";
export type ModePriorState = "disabled" | "enabled" | "unknown";
export type ModeLeaseState = "acquired" | "released" | "restoring";

export interface ModeController {
  read(mode: TerminalMode): ModePriorState | Promise<ModePriorState>;
  set(mode: TerminalMode, enabled: boolean): void | Promise<void>;
}

export const NOOP_MODE_CONTROLLER: ModeController = Object.freeze({
  read: () => "unknown" as const,
  set: () => undefined,
});

export type ModeLeaseErrorCode =
  | "SYTUI_MODE_INVALID_SURFACE"
  | "SYTUI_MODE_CONTROLLER_FAILURE"
  | "SYTUI_MODE_LIMIT_EXCEEDED"
  | "SYTUI_MODE_CLOSED";

export class ModeLeaseError extends Error {
  readonly code: ModeLeaseErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: ModeLeaseErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "ModeLeaseError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface ModeLeaseRequest {
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
}

export interface ModeLeaseRecord {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly count: number;
  readonly priorState: ModePriorState;
  readonly targetState: "enabled";
  readonly state: ModeLeaseState;
}

export interface ModeLeaseResult {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly restored: boolean;
  readonly record: ModeLeaseRecord;
  readonly error: ModeLeaseError | null;
}

export interface ModeRestoreReport {
  readonly restored: readonly ModeLeaseRecord[];
  readonly errors: readonly ModeLeaseError[];
}

export interface ModeLeaseToken {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  release(): Promise<ModeLeaseResult>;
}

export interface ModeLeaseSnapshot {
  readonly epoch: string;
  readonly suspended: boolean;
  readonly leases: readonly ModeLeaseRecord[];
}

interface LeaseEntry {
  readonly mode: TerminalMode;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly priorState: ModePriorState;
  readonly order: number;
  count: number;
  state: ModeLeaseState;
  suspended: boolean;
}

interface TokenState {
  result: ModeLeaseResult | null;
  operation: Promise<ModeLeaseResult> | null;
}

export class ModeLeaseManager {
  readonly #controller: ModeController;
  readonly #maxLeases: number;
  readonly #entries: LeaseEntry[] = [];
  #nextOrder = 0;
  #epoch = 0n;
  #suspended = false;
  #closed = false;
  #operationTail: Promise<void> = Promise.resolve();
  #closeOperation: Promise<ModeRestoreReport> | null = null;

  constructor(
    controller: ModeController = NOOP_MODE_CONTROLLER,
    options: Readonly<{ readonly maxLeases?: number }> = {},
  ) {
    this.#controller = controller;
    this.#maxLeases = options.maxLeases ?? 32;
    if (!Number.isSafeInteger(this.#maxLeases) || this.#maxLeases <= 0) {
      throw new ModeLeaseError(
        "SYTUI_MODE_LIMIT_EXCEEDED",
        "a positive safe lease limit",
        `${this.#maxLeases}`,
        "configure a positive maximum lease count",
      );
    }
  }

  get snapshot(): ModeLeaseSnapshot {
    return Object.freeze({
      epoch: this.#epoch.toString(10),
      suspended: this.#suspended,
      leases: Object.freeze(this.#entries.map((entry) => this.record(entry))),
    });
  }

  async acquire(mode: TerminalMode, request: ModeLeaseRequest): Promise<ModeLeaseToken> {
    validateRequest(mode, request);
    return this.enqueue(() => this.acquireExclusive(mode, request));
  }

  private async acquireExclusive(
    mode: TerminalMode,
    request: ModeLeaseRequest,
  ): Promise<ModeLeaseToken> {
    this.assertOpen();
    let entry = this.findEntry(mode, request.surfaceId);
    if (entry === undefined) {
      if (this.#entries.filter((candidate) => candidate.count > 0).length >= this.#maxLeases) {
        throw new ModeLeaseError(
          "SYTUI_MODE_LIMIT_EXCEEDED",
          `at most ${this.#maxLeases} active mode leases`,
          "mode lease capacity",
          "release an existing mode lease before acquiring another",
        );
      }
      const priorState = await this.readMode(mode);
      entry = {
        mode,
        surfaceId: request.surfaceId,
        surfaceKind: request.surfaceKind,
        priorState,
        order: this.#nextOrder,
        count: 0,
        state: "released",
        suspended: false,
      };
      this.#nextOrder += 1;
      this.#entries.push(entry);
    }
    if (entry.count === 0 && !entry.suspended) await this.setMode(entry.mode, true);
    entry.count += 1;
    entry.state = "acquired";
    this.#suspended = false;
    this.#epoch += 1n;
    const tokenState: TokenState = { result: null, operation: null };
    return Object.freeze({
      mode,
      surfaceId: request.surfaceId,
      surfaceKind: request.surfaceKind,
      release: () => this.release(entry, tokenState, request.surfaceId),
    });
  }

  suspend(): Promise<ModeRestoreReport> {
    return this.enqueue(async () => {
      this.assertOpen();
      return this.suspendExclusive();
    });
  }

  private async suspendExclusive(): Promise<ModeRestoreReport> {
    if (this.#suspended) return Object.freeze({ restored: [], errors: [] });
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
      const entry = this.#entries[index];
      if (entry === undefined || entry.count === 0 || entry.suspended) continue;
      entry.state = "restoring";
      try {
        await this.restoreEntry(entry);
        entry.suspended = true;
        entry.state = "released";
        restored.push(this.record(entry));
      } catch (cause: unknown) {
        entry.state = "acquired";
        errors.push(toModeError(cause, "suspend", entry.mode));
      }
    }
    this.#suspended = true;
    this.#epoch += 1n;
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  resume(): Promise<ModeRestoreReport> {
    return this.enqueue(async () => {
      this.assertOpen();
      return this.resumeExclusive();
    });
  }

  private async resumeExclusive(): Promise<ModeRestoreReport> {
    if (!this.#suspended) return Object.freeze({ restored: [], errors: [] });
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    for (const entry of this.#entries) {
      if (entry.count === 0 || !entry.suspended) continue;
      entry.state = "restoring";
      try {
        await this.setMode(entry.mode, true);
        entry.suspended = false;
        entry.state = "acquired";
        restored.push(this.record(entry));
      } catch (cause: unknown) {
        errors.push(toModeError(cause, "resume", entry.mode));
      }
    }
    this.#suspended = false;
    this.#epoch += 1n;
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  restoreAll(): Promise<ModeRestoreReport> {
    return this.enqueue(() => this.restoreAllExclusive());
  }

  private async restoreAllExclusive(): Promise<ModeRestoreReport> {
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
      const entry = this.#entries[index];
      if (entry === undefined || (entry.count === 0 && entry.state !== "restoring")) continue;
      entry.state = "restoring";
      try {
        await this.restoreEntry(entry);
        entry.count = 0;
        entry.suspended = false;
        entry.state = "released";
        restored.push(this.record(entry));
      } catch (cause: unknown) {
        entry.state = "restoring";
        errors.push(toModeError(cause, "restore", entry.mode));
      }
    }
    this.#suspended = false;
    if (restored.length > 0) this.#epoch += 1n;
    this.pruneReleased();
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  close(): Promise<ModeRestoreReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    const operation = this.enqueue(async () => {
      if (this.#closed) return Object.freeze({ restored: [], errors: [] });
      const report = await this.restoreAllExclusive();
      this.#closed = true;
      return report;
    });
    this.#closeOperation = operation;
    return operation;
  }

  private release(
    entry: LeaseEntry,
    token: TokenState,
    surfaceId: string,
  ): Promise<ModeLeaseResult> {
    if (token.result !== null) return Promise.resolve(token.result);
    if (token.operation !== null) return token.operation;
    const operation = this.enqueue(() => this.releaseExclusive(entry, surfaceId));
    token.operation = operation.then((result) => {
      token.result = result;
      return result;
    });
    return token.operation;
  }

  private async releaseExclusive(entry: LeaseEntry, surfaceId: string): Promise<ModeLeaseResult> {
    if (entry.count > 0) entry.count -= 1;
    if (entry.count > 0) {
      entry.state = "acquired";
      this.#epoch += 1n;
      return Object.freeze({
        mode: entry.mode,
        surfaceId,
        restored: false,
        record: this.record(entry),
        error: null,
      });
    }
    if (entry.state === "released") {
      entry.suspended = false;
      this.removeEntry(entry);
      return Object.freeze({
        mode: entry.mode,
        surfaceId,
        restored: true,
        record: this.record(entry),
        error: null,
      });
    }
    entry.state = "restoring";
    try {
      await this.restoreEntry(entry);
      entry.state = "released";
      entry.suspended = false;
      this.removeEntry(entry);
      return Object.freeze({
        mode: entry.mode,
        surfaceId,
        restored: true,
        record: this.record(entry),
        error: null,
      });
    } catch (cause: unknown) {
      const error = toModeError(cause, "release", entry.mode);
      return Object.freeze({
        mode: entry.mode,
        surfaceId,
        restored: false,
        record: this.record(entry),
        error,
      });
    } finally {
      this.#epoch += 1n;
    }
  }

  private async restoreEntry(entry: LeaseEntry): Promise<void> {
    if (entry.priorState === "enabled") {
      await this.setMode(entry.mode, true);
      return;
    }
    await this.setMode(entry.mode, false);
  }

  private async readMode(mode: TerminalMode): Promise<ModePriorState> {
    try {
      const state = await this.#controller.read(mode);
      if (state === "disabled" || state === "enabled" || state === "unknown") return state;
      throw new ModeLeaseError(
        "SYTUI_MODE_CONTROLLER_FAILURE",
        "disabled, enabled, or unknown mode state",
        String(state),
        "return a normalized mode state",
      );
    } catch (cause: unknown) {
      throw toModeError(cause, "read", mode);
    }
  }

  private async setMode(mode: TerminalMode, enabled: boolean): Promise<void> {
    try {
      await this.#controller.set(mode, enabled);
    } catch (cause: unknown) {
      throw toModeError(cause, enabled ? "acquire" : "restore", mode);
    }
  }

  private findEntry(mode: TerminalMode, surfaceId: string): LeaseEntry | undefined {
    return this.#entries.find((entry) => entry.mode === mode && entry.surfaceId === surfaceId);
  }

  private enqueue<Value>(operation: () => Value | PromiseLike<Value>): Promise<Value> {
    const run = this.#operationTail.then(operation, operation);
    this.#operationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private removeEntry(entry: LeaseEntry): void {
    const index = this.#entries.indexOf(entry);
    if (index >= 0) this.#entries.splice(index, 1);
  }

  private pruneReleased(): void {
    for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
      const entry = this.#entries[index];
      if (entry !== undefined && entry.count === 0 && entry.state === "released") {
        this.#entries.splice(index, 1);
      }
    }
  }

  private record(entry: LeaseEntry): ModeLeaseRecord {
    return Object.freeze({
      mode: entry.mode,
      surfaceId: entry.surfaceId,
      surfaceKind: entry.surfaceKind,
      count: entry.count,
      priorState: entry.priorState,
      targetState: "enabled" as const,
      state: entry.state,
    });
  }

  private assertOpen(): void {
    if (this.#closed) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CLOSED",
        "an open mode manager",
        "closed mode manager",
        "create a new terminal session",
      );
    }
  }
}

function validateRequest(mode: TerminalMode, request: ModeLeaseRequest): void {
  if (request.surfaceId.length === 0 || request.surfaceId.length > 128) {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "a bounded non-empty surface ID",
      "invalid surface ID",
      "provide a surface ID of at most 128 characters",
    );
  }
  if (mode === "alternate-screen" && request.surfaceKind !== "fullscreen") {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "alternate screen owned by a fullscreen surface",
      request.surfaceKind,
      "use a fullscreen surface or keep the surface inline",
    );
  }
}

function toModeError(cause: unknown, operation: string, mode: TerminalMode): ModeLeaseError {
  if (cause instanceof ModeLeaseError) return cause;
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    `a successful mode ${operation}`,
    cause instanceof Error ? `${mode}: ${cause.message}` : `${mode}: unknown controller failure`,
    "report the mode failure and restore through a fresh terminal route",
  );
}
