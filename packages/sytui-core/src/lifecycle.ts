import type { ContractError, JsonObject, JsonValue } from "@sytui/spec";

import { SemanticHost, type CommittedScene } from "./index.ts";

export const DEFAULT_RETAINED_QUEUE_CAPACITY = 64;
export const MAX_RETAINED_QUEUE_CAPACITY = 4096;
export const MAX_RETAINED_HIT_REGIONS = 65_536;

export type RetainedHostPhase =
  | "new"
  | "opening"
  | "active"
  | "closing"
  | "closed"
  | "desynchronized"
  | "recovering";

export type RetainedRecoveryState = "none" | "full-frame-required" | "reconciling" | "restored";

export type RetainedCloseReason = "cancelled" | "dispose" | "failure" | "normal";

export interface RetainedViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface RetainedSceneState {
  readonly canonicalJson: string;
  readonly focusableNodeIds: readonly string[];
  readonly ids: Readonly<{
    readonly actionIds: readonly string[];
    readonly nodeIds: readonly string[];
    readonly surfaceIds: readonly string[];
  }>;
  readonly invalidationEpoch: string;
  readonly revision: string;
  readonly semanticHash: string;
  readonly sessionGeneration: string;
  readonly value: JsonValue;
}

export interface RetainedFocusState {
  readonly epoch: string;
  readonly focusedNodeId: string | null;
}

