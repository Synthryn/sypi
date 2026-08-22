import { SYTUI_CORE_REVISION, type JsonObject, type JsonValue } from "@sytui/spec";

import type { CommittedScene } from "./index.ts";
import {
  MAX_RETAINED_HIT_REGIONS,
  MAX_RETAINED_QUEUE_CAPACITY,
  type RetainedHostError,
  type RetainedHostErrorCode,
  type RetainedHostOperation,
  type RetainedHostResult,
  type RetainedHostState,
  type RetainedFrameBuild,
  type RetainedHitMapState,
  type RetainedHitRegion,
  type RetainedHitRegionInput,
  type RetainedQueuedWork,
  type RetainedQueueReceipt,
  type RetainedSceneState,
  type RetainedSchedulerInput,
  type RetainedSchedulerState,
  type RetainedViewport,
} from "./lifecycle-types.ts";

export function queueWork(sequence: string, input: RetainedSchedulerInput): RetainedQueuedWork {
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

export function findCoalescedIndex(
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

export function validateSchedulerInput(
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

export function normalizeHitRegions(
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

export function projectCommittedScene(scene: CommittedScene): RetainedSceneState {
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

export function requireActive(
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

export function requireLosslessCapacity(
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

export function transitionFailure(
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

export function retainedSuccess<Value>(value: Value): RetainedHostResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function retainedFailure(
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
      contractRevision: SYTUI_CORE_REVISION,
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

export function validateViewportOrThrow(viewport: RetainedViewport): RetainedViewport {
  if (!validExtent(viewport.columns) || !validExtent(viewport.rows)) {
    throw new RangeError("retained viewport dimensions must be positive safe integers");
  }
  return Object.freeze({ columns: viewport.columns, rows: viewport.rows });
}

export function validateQueueCapacityOrThrow(capacity: number): number {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_RETAINED_QUEUE_CAPACITY) {
    throw new RangeError(
      `retained queue capacity must be between 1 and ${MAX_RETAINED_QUEUE_CAPACITY}`,
    );
  }
  return capacity;
}

export function validateGenerationOrThrow(generation: bigint): string {
  if (generation < 0n) throw new RangeError("generation and IDs must be non-negative");
  return generation.toString();
}

export function normalizeReasonOrThrow(reason: string): string {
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

export function increment(value: string): string {
  return (BigInt(value) + 1n).toString();
}

export function emptyHitMap(epoch = "0"): RetainedHitMapState {
  return Object.freeze({ epoch, regions: Object.freeze([]), revision: null });
}

export function emptyScheduler(capacity: number): RetainedSchedulerState {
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

export function freezeRetainedState(state: RetainedHostState): RetainedHostState {
  return Object.freeze(state);
}

export function requireActiveBuild(state: RetainedHostState): RetainedFrameBuild {
  const build = state.scheduler.activeBuild;
  if (build === null) throw new Error("successful frame build transition did not retain a build");
  return build;
}

export function lastQueuedWork(state: RetainedHostState): RetainedQueuedWork {
  const work = state.scheduler.queue.at(-1);
  if (work === undefined) throw new Error("successful scene admission did not queue work");
  return work;
}

export function findEnqueuedWork(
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

export function queueReceipt(
  status: RetainedQueueReceipt["status"],
  work: RetainedQueuedWork,
  queueSize: number,
): RetainedQueueReceipt {
  return Object.freeze({ queueSize, sequence: work.sequence, status, work });
}
