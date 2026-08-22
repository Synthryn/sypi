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

interface ModeEntry {
  readonly mode: TerminalMode;
  readonly priorState: ModePriorState;
  readonly order: number;
  count: number;
  suspended: boolean;
}

interface LeaseEntry {
  readonly modeEntry: ModeEntry;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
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
  readonly #maxSurfaceEntries: number;
  readonly #entries: LeaseEntry[] = [];
  readonly #modes = new Map<TerminalMode, ModeEntry>();
  #nextOrder = 0;
  #epoch = 0n;
  #suspended = false;
  #closed = false;
  #closing = false;
  #operationTail: Promise<void> = Promise.resolve();
  #closeOperation: Promise<ModeRestoreReport> | null = null;

  constructor(
    controller: ModeController = NOOP_MODE_CONTROLLER,
    options: Readonly<{
      readonly maxLeases?: number;
      readonly maxSurfaceEntries?: number;
    }> = {},
  ) {
    this.#controller = controller;
    this.#maxLeases = options.maxLeases ?? 32;
    this.#maxSurfaceEntries = options.maxSurfaceEntries ?? 256;
    if (!Number.isSafeInteger(this.#maxLeases) || this.#maxLeases <= 0) {
      throw new ModeLeaseError(
        "SYTUI_MODE_LIMIT_EXCEEDED",
        "a positive safe lease limit",
        `${this.#maxLeases}`,
        "configure a positive maximum lease count",
      );
    }
    if (!Number.isSafeInteger(this.#maxSurfaceEntries) || this.#maxSurfaceEntries <= 0) {
      throw new ModeLeaseError(
        "SYTUI_MODE_LIMIT_EXCEEDED",
        "a positive safe surface-entry limit",
        `${this.#maxSurfaceEntries}`,
        "configure a positive maximum surface-entry count",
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
    this.assertAcceptingAcquire();
    validateRequest(mode, request);
    return this.enqueue(() => this.acquireExclusive(mode, request));
  }

  private async acquireExclusive(
    mode: TerminalMode,
    request: ModeLeaseRequest,
  ): Promise<ModeLeaseToken> {
    this.assertNotClosed();
    if (this.#suspended) {
      const report = await this.resumeExclusive();
      const error = report.errors[0];
      if (error !== undefined) throw error;
    }
    let modeEntry = this.findMode(mode);
    let entry = this.findEntry(modeEntry, request.surfaceId);
    if (entry === undefined) {
      if (this.#entries.length >= this.#maxSurfaceEntries) {
        throw new ModeLeaseError(
          "SYTUI_MODE_LIMIT_EXCEEDED",
          `at most ${this.#maxSurfaceEntries} logical surface entries`,
          "surface-entry capacity",
          "release an existing surface mode lease before acquiring another",
        );
      }
      if (modeEntry === undefined && this.#modes.size >= this.#maxLeases) {
        throw new ModeLeaseError(
          "SYTUI_MODE_LIMIT_EXCEEDED",
          `at most ${this.#maxLeases} active physical mode leases`,
          "mode lease capacity",
          "release an existing mode lease before acquiring another",
        );
      }
      if (modeEntry === undefined) {
        const priorState = await this.readMode(mode);
        modeEntry = {
          mode,
          priorState,
          order: this.#nextOrder,
          count: 0,
          suspended: false,
        };
        this.#nextOrder += 1;
        this.#modes.set(mode, modeEntry);
      }
      entry = {
        modeEntry,
        surfaceId: request.surfaceId,
        surfaceKind: request.surfaceKind,
        order: this.#nextOrder,
        count: 0,
        state: "released",
        suspended: modeEntry.suspended,
      };
      this.#nextOrder += 1;
      this.#entries.push(entry);
    }
    if (modeEntry === undefined) {
      modeEntry = this.findMode(mode);
      if (modeEntry === undefined) {
        throw new ModeLeaseError(
          "SYTUI_MODE_CONTROLLER_FAILURE",
          "a tracked terminal mode",
          mode,
          "restore the mode manager through a fresh terminal route",
        );
      }
    }
    if (modeEntry.count === 0 && !modeEntry.suspended) await this.setMode(modeEntry.mode, true);
    entry.count += 1;
    modeEntry.count += 1;
    entry.suspended = modeEntry.suspended;
    entry.state = "acquired";
    this.#suspended = false;
    this.#epoch += 1n;
    const tokenState: TokenState = { result: null, operation: null };
    return Object.freeze({
      mode,
      surfaceId: request.surfaceId,
      surfaceKind: request.surfaceKind,
      release: () => this.release(entry, modeEntry, tokenState, request.surfaceId),
    });
  }

  suspend(): Promise<ModeRestoreReport> {
    return this.enqueue(async () => {
      this.assertOpen();
      return this.suspendExclusive();
    });
  }

  private async suspendExclusive(): Promise<ModeRestoreReport> {
    if (!this.hasUnsuspendedLeases()) return Object.freeze({ restored: [], errors: [] });
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    const modes = [...this.#modes.values()];
    for (let index = modes.length - 1; index >= 0; index -= 1) {
      const modeEntry = modes[index];
      if (modeEntry === undefined || modeEntry.count === 0 || modeEntry.suspended) continue;
      const entries = this.entriesFor(modeEntry);
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "restoring";
      }
      try {
        if (!modeEntry.suspended) await this.restoreMode(modeEntry);
        modeEntry.suspended = true;
        for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
          const entry = entries[entryIndex];
          if (entry === undefined || entry.count === 0) continue;
          entry.suspended = true;
          entry.state = "released";
          restored.push(this.record(entry));
        }
      } catch (cause: unknown) {
        for (const entry of entries) {
          if (entry.count > 0) entry.state = "acquired";
        }
        errors.push(toModeError(cause, "suspend", modeEntry.mode));
      }
    }
    this.#suspended = this.hasSuspendedLeases();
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
    if (!this.hasSuspendedLeases()) return Object.freeze({ restored: [], errors: [] });
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    for (const modeEntry of this.#modes.values()) {
      if (modeEntry.count === 0 || !modeEntry.suspended) continue;
      const entries = this.entriesFor(modeEntry);
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "restoring";
      }
      try {
        await this.setMode(modeEntry.mode, true);
        modeEntry.suspended = false;
        for (const entry of entries) {
          if (entry.count === 0) continue;
          entry.suspended = false;
          entry.state = "acquired";
          restored.push(this.record(entry));
        }
      } catch (cause: unknown) {
        for (const entry of entries) {
          if (entry.count > 0) {
            entry.suspended = true;
            entry.state = "released";
          }
        }
        errors.push(toModeError(cause, "resume", modeEntry.mode));
      }
    }
    this.#suspended = this.hasSuspendedLeases();
    this.#epoch += 1n;
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  restoreAll(): Promise<ModeRestoreReport> {
    return this.enqueue(() => this.restoreAllExclusive());
  }

  private async restoreAllExclusive(): Promise<ModeRestoreReport> {
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    const modes = [...this.#modes.values()];
    for (let index = modes.length - 1; index >= 0; index -= 1) {
      const modeEntry = modes[index];
      if (modeEntry === undefined) continue;
      const entries = this.entriesFor(modeEntry);
      const needsRestore =
        modeEntry.count > 0 || entries.some((entry) => entry.state === "restoring");
      if (!needsRestore) continue;
      for (const entry of entries) {
        if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
      }
      try {
        await this.restoreMode(modeEntry);
        modeEntry.count = 0;
        modeEntry.suspended = false;
        for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
          const entry = entries[entryIndex];
          if (entry === undefined) continue;
          entry.count = 0;
          entry.suspended = false;
          entry.state = "released";
          restored.push(this.record(entry));
        }
      } catch (cause: unknown) {
        for (const entry of entries) {
          if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
        }
        errors.push(toModeError(cause, "restore", modeEntry.mode));
      }
    }
    this.#suspended = this.hasSuspendedLeases();
    if (restored.length > 0) this.#epoch += 1n;
    this.pruneReleased();
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  close(): Promise<ModeRestoreReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#closing = true;
    const operation = this.enqueue(async () => {
      if (this.#closed) return Object.freeze({ restored: [], errors: [] });
      const report = await this.restoreAllExclusive();
      if (report.errors.length === 0) this.#closed = true;
      return report;
    });
    this.#closeOperation = operation;
    void operation.then(
      (report) => {
        if (this.#closeOperation === operation && report.errors.length > 0) {
          this.#closeOperation = null;
        }
        return undefined;
      },
      () => {
        if (this.#closeOperation === operation) this.#closeOperation = null;
        return undefined;
      },
    );
    return operation;
  }

  private release(
    entry: LeaseEntry,
    modeEntry: ModeEntry,
    token: TokenState,
    surfaceId: string,
  ): Promise<ModeLeaseResult> {
    if (token.result !== null) return Promise.resolve(token.result);
    if (token.operation !== null) return token.operation;
    const operation = this.enqueue(() => this.releaseExclusive(entry, modeEntry, surfaceId));
    token.operation = operation.then((result) => {
      token.result = result;
      return result;
    });
    return token.operation;
  }

  private async releaseExclusive(
    entry: LeaseEntry,
    modeEntry: ModeEntry,
    surfaceId: string,
  ): Promise<ModeLeaseResult> {
    const currentModeEntry = this.findMode(modeEntry.mode);
    if (currentModeEntry !== modeEntry || !this.#entries.includes(entry)) {
      entry.count = 0;
      entry.suspended = false;
      entry.state = "released";
      return Object.freeze({
        mode: modeEntry.mode,
        surfaceId,
        restored: true,
        record: this.record(entry),
        error: null,
      });
    }
    if (entry.count > 0) entry.count -= 1;
    if (modeEntry.count > 0) modeEntry.count -= 1;
    if (modeEntry.count > 0) {
      entry.state = entry.count > 0 ? "acquired" : "released";
      entry.suspended = modeEntry.suspended;
      this.#epoch += 1n;
      const record = this.record(entry);
      if (entry.count === 0) this.removeEntry(entry);
      this.#suspended = this.hasSuspendedLeases();
      return Object.freeze({
        mode: modeEntry.mode,
        surfaceId,
        restored: false,
        record,
        error: null,
      });
    }
    if (modeEntry.suspended || entry.state === "released") {
      entry.suspended = false;
      entry.state = "released";
      this.removeEntry(entry);
      this.#suspended = this.hasSuspendedLeases();
      return Object.freeze({
        mode: modeEntry.mode,
        surfaceId,
        restored: true,
        record: this.record(entry),
        error: null,
      });
    }
    entry.state = "restoring";
    try {
      await this.restoreMode(modeEntry);
      modeEntry.suspended = false;
      entry.state = "released";
      entry.suspended = false;
      const record = this.record(entry);
      this.removeEntry(entry);
      this.#suspended = this.hasSuspendedLeases();
      return Object.freeze({
        mode: modeEntry.mode,
        surfaceId,
        restored: true,
        record,
        error: null,
      });
    } catch (cause: unknown) {
      const error = toModeError(cause, "release", modeEntry.mode);
      return Object.freeze({
        mode: modeEntry.mode,
        surfaceId,
        restored: false,
        record: this.record(entry),
        error,
      });
    } finally {
      this.#epoch += 1n;
    }
  }

  private async restoreMode(modeEntry: ModeEntry): Promise<void> {
    if (modeEntry.priorState === "enabled") {
      await this.setMode(modeEntry.mode, true);
      return;
    }
    await this.setMode(modeEntry.mode, false);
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

  private findEntry(modeEntry: ModeEntry | undefined, surfaceId: string): LeaseEntry | undefined {
    if (modeEntry === undefined) return undefined;
    return this.#entries.find(
      (entry) => entry.modeEntry === modeEntry && entry.surfaceId === surfaceId,
    );
  }

  private findMode(mode: TerminalMode): ModeEntry | undefined {
    return this.#modes.get(mode);
  }

  private entriesFor(modeEntry: ModeEntry): LeaseEntry[] {
    return this.#entries.filter((entry) => entry.modeEntry === modeEntry);
  }

  private hasUnsuspendedLeases(): boolean {
    return this.#entries.some((entry) => entry.count > 0 && !entry.suspended);
  }

  private hasSuspendedLeases(): boolean {
    return this.#entries.some((entry) => entry.count > 0 && entry.suspended);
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
    if (!this.#entries.some((candidate) => candidate.modeEntry === entry.modeEntry)) {
      this.#modes.delete(entry.modeEntry.mode);
    }
  }

  private pruneReleased(): void {
    for (let index = this.#entries.length - 1; index >= 0; index -= 1) {
      const entry = this.#entries[index];
      if (entry !== undefined && entry.count === 0 && entry.state === "released") {
        this.removeEntry(entry);
      }
    }
  }

  private record(entry: LeaseEntry): ModeLeaseRecord {
    return Object.freeze({
      mode: entry.modeEntry.mode,
      surfaceId: entry.surfaceId,
      surfaceKind: entry.surfaceKind,
      count: entry.count,
      priorState: entry.modeEntry.priorState,
      targetState: "enabled" as const,
      state: entry.state,
    });
  }

  private assertAcceptingAcquire(): void {
    if (this.#closed || this.#closing) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CLOSED",
        "an open mode manager",
        this.#closed ? "closed mode manager" : "closing mode manager",
        "create a new terminal session",
      );
    }
  }

  private assertNotClosed(): void {
    if (this.#closed) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CLOSED",
        "an open mode manager",
        "closed mode manager",
        "create a new terminal session",
      );
    }
  }

  private assertOpen(): void {
    if (this.#closed || this.#closing) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CLOSED",
        "an open mode manager",
        this.#closed ? "closed mode manager" : "closing mode manager",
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