export interface RetainedHitRegionInput {
  readonly nodeId: bigint;
  readonly surfaceId: bigint;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface RetainedHitRegion {
  readonly nodeId: string;
  readonly surfaceId: string;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface RetainedHitMapState {
  readonly epoch: string;
  readonly regions: readonly RetainedHitRegion[];
  readonly revision: string | null;
}

export type RetainedInputRoute = "keyboard" | "pointer" | "programmatic";

export type RetainedInvalidationReason =
  | "capability-change"
  | "explicit"
  | "profile-change"
  | "route-change";

export type RetainedSchedulerInput =
  | Readonly<{
      readonly kind: "command";
      readonly commandId: string;
      readonly inputRoute: RetainedInputRoute;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly columns: number;
      readonly rows: number;
    }>
  | Readonly<{
      readonly kind: "pointer-motion";
      readonly column: number;
      readonly row: number;
      readonly dragActive: boolean;
    }>
  | Readonly<{
      readonly kind: "invalidation";
      readonly reason: RetainedInvalidationReason;
    }>;

export type RetainedQueuedWork =
  | Readonly<{
      readonly kind: "scene-commit";
      readonly sequence: string;
      readonly revision: string;
      readonly invalidationEpoch: string;
    }>
  | Readonly<{
      readonly kind: "command";
      readonly sequence: string;
      readonly commandId: string;
      readonly inputRoute: RetainedInputRoute;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly sequence: string;
      readonly columns: number;
      readonly rows: number;
    }>
  | Readonly<{
      readonly kind: "pointer-motion";
      readonly sequence: string;
      readonly column: number;
      readonly row: number;
      readonly dragActive: boolean;
    }>
  | Readonly<{
      readonly kind: "invalidation";
      readonly sequence: string;
      readonly reason: RetainedInvalidationReason;
    }>;

export interface RetainedFrameBuild {
  readonly buildId: string;
  readonly invalidationEpoch: string;
  readonly revision: string;
  readonly status: "building";
}

export interface RetainedFrameCancellation {
  readonly buildId: string;
  readonly reason: string;
}

export interface RetainedSchedulerState {
  readonly activeBuild: RetainedFrameBuild | null;
  readonly capacity: number;
  readonly lastCancellation: RetainedFrameCancellation | null;
  readonly lastCompletedBuildId: string | null;
  readonly nextBuildId: string;
  readonly nextSequence: string;
  readonly queue: readonly RetainedQueuedWork[];
}

export interface RetainedCommandState {
  readonly commandId: string;
  readonly inputRoute: RetainedInputRoute;
  readonly sequence: string;
}

export interface RetainedPointerState {
  readonly column: number;
  readonly dragActive: boolean;
  readonly row: number;
  readonly sequence: string;
}

export interface RetainedHostState {
  readonly closeReason: RetainedCloseReason | null;
  readonly committed: RetainedSceneState | null;
  readonly disposed: boolean;
  readonly focus: RetainedFocusState;
  readonly hitMap: RetainedHitMapState;
  readonly invalidationEpoch: string;
  readonly lastCommand: RetainedCommandState | null;
  readonly lastPointer: RetainedPointerState | null;
  readonly phase: RetainedHostPhase;
  readonly recoveryState: RetainedRecoveryState;
  readonly resizeEpoch: string;
  readonly routeGeneration: string;
  readonly scheduler: RetainedSchedulerState;
  readonly sessionGeneration: string;
  readonly viewport: RetainedViewport;
}

export type RetainedHostErrorCode =
  | "SYTUI_HOST_BUILD_ACTIVE"
  | "SYTUI_HOST_BUILD_NOT_ACTIVE"
  | "SYTUI_HOST_CLOSED"
  | "SYTUI_HOST_DISPOSED"
  | "SYTUI_HOST_FOCUS_INVALID"
  | "SYTUI_HOST_HIT_MAP_INVALID"
  | "SYTUI_HOST_INVALID_TRANSITION"
  | "SYTUI_HOST_NO_SCENE"
  | "SYTUI_HOST_NOT_OPEN"
  | "SYTUI_HOST_QUEUE_FULL"
  | "SYTUI_HOST_QUEUE_PENDING"
  | "SYTUI_HOST_RECOVERY_REQUIRED"
  | "SYTUI_HOST_RESTART_INVALID"
  | "SYTUI_HOST_STALE_BUILD";

export type RetainedHostOperation =
  | "host.open"
  | "host.admit"
  | "host.enqueue"
  | "host.reduce"
  | "host.focus"
  | "host.hit-map"
  | "host.frame-build"
  | "host.desynchronize"
  | "host.recover"
  | "host.close"
  | "host.dispose"
  | "host.restart";

export interface RetainedHostError {
  readonly code: RetainedHostErrorCode;
  readonly class:
    | "cancelled"
    | "host-failure"
    | "invalid-input"
    | "resource-limit"
    | "terminal-desynchronized";
  readonly operation: RetainedHostOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly terminalOutcome: "cancelled" | "desynchronized" | "failed" | "rejected";
  readonly contractId: "sytui.core";
  readonly contractRevision: "0.2";
  readonly generation: string;
  readonly redacted: true;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export type RetainedHostResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ContractError | RetainedHostError }>;

export interface RetainedQueueReceipt {
  readonly queueSize: number;
  readonly sequence: string;
  readonly status: "admitted" | "coalesced";
  readonly work: RetainedQueuedWork;
}

export interface RetainedReductionReceipt {
  readonly processed: RetainedQueuedWork | null;
  readonly state: RetainedHostState;
}

export interface RetainedSceneAdmissionReceipt {
  readonly queue: RetainedQueueReceipt;
  readonly scene: RetainedSceneState;
  readonly state: RetainedHostState;
}

export interface RetainedFrameBuildReceipt {
  readonly build: RetainedFrameBuild;
  readonly restarted: boolean;
  readonly state: RetainedHostState;
}

export interface RetainedCancellationReceipt {
  readonly alreadyCancelled: boolean;
  readonly cancellation: RetainedFrameCancellation | null;
  readonly state: RetainedHostState;
}

export interface RetainedCloseReceipt {
  readonly alreadyClosed: boolean;
  readonly reason: RetainedCloseReason;
  readonly state: RetainedHostState;
}

export type RetainedHostEvent =
  | Readonly<{ readonly kind: "open-started" }>
  | Readonly<{ readonly kind: "open-completed" }>
  | Readonly<{ readonly kind: "scene-admitted"; readonly scene: RetainedSceneState }>
  | Readonly<{ readonly kind: "work-enqueued"; readonly input: RetainedSchedulerInput }>
  | Readonly<{ readonly kind: "work-reduced" }>
  | Readonly<{ readonly kind: "focus-changed"; readonly nodeId: string | null }>
  | Readonly<{
      readonly kind: "hit-map-replaced";
      readonly regions: readonly RetainedHitRegion[];
      readonly revision: string;
    }>
  | Readonly<{ readonly kind: "frame-build-started" }>
  | Readonly<{ readonly kind: "frame-build-restarted"; readonly reason: string }>
  | Readonly<{ readonly kind: "frame-build-cancelled"; readonly reason: string }>
  | Readonly<{ readonly kind: "frame-build-completed"; readonly buildId: string }>
  | Readonly<{ readonly kind: "desynchronized"; readonly reason: string }>
  | Readonly<{ readonly kind: "recovery-started" }>
  | Readonly<{ readonly kind: "recovery-completed" }>
  | Readonly<{ readonly kind: "close-started"; readonly reason: RetainedCloseReason }>
  | Readonly<{ readonly kind: "close-completed" }>
  | Readonly<{
      readonly kind: "restarted";
      readonly sessionGeneration: string;
    }>
  | Readonly<{ readonly kind: "disposed" }>;

export interface RetainedHostOptions {
  readonly queueCapacity?: number;
  readonly viewport?: RetainedViewport;
}

export class RetainedHost {
  #semantic: SemanticHost;
  #state: RetainedHostState;

  constructor(sessionGeneration: bigint, options: RetainedHostOptions = {}) {
    const generation = validateGenerationOrThrow(sessionGeneration);
    this.#semantic = new SemanticHost(sessionGeneration);
    this.#state = createRetainedHostState(generation, options);
  }

  get state(): RetainedHostState {
    return this.#state;
  }

  beginOpen(): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "open-started" });
  }

  finishOpen(): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "open-completed" });
  }

  open(): RetainedHostResult<RetainedHostState> {
    const started = this.beginOpen();
    if (!started.ok) return started;
    return this.finishOpen();
  }

  admitScene(candidate: unknown): RetainedHostResult<RetainedSceneAdmissionReceipt> {
    const ready = requireActive(this.#state, "host.admit");
    if (!ready.ok) return ready;
    const capacity = requireLosslessCapacity(this.#state, "host.admit");
    if (!capacity.ok) return capacity;
    const admitted = this.#semantic.replaceScene(candidate);
    if (!admitted.ok) return admitted;
    const scene = projectCommittedScene(admitted.value);
    const reduced = reduceRetainedHostState(this.#state, { kind: "scene-admitted", scene });
    if (!reduced.ok) return reduced;
    this.#state = reduced.value;
    const work = lastQueuedWork(this.#state);
    return retainedSuccess({
      scene,
      queue: queueReceipt("admitted", work, this.#state.scheduler.queue.length),
      state: this.#state,
    });
  }

  enqueue(input: RetainedSchedulerInput): RetainedHostResult<RetainedQueueReceipt> {
    const before = this.#state.scheduler.queue;
    const reduced = this.#apply({ kind: "work-enqueued", input });
    if (!reduced.ok) return reduced;
    const work = findEnqueuedWork(before, reduced.value.scheduler.queue, input.kind);
    const status =
      reduced.value.scheduler.queue.length === before.length ? "coalesced" : "admitted";
    return retainedSuccess(queueReceipt(status, work, reduced.value.scheduler.queue.length));
  }

  reduceNext(): RetainedHostResult<RetainedReductionReceipt> {
    const processed = this.#state.scheduler.queue[0] ?? null;
    const reduced = this.#apply({ kind: "work-reduced" });
    if (!reduced.ok) return reduced;
    return retainedSuccess({ processed, state: reduced.value });
  }

  setFocus(nodeId: bigint | null): RetainedHostResult<RetainedFocusState> {
    const reduced = this.#apply({
      kind: "focus-changed",
      nodeId: nodeId === null ? null : validateGenerationOrThrow(nodeId),
    });
    if (!reduced.ok) return reduced;
    return retainedSuccess(reduced.value.focus);
  }

  replaceHitMap(
    revision: bigint,
    regions: readonly RetainedHitRegionInput[],
  ): RetainedHostResult<RetainedHitMapState> {
    const normalized = normalizeHitRegions(this.#state, revision, regions);
    if (!normalized.ok) return normalized;
    const reduced = this.#apply({
      kind: "hit-map-replaced",
      revision: revision.toString(),
      regions: normalized.value,
    });
    if (!reduced.ok) return reduced;
    return retainedSuccess(reduced.value.hitMap);
  }

  beginFrameBuild(): RetainedHostResult<RetainedFrameBuildReceipt> {
    const reduced = this.#apply({ kind: "frame-build-started" });
    if (!reduced.ok) return reduced;
    return retainedSuccess({
      build: requireActiveBuild(reduced.value),
      restarted: false,
      state: reduced.value,
    });
  }

  restartFrameBuild(reason: string): RetainedHostResult<RetainedFrameBuildReceipt> {
    const reduced = this.#apply({
      kind: "frame-build-restarted",
      reason: normalizeReasonOrThrow(reason),
    });
    if (!reduced.ok) return reduced;
    return retainedSuccess({
      build: requireActiveBuild(reduced.value),
      restarted: true,
      state: reduced.value,
    });
  }

  cancelFrameBuild(reason: string): RetainedHostResult<RetainedCancellationReceipt> {
    const active = this.#state.scheduler.activeBuild;
    const reduced = this.#apply({
      kind: "frame-build-cancelled",
      reason: normalizeReasonOrThrow(reason),
    });
    if (!reduced.ok) return reduced;
    return retainedSuccess({
      alreadyCancelled: active === null,
      cancellation: active === null ? null : reduced.value.scheduler.lastCancellation,
      state: reduced.value,
    });
  }

  completeFrameBuild(buildId: string): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "frame-build-completed", buildId });
  }

  desynchronize(reason: string): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "desynchronized", reason: normalizeReasonOrThrow(reason) });
  }

  beginRecovery(): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "recovery-started" });
  }

  finishRecovery(): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "recovery-completed" });
  }

  beginClose(reason: RetainedCloseReason = "normal"): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "close-started", reason });
  }

  finishClose(): RetainedHostResult<RetainedHostState> {
    return this.#apply({ kind: "close-completed" });
  }

  close(reason: RetainedCloseReason = "normal"): RetainedHostResult<RetainedCloseReceipt> {
    const alreadyClosed = this.#state.phase === "closed";
    const started = this.beginClose(reason);
    if (!started.ok) return started;
    const completed = this.finishClose();
    if (!completed.ok) return completed;
    return retainedSuccess({
      alreadyClosed,
      reason: completed.value.closeReason ?? reason,
      state: completed.value,
    });
  }

  fail(): RetainedHostResult<RetainedCloseReceipt> {
    return this.close("failure");
  }

  dispose(): RetainedHostResult<RetainedCloseReceipt> {
    const alreadyClosed = this.#state.disposed;
    const disposed = this.#apply({ kind: "disposed" });
    if (!disposed.ok) return disposed;
    return retainedSuccess({
      alreadyClosed,
      reason: disposed.value.closeReason ?? "dispose",
      state: disposed.value,
    });
  }

  restart(sessionGeneration: bigint): RetainedHostResult<RetainedHostState> {
    const generation = validateGenerationOrThrow(sessionGeneration);
    const restarted = this.#apply({ kind: "restarted", sessionGeneration: generation });
    if (!restarted.ok) return restarted;
    this.#semantic = new SemanticHost(sessionGeneration);
    return restarted;
  }

  #apply(event: RetainedHostEvent): RetainedHostResult<RetainedHostState> {
    const reduced = reduceRetainedHostState(this.#state, event);
    if (reduced.ok) this.#state = reduced.value;
    return reduced;
  }
}

