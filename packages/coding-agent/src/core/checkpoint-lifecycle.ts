/** Session-scoped checkpoint orchestration; UI/event transport stays outside core. */
import {
  canSnapshot,
  CheckpointStore,
  type CheckpointRow,
  type CheckpointCommandRunner,
  type CheckpointStatePath,
  type CheckpointStoreConfig,
  type RestoreFileOutcome,
  type SnapshotOutcome,
} from "./checkpoint-store.ts";
import type { CheckpointSessionEntryData } from "./checkpoint-session.ts";

export interface CheckpointStorePort {
  snapshot(trigger: string): Promise<SnapshotOutcome>;
  head(): Promise<string | undefined>;
  label(name: string, commit: string): Promise<void>;
  list(): Promise<CheckpointRow[]>;
  resolveRef(ref: string): Promise<string | undefined>;
  restoreFiles(commit: string): Promise<number>;
  restoreFile(file: string): Promise<RestoreFileOutcome>;
}

export interface CheckpointLifecycleOptions {
  readonly run: CheckpointCommandRunner;
  readonly config: (cwd: string) => CheckpointStoreConfig;
  readonly record: (data: CheckpointSessionEntryData) => void;
  /** Observes automatic snapshot failures without changing their nonblocking policy. */
  readonly onSnapshotFailure?: (diagnostic: CheckpointSnapshotFailureDiagnostic) => void;
  readonly statePath?: CheckpointStatePath;
  readonly createStore?: (cwd: string) => CheckpointStorePort;
}

/** Host capabilities required for automatic session checkpoints. */
export interface CheckpointLifecycleHost {
  readonly run: CheckpointCommandRunner;
  readonly config: (cwd: string) => CheckpointStoreConfig;
  /** Observes automatic snapshot failures without changing their nonblocking policy. */
  readonly onSnapshotFailure?: (diagnostic: CheckpointSnapshotFailureDiagnostic) => void;
  readonly statePath?: CheckpointStatePath;
  readonly createStore?: (cwd: string) => CheckpointStorePort;
}

export interface CheckpointSnapshotRequest {
  readonly cwd: string;
  readonly trigger: string;
  readonly entryId?: string;
}

/** A nonblocking automatic checkpoint failure with enough context to surface it safely. */
export interface CheckpointSnapshotFailureDiagnostic {
  readonly cwd: string;
  readonly trigger: string;
  readonly entryId?: string;
  readonly error: Error;
}

/** Checkpoint timing/state shared by tool calls, turns, and forks in one session. */
export class CheckpointLifecycle {
  readonly #record: (data: CheckpointSessionEntryData) => void;
  readonly #onSnapshotFailure:
    | ((diagnostic: CheckpointSnapshotFailureDiagnostic) => void)
    | undefined;
  readonly #createStore: (cwd: string) => CheckpointStorePort;
  readonly #stores = new Map<string, CheckpointStorePort>();
  readonly #preTurnCommits = new Map<string, string | undefined>();

  constructor(options: CheckpointLifecycleOptions) {
    this.#record = options.record;
    this.#onSnapshotFailure = options.onSnapshotFailure;
    this.#createStore =
      options.createStore ??
      ((cwd) =>
        new CheckpointStore(options.run, cwd, () => options.config(cwd), options.statePath));
  }

  storeFor(cwd: string): CheckpointStorePort {
    const existing = this.#stores.get(cwd);
    if (existing !== undefined) return existing;
    const created = this.#createStore(cwd);
    this.#stores.set(cwd, created);
    return created;
  }

  /** Manual snapshot keeps its error so caller can report a useful diagnostic. */
  async snapshot(request: CheckpointSnapshotRequest): Promise<SnapshotOutcome | undefined> {
    if (!canSnapshot(request.cwd)) return undefined;
    const outcome = await this.storeFor(request.cwd).snapshot(request.trigger);
    if (outcome.kind === "committed") {
      this.#record({
        commit: outcome.commit,
        trigger: request.trigger,
        ...(request.entryId === undefined ? {} : { entryId: request.entryId }),
      });
    }
    return outcome;
  }

  async onTurnStart(cwd: string, entryId?: string): Promise<void> {
    const outcome = await this.#safeSnapshot({
      cwd,
      trigger: "turn start",
      ...(entryId === undefined ? {} : { entryId }),
    });
    const commit =
      outcome?.kind === "committed" ? outcome.commit : await this.#headAfterSnapshot(cwd, outcome);
    this.#preTurnCommits.set(cwd, commit);
    if (commit !== undefined && outcome?.kind !== "committed") {
      this.#record({
        commit,
        trigger: "turn start",
        ...(entryId === undefined ? {} : { entryId }),
      });
    }
  }

  async onBeforeFork(cwd: string, entryId: string): Promise<void> {
    await this.#safeSnapshot({ cwd, trigger: "fork", entryId });
  }

  preTurnCommit(cwd: string): string | undefined {
    return this.#preTurnCommits.get(cwd);
  }

  async onSuccessfulToolResult(
    request: CheckpointSnapshotRequest,
  ): Promise<SnapshotOutcome | undefined> {
    return this.#safeSnapshot(request);
  }

  async #safeSnapshot(request: CheckpointSnapshotRequest): Promise<SnapshotOutcome | undefined> {
    try {
      return await this.snapshot(request);
    } catch (error) {
      this.#onSnapshotFailure?.({
        cwd: request.cwd,
        trigger: request.trigger,
        ...(request.entryId === undefined ? {} : { entryId: request.entryId }),
        error: error instanceof Error ? error : new Error(String(error)),
      });
      return undefined;
    }
  }

  async #headAfterSnapshot(
    cwd: string,
    outcome: SnapshotOutcome | undefined,
  ): Promise<string | undefined> {
    if (outcome === undefined) return undefined;
    try {
      return await this.storeFor(cwd).head();
    } catch {
      return undefined;
    }
  }
}
