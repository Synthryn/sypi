import {
  ModeLeaseError,
  NOOP_MODE_CONTROLLER,
  type ModeController,
  type ModeLeaseRecord,
  type ModeLeaseRequest,
  type ModeLeaseResult,
  type ModeLeaseSnapshot,
  type ModeLeaseState,
  type ModeLeaseToken,
  type ModePriorState,
  type ModeRestoreReport,
  type ModeSurfaceKind,
  type TerminalMode,
} from "./mode-lease-types.ts";
import {
  closedModeError,
  isPromiseLike,
  pendingModeOperationError,
  toModeError,
  validateRequest,
} from "./mode-lease-helpers.ts";

export {
  ModeLeaseError,
  NOOP_MODE_CONTROLLER,
  type ModeController,
  type ModeLeaseErrorCode,
  type ModeLeaseRecord,
  type ModeLeaseRequest,
  type ModeLeaseResult,
  type ModeLeaseSnapshot,
  type ModeLeaseState,
  type ModeLeaseToken,
  type ModePriorState,
  type ModeRestoreReport,
  type ModeSurfaceKind,
  type TerminalMode,
} from "./mode-lease-types.ts";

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
  #activeOperations = 0;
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

  /**
   * Acquire a lease without yielding to the microtask queue.
   *
   * Node's stdio boundary has synchronous open/close methods for compatibility
   * with stream handles.  Its controller is synchronous, so keeping this
   * narrow path here lets that boundary use the same physical lease manager as
   * the asynchronous session without opening a second mode owner.
   */
  acquireSync(mode: TerminalMode, request: ModeLeaseRequest): ModeLeaseToken {
    this.assertAcceptingAcquire();
    validateRequest(mode, request);
    this.assertSynchronous();
    return this.acquireExclusiveSync(mode, request);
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

  private acquireExclusiveSync(mode: TerminalMode, request: ModeLeaseRequest): ModeLeaseToken {
    this.assertNotClosed();
    if (this.#suspended) {
      const report = this.resumeExclusiveSync();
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
        const priorState = this.readModeSync(mode);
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
      throw new ModeLeaseError(
        "SYTUI_MODE_CONTROLLER_FAILURE",
        "a tracked terminal mode",
        mode,
        "restore the mode manager through a fresh terminal route",
      );
    }
    if (modeEntry.count === 0 && !modeEntry.suspended) {
      this.setModeSync(modeEntry.mode, true);
    }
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

  /** Restore all active physical modes synchronously for a signal boundary. */
  suspendSync(): ModeRestoreReport {
    this.assertOpen();
    this.assertSynchronous();
    return this.suspendExclusiveSync();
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

  private suspendExclusiveSync(): ModeRestoreReport {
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
        this.restoreModeSyncPhysical(modeEntry);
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

  /** Re-enable suspended physical modes synchronously for a signal boundary. */
  resumeSync(): ModeRestoreReport {
    this.assertOpen();
    this.assertSynchronous();
    return this.resumeExclusiveSync();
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

  private resumeExclusiveSync(): ModeRestoreReport {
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
        this.setModeSync(modeEntry.mode, true);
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

  /**
   * Restore one physical mode and release every logical lease for it.
   *
   * This is intentionally separate from `restoreAll`: a synchronous stream
   * close needs to keep raw-mode failures distinguishable from output-mode
   * failures while still using this manager as the sole owner.
   */
  restoreModeSync(mode: TerminalMode): ModeRestoreReport {
    if (this.#closed) return Object.freeze({ restored: [], errors: [] });
    this.assertSynchronous();
    return this.restoreModeExclusiveSync(mode);
  }

  /** Complete a manager close without yielding for synchronous stream APIs. */
  closeSync(): ModeRestoreReport {
    if (this.#closed) return Object.freeze({ restored: [], errors: [] });
    this.assertSynchronous();
    this.#closing = true;
    const report = this.restoreAllSync();
    if (report.errors.length === 0) this.#closed = true;
    return report;
  }

  private restoreAllSync(): ModeRestoreReport {
    const restored: ModeLeaseRecord[] = [];
    const errors: ModeLeaseError[] = [];
    const modes = [...this.#modes.values()];
    for (let index = modes.length - 1; index >= 0; index -= 1) {
      const modeEntry = modes[index];
      if (modeEntry === undefined) continue;
      const report = this.restoreModeEntrySync(modeEntry, "restore");
      restored.push(...report.restored);
      errors.push(...report.errors);
    }
    this.#suspended = this.hasSuspendedLeases();
    if (restored.length > 0) this.#epoch += 1n;
    this.pruneReleased();
    return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
  }

  private restoreModeExclusiveSync(mode: TerminalMode): ModeRestoreReport {
    const modeEntry = this.findMode(mode);
    if (modeEntry === undefined) return Object.freeze({ restored: [], errors: [] });
    const report = this.restoreModeEntrySync(modeEntry, "restore");
    this.#suspended = this.hasSuspendedLeases();
    if (report.restored.length > 0) this.#epoch += 1n;
    this.pruneReleased();
    return report;
  }

  private restoreModeEntrySync(modeEntry: ModeEntry, operation: "restore"): ModeRestoreReport {
    const entries = this.entriesFor(modeEntry);
    const needsRestore =
      modeEntry.count > 0 || entries.some((entry) => entry.state === "restoring");
    if (!needsRestore) return Object.freeze({ restored: [], errors: [] });
    for (const entry of entries) {
      if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
    }
    try {
      if (!modeEntry.suspended) this.restoreModeSyncPhysical(modeEntry);
      modeEntry.count = 0;
      modeEntry.suspended = false;
      const restored: ModeLeaseRecord[] = [];
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index];
        if (entry === undefined) continue;
        entry.count = 0;
        entry.suspended = false;
        entry.state = "released";
        restored.push(this.record(entry));
      }
      return Object.freeze({ restored: Object.freeze(restored), errors: [] });
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
      }
      return Object.freeze({
        restored: [],
        errors: Object.freeze([toModeError(cause, operation, modeEntry.mode)]),
      });
    }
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

  private readModeSync(mode: TerminalMode): ModePriorState {
    try {
      const state = this.#controller.read(mode);
      if (isPromiseLike(state)) {
        throw new ModeLeaseError(
          "SYTUI_MODE_CONTROLLER_FAILURE",
          "a synchronous mode controller",
          `${mode} controller returned a promise`,
          "use acquire() for asynchronous mode controllers",
        );
      }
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

  private setModeSync(mode: TerminalMode, enabled: boolean): void {
    try {
      const result = this.#controller.set(mode, enabled);
      if (isPromiseLike(result)) {
        throw new ModeLeaseError(
          "SYTUI_MODE_CONTROLLER_FAILURE",
          "a synchronous mode controller",
          `${mode} controller returned a promise`,
          "use acquire() for asynchronous mode controllers",
        );
      }
    } catch (cause: unknown) {
      throw toModeError(cause, enabled ? "acquire" : "restore", mode);
    }
  }

  private restoreModeSyncPhysical(modeEntry: ModeEntry): void {
    if (modeEntry.priorState === "enabled") {
      this.setModeSync(modeEntry.mode, true);
      return;
    }
    this.setModeSync(modeEntry.mode, false);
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
    this.#activeOperations += 1;
    const run = this.#operationTail.then(operation, operation);
    this.#operationTail = run.then(
      () => {
        this.#activeOperations -= 1;
        return undefined;
      },
      () => {
        this.#activeOperations -= 1;
        return undefined;
      },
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
    if (this.#closed || this.#closing)
      throw closedModeError(this.#closed ? "closed mode manager" : "closing mode manager");
  }

  private assertNotClosed(): void {
    if (this.#closed) throw closedModeError("closed mode manager");
  }

  private assertOpen(): void {
    if (this.#closed || this.#closing)
      throw closedModeError(this.#closed ? "closed mode manager" : "closing mode manager");
  }

  private assertSynchronous(): void {
    if (this.#activeOperations > 0) throw pendingModeOperationError();
  }
}