export function createRetainedHost(
  sessionGeneration: bigint,
  options: RetainedHostOptions = {},
): RetainedHost {
  return new RetainedHost(sessionGeneration, options);
}

export function createRetainedHostState(
  sessionGeneration: string,
  options: RetainedHostOptions = {},
): RetainedHostState {
  const capacity = validateQueueCapacityOrThrow(
    options.queueCapacity ?? DEFAULT_RETAINED_QUEUE_CAPACITY,
  );
  const viewport = validateViewportOrThrow(options.viewport ?? { columns: 80, rows: 24 });
  return freezeRetainedState({
    closeReason: null,
    committed: null,
    disposed: false,
    focus: Object.freeze({ epoch: "0", focusedNodeId: null }),
    hitMap: emptyHitMap(),
    invalidationEpoch: "0",
    lastCommand: null,
    lastPointer: null,
    phase: "new",
    recoveryState: "none",
    resizeEpoch: "0",
    routeGeneration: "0",
    scheduler: emptyScheduler(capacity),
    sessionGeneration,
    viewport,
  });
}

export function reduceRetainedHostState(
  state: RetainedHostState,
  event: RetainedHostEvent,
): RetainedHostResult<RetainedHostState> {
  switch (event.kind) {
    case "open-started":
      return reduceOpenStarted(state);
    case "open-completed":
      return reduceOpenCompleted(state);
    case "scene-admitted":
      return reduceSceneAdmitted(state, event.scene);
    case "work-enqueued":
      return reduceWorkEnqueued(state, event.input);
    case "work-reduced":
      return reduceWork(state);
    case "focus-changed":
      return reduceFocus(state, event.nodeId);
    case "hit-map-replaced":
      return reduceHitMap(state, event.revision, event.regions);
    case "frame-build-started":
      return reduceFrameBuildStarted(state, false, "started");
    case "frame-build-restarted":
      return reduceFrameBuildStarted(state, true, event.reason);
    case "frame-build-cancelled":
      return reduceFrameBuildCancelled(state, event.reason);
    case "frame-build-completed":
      return reduceFrameBuildCompleted(state, event.buildId);
    case "desynchronized":
      return reduceDesynchronized(state, event.reason);
    case "recovery-started":
      return reduceRecoveryStarted(state);
    case "recovery-completed":
      return reduceRecoveryCompleted(state);
    case "close-started":
      return reduceCloseStarted(state, event.reason, false);
    case "close-completed":
      return reduceCloseCompleted(state);
    case "restarted":
      return reduceRestarted(state, event.sessionGeneration);
    case "disposed":
      return reduceDisposed(state);
  }
}

