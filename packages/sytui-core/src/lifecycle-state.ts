import {
  DEFAULT_RETAINED_QUEUE_CAPACITY,
  type RetainedCloseReason,
  type RetainedHostEvent,
  type RetainedHostOptions,
  type RetainedHostResult,
  type RetainedHostState,
  type RetainedHitRegion,
  type RetainedSceneState,
  type RetainedSchedulerInput,
  type RetainedQueuedWork,
} from "./lifecycle-types.ts";
import {
  emptyHitMap,
  emptyScheduler,
  findCoalescedIndex,
  freezeRetainedState,
  increment,
  queueWork,
  retainedFailure,
  retainedSuccess,
  requireActive,
  requireLosslessCapacity,
  validateQueueCapacityOrThrow,
  validateSchedulerInput,
  validateViewportOrThrow,
  transitionFailure,
} from "./lifecycle-state-support.ts";

export {
  findEnqueuedWork,
  lastQueuedWork,
  normalizeHitRegions,
  normalizeReasonOrThrow,
  projectCommittedScene,
  queueReceipt,
  requireActiveBuild,
  requireActive,
  requireLosslessCapacity,
  retainedSuccess,
  validateGenerationOrThrow,
} from "./lifecycle-state-support.ts";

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
