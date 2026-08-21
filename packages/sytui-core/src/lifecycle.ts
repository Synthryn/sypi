import { SemanticHost } from "./index.ts";
import type {
  RetainedCloseReason,
  RetainedCloseReceipt,
  RetainedFocusState,
  RetainedFrameBuildReceipt,
  RetainedCancellationReceipt,
  RetainedHostEvent,
  RetainedHostOptions,
  RetainedHostResult,
  RetainedHostState,
  RetainedHitMapState,
  RetainedHitRegionInput,
  RetainedQueueReceipt,
  RetainedReductionReceipt,
  RetainedSceneAdmissionReceipt,
  RetainedSchedulerInput,
} from "./lifecycle-types.ts";
import {
  createRetainedHostState,
  findEnqueuedWork,
  lastQueuedWork,
  normalizeHitRegions,
  requireActiveBuild,
  retainedSuccess,
  normalizeReasonOrThrow,
  projectCommittedScene,
  queueReceipt,
  reduceRetainedHostState,
  requireActive,
  requireLosslessCapacity,
  validateGenerationOrThrow,
} from "./lifecycle-state.ts";

export * from "./lifecycle-types.ts";
export { createRetainedHostState, reduceRetainedHostState } from "./lifecycle-state.ts";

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