function reduceOpenStarted(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.phase === "opening") return retainedSuccess(state);
  if (state.phase !== "new") {
    return transitionFailure(state, "host.open", "new", state.phase, "start a fresh host session");
  }
  return retainedSuccess(freezeRetainedState({ ...state, phase: "opening" }));
}

function reduceOpenCompleted(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.phase === "active") return retainedSuccess(state);
  if (state.phase !== "opening") {
    return transitionFailure(
      state,
      "host.open",
      "opening",
      state.phase,
      "begin opening before activating the host",
    );
  }
  return retainedSuccess(freezeRetainedState({ ...state, phase: "active" }));
}

function reduceSceneAdmitted(
  state: RetainedHostState,
  scene: RetainedSceneState,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.admit");
  if (!ready.ok) return ready;
  const capacity = requireLosslessCapacity(state, "host.admit");
  if (!capacity.ok) return capacity;
  const sequence = state.scheduler.nextSequence;
  const work: RetainedQueuedWork = Object.freeze({
    kind: "scene-commit",
    sequence,
    revision: scene.revision,
    invalidationEpoch: scene.invalidationEpoch,
  });
  const focusedNodeId = state.focus.focusedNodeId;
  const nextFocus =
    focusedNodeId === null || scene.focusableNodeIds.includes(focusedNodeId)
      ? state.focus
      : Object.freeze({ epoch: increment(state.focus.epoch), focusedNodeId: null });
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      committed: scene,
      focus: nextFocus,
      hitMap: emptyHitMap(increment(state.hitMap.epoch)),
      invalidationEpoch: scene.invalidationEpoch,
      recoveryState: state.recoveryState === "restored" ? "none" : state.recoveryState,
      scheduler: Object.freeze({
        ...state.scheduler,
        nextSequence: increment(sequence),
        queue: Object.freeze([...state.scheduler.queue, work]),
      }),
    }),
  );
}

function reduceWorkEnqueued(
  state: RetainedHostState,
  input: RetainedSchedulerInput,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.enqueue");
  if (!ready.ok) return ready;
  const checked = validateSchedulerInput(state, input);
  if (!checked.ok) return checked;
  const sequence = state.scheduler.nextSequence;
  const work = queueWork(sequence, input);
  const coalescedIndex = findCoalescedIndex(state.scheduler.queue, work);
  if (coalescedIndex >= 0) {
    const queue = state.scheduler.queue.map((candidate, index) =>
      index === coalescedIndex ? work : candidate,
    );
    return retainedSuccess(
      freezeRetainedState({
        ...state,
        scheduler: Object.freeze({
          ...state.scheduler,
          nextSequence: increment(sequence),
          queue: Object.freeze(queue),
        }),
      }),
    );
  }
  const capacity = requireLosslessCapacity(state, "host.enqueue");
  if (!capacity.ok) return capacity;
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      scheduler: Object.freeze({
        ...state.scheduler,
        nextSequence: increment(sequence),
        queue: Object.freeze([...state.scheduler.queue, work]),
      }),
    }),
  );
}

