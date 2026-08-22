import type { ContractError, JsonValue, SYTUI_CORE_REVISION } from "@sytui/spec";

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
  readonly contractRevision: typeof SYTUI_CORE_REVISION;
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