function reduceWork(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.reduce");
  if (!ready.ok) return ready;
  const work = state.scheduler.queue[0];
  if (work === undefined) return retainedSuccess(state);
  const queue = Object.freeze(state.scheduler.queue.slice(1));
  const scheduler = Object.freeze({ ...state.scheduler, queue });
  switch (work.kind) {
    case "scene-commit":
      return retainedSuccess(freezeRetainedState({ ...state, scheduler }));
    case "command":
      return retainedSuccess(
        freezeRetainedState({
          ...state,
          lastCommand: Object.freeze({
            commandId: work.commandId,
            inputRoute: work.inputRoute,
            sequence: work.sequence,
          }),
          scheduler,
        }),
      );
    case "resize":
      return retainedSuccess(
        freezeRetainedState({
          ...state,
          hitMap: emptyHitMap(increment(state.hitMap.epoch)),
          invalidationEpoch: increment(state.invalidationEpoch),
          resizeEpoch: increment(state.resizeEpoch),
          scheduler,
          viewport: Object.freeze({ columns: work.columns, rows: work.rows }),
        }),
      );
    case "pointer-motion":
      return retainedSuccess(
        freezeRetainedState({
          ...state,
          lastPointer: Object.freeze({
            column: work.column,
            dragActive: work.dragActive,
            row: work.row,
            sequence: work.sequence,
          }),
          scheduler,
        }),
      );
    case "invalidation":
      return retainedSuccess(
        freezeRetainedState({
          ...state,
          invalidationEpoch: increment(state.invalidationEpoch),
          scheduler,
        }),
      );
  }
}

function reduceFocus(
  state: RetainedHostState,
  nodeId: string | null,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.focus");
  if (!ready.ok) return ready;
  if (nodeId !== null && !state.committed?.focusableNodeIds.includes(nodeId)) {
    return retainedFailure(
      state,
      "SYTUI_HOST_FOCUS_INVALID",
      "invalid-input",
      "host.focus",
      "an active focusable node ID or null",
      `node ${nodeId}`,
      "select a focusable node from the committed scene",
      "rejected",
    );
  }
  if (nodeId === state.focus.focusedNodeId) return retainedSuccess(state);
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      focus: Object.freeze({ epoch: increment(state.focus.epoch), focusedNodeId: nodeId }),
    }),
  );
}

function reduceHitMap(
  state: RetainedHostState,
  revision: string,
  regions: readonly RetainedHitRegion[],
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.hit-map");
  if (!ready.ok) return ready;
  if (revision !== state.committed?.revision) {
    return retainedFailure(
      state,
      "SYTUI_HOST_HIT_MAP_INVALID",
      "invalid-input",
      "host.hit-map",
      `hit map revision ${state.committed?.revision ?? "none"}`,
      `hit map revision ${revision}`,
      "build the hit map from the current committed scene",
      "rejected",
    );
  }
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      hitMap: Object.freeze({
        epoch: increment(state.hitMap.epoch),
        regions: Object.freeze(regions.map((region) => Object.freeze({ ...region }))),
        revision,
      }),
    }),
  );
}

function reduceFrameBuildStarted(
  state: RetainedHostState,
  restart: boolean,
  reason: string,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.frame-build");
  if (!ready.ok) return ready;
  if (state.committed === null) {
    return retainedFailure(
      state,
      "SYTUI_HOST_NO_SCENE",
      "host-failure",
      "host.frame-build",
      "a committed scene",
      "no committed scene",
      "admit one complete scene before building a frame",
      "rejected",
    );
  }
  if (state.scheduler.queue.length > 0) {
    return retainedFailure(
      state,
      "SYTUI_HOST_QUEUE_PENDING",
      "host-failure",
      "host.frame-build",
      "an empty ingress queue",
      `${state.scheduler.queue.length} queued work items`,
      "reduce admitted work before starting the frame build",
      "rejected",
    );
  }
  const active = state.scheduler.activeBuild;
  if (active !== null && !restart) {
    return retainedFailure(
      state,
      "SYTUI_HOST_BUILD_ACTIVE",
      "host-failure",
      "host.frame-build",
      "at most one active frame build",
      `active build ${active.buildId}`,
      "complete, cancel, or restart the active build",
      "rejected",
    );
  }
  const buildId = state.scheduler.nextBuildId;
  const cancellation =
    active === null
      ? state.scheduler.lastCancellation
      : Object.freeze({ buildId: active.buildId, reason });
  const build = Object.freeze({
    buildId,
    invalidationEpoch: state.invalidationEpoch,
    revision: state.committed.revision,
    status: "building" as const,
  });
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      scheduler: Object.freeze({
        ...state.scheduler,
        activeBuild: build,
        lastCancellation: cancellation,
        nextBuildId: increment(buildId),
      }),
    }),
  );
}

function reduceFrameBuildCancelled(
  state: RetainedHostState,
  reason: string,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.frame-build");
  if (!ready.ok) return ready;
  const active = state.scheduler.activeBuild;
  if (active === null) return retainedSuccess(state);
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      scheduler: Object.freeze({
        ...state.scheduler,
        activeBuild: null,
        lastCancellation: Object.freeze({ buildId: active.buildId, reason }),
      }),
    }),
  );
}

function reduceFrameBuildCompleted(
  state: RetainedHostState,
  buildId: string,
): RetainedHostResult<RetainedHostState> {
  const ready = requireActive(state, "host.frame-build");
  if (!ready.ok) return ready;
  const active = state.scheduler.activeBuild;
  if (active === null) {
    return retainedFailure(
      state,
      "SYTUI_HOST_BUILD_NOT_ACTIVE",
      "host-failure",
      "host.frame-build",
      "an active frame build",
      "no active frame build",
      "start a frame build before completing it",
      "rejected",
    );
  }
  if (active.buildId !== buildId) {
    return retainedFailure(
      state,
      "SYTUI_HOST_STALE_BUILD",
      "invalid-input",
      "host.frame-build",
      `active build ${active.buildId}`,
      `build ${buildId}`,
      "discard the stale completion and wait for the active build",
      "rejected",
    );
  }
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      scheduler: Object.freeze({
        ...state.scheduler,
        activeBuild: null,
        lastCompletedBuildId: buildId,
      }),
    }),
  );
}

function reduceDesynchronized(
  state: RetainedHostState,
  reason: string,
): RetainedHostResult<RetainedHostState> {
  if (state.phase === "desynchronized") return retainedSuccess(state);
  if (state.phase !== "active" && state.phase !== "recovering") {
    return transitionFailure(
      state,
      "host.desynchronize",
      "active or recovering",
      state.phase,
      "mark desynchronization only while the session owns active runtime state",
    );
  }
  const active = state.scheduler.activeBuild;
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      phase: "desynchronized",
      recoveryState: "full-frame-required",
      scheduler: Object.freeze({
        ...state.scheduler,
        activeBuild: null,
        lastCancellation:
          active === null
            ? state.scheduler.lastCancellation
            : Object.freeze({ buildId: active.buildId, reason }),
      }),
    }),
  );
}

function reduceRecoveryStarted(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.phase === "recovering") return retainedSuccess(state);
  if (state.phase !== "desynchronized") {
    return retainedFailure(
      state,
      "SYTUI_HOST_RECOVERY_REQUIRED",
      "terminal-desynchronized",
      "host.recover",
      "a desynchronized host",
      state.phase,
      "begin recovery only after desynchronization",
      "rejected",
    );
  }
  return retainedSuccess(
    freezeRetainedState({ ...state, phase: "recovering", recoveryState: "reconciling" }),
  );
}

function reduceRecoveryCompleted(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.phase !== "recovering") {
    return retainedFailure(
      state,
      "SYTUI_HOST_RECOVERY_REQUIRED",
      "terminal-desynchronized",
      "host.recover",
      "a recovering host",
      state.phase,
      "begin recovery before completing it",
      "rejected",
    );
  }
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      phase: "active",
      recoveryState: "restored",
      routeGeneration: increment(state.routeGeneration),
    }),
  );
}

function reduceCloseStarted(
  state: RetainedHostState,
  reason: RetainedCloseReason,
  disposed: boolean,
): RetainedHostResult<RetainedHostState> {
  if (state.phase === "closed") {
    return retainedSuccess(
      disposed && !state.disposed ? freezeRetainedState({ ...state, disposed: true }) : state,
    );
  }
  if (state.phase === "closing") return retainedSuccess(state);
  const active = state.scheduler.activeBuild;
  return retainedSuccess(
    freezeRetainedState({
      ...state,
      closeReason: state.closeReason ?? reason,
      disposed: state.disposed || disposed,
      focus: Object.freeze({ epoch: increment(state.focus.epoch), focusedNodeId: null }),
      hitMap: emptyHitMap(increment(state.hitMap.epoch)),
      phase: "closing",
      recoveryState: "none",
      scheduler: Object.freeze({
        ...state.scheduler,
        activeBuild: null,
        lastCancellation:
          active === null
            ? state.scheduler.lastCancellation
            : Object.freeze({ buildId: active.buildId, reason: `session ${reason}` }),
        queue: Object.freeze([]),
      }),
    }),
  );
}

function reduceCloseCompleted(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.phase === "closed") return retainedSuccess(state);
  if (state.phase !== "closing") {
    return transitionFailure(
      state,
      "host.close",
      "closing",
      state.phase,
      "begin close before completing teardown",
    );
  }
  return retainedSuccess(freezeRetainedState({ ...state, phase: "closed" }));
}

function reduceRestarted(
  state: RetainedHostState,
  sessionGeneration: string,
): RetainedHostResult<RetainedHostState> {
  if (state.disposed) {
    return retainedFailure(
      state,
      "SYTUI_HOST_DISPOSED",
      "host-failure",
      "host.restart",
      "a closed restartable host",
      "disposed host",
      "create a new host after disposal",
      "rejected",
      "never",
    );
  }
  if (state.phase !== "closed" || BigInt(sessionGeneration) <= BigInt(state.sessionGeneration)) {
    return retainedFailure(
      state,
      "SYTUI_HOST_RESTART_INVALID",
      "invalid-input",
      "host.restart",
      "a closed host and a strictly newer session generation",
      `${state.phase} generation ${sessionGeneration}`,
      "close the host and restart with a newer generation",
      "rejected",
    );
  }
  return retainedSuccess(
    createRetainedHostState(sessionGeneration, {
      queueCapacity: state.scheduler.capacity,
      viewport: state.viewport,
    }),
  );
}

function reduceDisposed(state: RetainedHostState): RetainedHostResult<RetainedHostState> {
  if (state.disposed && state.phase === "closed") return retainedSuccess(state);
  const started = reduceCloseStarted(state, "dispose", true);
  if (!started.ok) return started;
  return reduceCloseCompleted(started.value);
}

function queueWork(sequence: string, input: RetainedSchedulerInput): RetainedQueuedWork {
  switch (input.kind) {
    case "command":
      return Object.freeze({
        kind: input.kind,
        sequence,
        commandId: input.commandId,
        inputRoute: input.inputRoute,
      });
    case "resize":
      return Object.freeze({
        kind: input.kind,
        sequence,
        columns: input.columns,
        rows: input.rows,
      });
    case "pointer-motion":
      return Object.freeze({
        kind: input.kind,
        sequence,
        column: input.column,
        row: input.row,
        dragActive: input.dragActive,
      });
    case "invalidation":
      return Object.freeze({ kind: input.kind, sequence, reason: input.reason });
  }
}

function findCoalescedIndex(
  queue: readonly RetainedQueuedWork[],
  work: RetainedQueuedWork,
): number {
  if (work.kind === "resize" || work.kind === "invalidation") {
    return queue.findIndex((candidate) => candidate.kind === work.kind);
  }
  if (work.kind === "pointer-motion" && !work.dragActive) {
    return queue.findIndex(
      (candidate) => candidate.kind === "pointer-motion" && !candidate.dragActive,
    );
  }
  return -1;
}

function validateSchedulerInput(
  state: RetainedHostState,
  input: RetainedSchedulerInput,
): RetainedHostResult<null> {
  switch (input.kind) {
    case "command":
      if (input.commandId.length < 1 || input.commandId.length > 256) {
        return retainedFailure(
          state,
          "SYTUI_HOST_INVALID_TRANSITION",
          "invalid-input",
          "host.enqueue",
          "a command ID between 1 and 256 characters",
          `command ID length ${input.commandId.length}`,
          "provide a bounded framework-neutral command ID",
          "rejected",
        );
      }
      return retainedSuccess(null);
    case "resize": {
      const viewport = validateViewport(state, { columns: input.columns, rows: input.rows });
      return viewport.ok ? retainedSuccess(null) : viewport;
    }
    case "pointer-motion":
      if (!validCoordinate(input.column) || !validCoordinate(input.row)) {
        return retainedFailure(
          state,
          "SYTUI_HOST_INVALID_TRANSITION",
          "invalid-input",
          "host.enqueue",
          "non-negative safe pointer coordinates no larger than 1000000",
          "invalid pointer coordinates",
          "normalize pointer coordinates before queue admission",
          "rejected",
        );
      }
      return retainedSuccess(null);
    case "invalidation":
      return retainedSuccess(null);
  }
}

function normalizeHitRegions(
  state: RetainedHostState,
  revision: bigint,
  regions: readonly RetainedHitRegionInput[],
): RetainedHostResult<readonly RetainedHitRegion[]> {
  const committed = state.committed;
  if (committed === null || revision.toString() !== committed.revision) {
    return retainedFailure(
      state,
      "SYTUI_HOST_HIT_MAP_INVALID",
      "invalid-input",
      "host.hit-map",
      `current scene revision ${committed?.revision ?? "none"}`,
      `hit map revision ${revision.toString()}`,
      "build the hit map from the current committed scene",
      "rejected",
    );
  }
  if (regions.length > MAX_RETAINED_HIT_REGIONS) {
    return retainedFailure(
      state,
      "SYTUI_HOST_HIT_MAP_INVALID",
      "resource-limit",
      "host.hit-map",
      `at most ${MAX_RETAINED_HIT_REGIONS} hit regions`,
      `${regions.length} hit regions`,
      "clip or combine hit regions before replacement",
      "rejected",
    );
  }
  const normalized: RetainedHitRegion[] = [];
  for (const region of regions) {
    const nodeId = validateGenerationOrThrow(region.nodeId);
    const surfaceId = validateGenerationOrThrow(region.surfaceId);
    if (
      !committed.ids.nodeIds.includes(nodeId) ||
      !committed.ids.surfaceIds.includes(surfaceId) ||
      !validCoordinate(region.column) ||
      !validCoordinate(region.row) ||
      !validExtent(region.width) ||
      !validExtent(region.height)
    ) {
      return retainedFailure(
        state,
        "SYTUI_HOST_HIT_MAP_INVALID",
        "invalid-input",
        "host.hit-map",
        "bounded regions owned by active scene nodes and surfaces",
        `invalid hit region for node ${nodeId} and surface ${surfaceId}`,
        "rebuild the complete hit map from the committed scene and viewport",
        "rejected",
      );
    }
    normalized.push(
      Object.freeze({
        nodeId,
        surfaceId,
        column: region.column,
        row: region.row,
        width: region.width,
        height: region.height,
      }),
    );
  }
  return retainedSuccess(Object.freeze(normalized));
}

function projectCommittedScene(scene: CommittedScene): RetainedSceneState {
  return Object.freeze({
    canonicalJson: scene.canonicalJson,
    focusableNodeIds: collectFocusableNodeIds(scene.value),
    ids: Object.freeze({
      actionIds: scene.ids.actionIds,
      nodeIds: scene.ids.nodeIds,
      surfaceIds: scene.ids.surfaceIds,
    }),
    invalidationEpoch: scene.invalidationEpoch.toString(),
    revision: scene.revision.toString(),
    semanticHash: scene.semanticHash,
    sessionGeneration: scene.sessionGeneration.toString(),
    value: scene.value,
  });
}

function collectFocusableNodeIds(value: JsonValue): readonly string[] {
  const scene = asObject(value);
  const nodeValues = scene?.nodes;
  const nodes = nodeValues !== undefined && isJsonArray(nodeValues) ? nodeValues : [];
  const focusable: string[] = [];
  for (const candidate of nodes) {
    const node = asObject(candidate);
    const style = asObject(node?.style);
    const interaction = asObject(style?.interaction);
    if (typeof node?.id === "string" && interaction?.focusable === true) {
      focusable.push(node.id);
    }
  }
  return Object.freeze(focusable);
}

function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function requireActive(
  state: RetainedHostState,
  operation: RetainedHostOperation,
): RetainedHostResult<null> {
  if (state.phase === "active") return retainedSuccess(null);
  if (state.phase === "desynchronized" || state.phase === "recovering") {
    return retainedFailure(
      state,
      "SYTUI_HOST_RECOVERY_REQUIRED",
      "terminal-desynchronized",
      operation,
      "an active synchronized host",
      state.phase,
      "complete recovery before admitting or reducing work",
      "desynchronized",
    );
  }
  return retainedFailure(
    state,
    state.phase === "closed" || state.phase === "closing"
      ? "SYTUI_HOST_CLOSED"
      : "SYTUI_HOST_NOT_OPEN",
    "host-failure",
    operation,
    "an active host",
    state.phase,
    state.phase === "new" || state.phase === "opening"
      ? "complete host opening first"
      : "create or restart a host session",
    "rejected",
  );
}

function requireLosslessCapacity(
  state: RetainedHostState,
  operation: RetainedHostOperation,
): RetainedHostResult<null> {
  if (state.scheduler.queue.length < state.scheduler.capacity) return retainedSuccess(null);
  return retainedFailure(
    state,
    "SYTUI_HOST_QUEUE_FULL",
    "resource-limit",
    operation,
    `fewer than ${state.scheduler.capacity} admitted work items`,
    `queue size ${state.scheduler.queue.length}`,
    "reduce queued work before retrying lossless admission",
    "rejected",
    "bounded",
  );
}

function transitionFailure(
  state: RetainedHostState,
  operation: RetainedHostOperation,
  expected: string,
  received: string,
  remedy: string,
): RetainedHostResult<never> {
  return retainedFailure(
    state,
    "SYTUI_HOST_INVALID_TRANSITION",
    "host-failure",
    operation,
    expected,
    received,
    remedy,
    "rejected",
  );
}

function retainedSuccess<Value>(value: Value): RetainedHostResult<Value> {
  return Object.freeze({ ok: true, value });
}

function retainedFailure(
  state: RetainedHostState,
  code: RetainedHostErrorCode,
  errorClass: RetainedHostError["class"],
  operation: RetainedHostOperation,
  expected: string,
  received: string,
  remedy: string,
  outcome: RetainedHostError["terminalOutcome"],
  retryability: RetainedHostError["retryability"] = "after-correction",
): RetainedHostResult<never> {
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      code,
      class: errorClass,
      operation,
      severity: "error",
      retryability,
      terminalOutcome: outcome,
      contractId: "sytui.core",
      contractRevision: "0.2",
      generation: state.sessionGeneration,
      redacted: true,
      expected: Object.freeze([expected]),
      received: Object.freeze([received]),
      remedy,
    }),
  });
}

function validateViewport(
  state: RetainedHostState,
  viewport: RetainedViewport,
): RetainedHostResult<RetainedViewport> {
  if (!validExtent(viewport.columns) || !validExtent(viewport.rows)) {
    return retainedFailure(
      state,
      "SYTUI_HOST_INVALID_TRANSITION",
      "invalid-input",
      "host.enqueue",
      "positive safe viewport dimensions no larger than 1000000",
      "invalid viewport dimensions",
      "provide bounded positive columns and rows",
      "rejected",
    );
  }
  return retainedSuccess(Object.freeze({ columns: viewport.columns, rows: viewport.rows }));
}

function validateViewportOrThrow(viewport: RetainedViewport): RetainedViewport {
  if (!validExtent(viewport.columns) || !validExtent(viewport.rows)) {
    throw new RangeError("retained viewport dimensions must be positive safe integers");
  }
  return Object.freeze({ columns: viewport.columns, rows: viewport.rows });
}

function validateQueueCapacityOrThrow(capacity: number): number {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_RETAINED_QUEUE_CAPACITY) {
    throw new RangeError(
      `retained queue capacity must be between 1 and ${MAX_RETAINED_QUEUE_CAPACITY}`,
    );
  }
  return capacity;
}

function validateGenerationOrThrow(generation: bigint): string {
  if (generation < 0n) throw new RangeError("generation and IDs must be non-negative");
  return generation.toString();
}

function normalizeReasonOrThrow(reason: string): string {
  if (reason.length < 1 || reason.length > 256) {
    throw new RangeError("lifecycle reason must be between 1 and 256 characters");
  }
  return reason;
}

function validCoordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
}

function validExtent(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000;
}

function increment(value: string): string {
  return (BigInt(value) + 1n).toString();
}

function emptyHitMap(epoch = "0"): RetainedHitMapState {
  return Object.freeze({ epoch, regions: Object.freeze([]), revision: null });
}

function emptyScheduler(capacity: number): RetainedSchedulerState {
  return Object.freeze({
    activeBuild: null,
    capacity,
    lastCancellation: null,
    lastCompletedBuildId: null,
    nextBuildId: "1",
    nextSequence: "1",
    queue: Object.freeze([]),
  });
}

function freezeRetainedState(state: RetainedHostState): RetainedHostState {
  return Object.freeze(state);
}

function requireActiveBuild(state: RetainedHostState): RetainedFrameBuild {
  const build = state.scheduler.activeBuild;
  if (build === null) throw new Error("successful frame build transition did not retain a build");
  return build;
}

function lastQueuedWork(state: RetainedHostState): RetainedQueuedWork {
  const work = state.scheduler.queue.at(-1);
  if (work === undefined) throw new Error("successful scene admission did not queue work");
  return work;
}

function findEnqueuedWork(
  before: readonly RetainedQueuedWork[],
  after: readonly RetainedQueuedWork[],
  kind: RetainedSchedulerInput["kind"],
): RetainedQueuedWork {
  const work = after.find(
    (candidate, index) => candidate.kind === kind && candidate !== before[index],
  );
  if (work === undefined) {
    throw new Error("successful scheduler admission did not retain work");
  }
  return work;
}

function queueReceipt(
  status: RetainedQueueReceipt["status"],
  work: RetainedQueuedWork,
  queueSize: number,
): RetainedQueueReceipt {
  return Object.freeze({ queueSize, sequence: work.sequence, status, work });
}
