import {
  contractErrorContext,
  contractFailure,
  type redactedCauseMetadata,
  type ContractError,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

import {
  emptySceneIdScopes,
  findReusedSceneId,
  mergeSceneIdScopes,
  normalizeSceneCandidate,
  type SceneIdScopes,
} from "./scene-admission.ts";

export type { SceneCommand, SemanticActionMessage } from "./commands.ts";
export {
  accessibility,
  createAccessibilitySnapshot,
  openAccessibilityView,
} from "./accessibility.ts";
export type {
  AccessibilityAction,
  AccessibilityOpenViewOptions,
  AccessibilityProjectionInput,
  AccessibilityRole,
  AccessibilitySourceBounds,
  AccessibilitySourceTextRange,
  AccessibilitySourceNode,
  AccessibilityTextLine,
  AccessibilityView,
} from "./accessibility.ts";
export {
  ACCESSIBILITY_BRIDGE_FEATURE,
  ACCESSIBILITY_BRIDGE_REVISION,
  AccessibilityBridge,
  AccessibilityBridgeConfigurationError,
  AccessibilityBridgeError,
  createAccessibilityBridge,
  decodeAccessibilityBridgeMessage,
  encodeAccessibilityBridgeMessage,
  parseAccessibilityBridgeAction,
} from "./accessibility-bridge.ts";
export type {
  AccessibilityBridgeActionMessage,
  AccessibilityBridgeActionReceipt,
  AccessibilityBridgeErrorCode,
  AccessibilityBridgeMessage,
  AccessibilityBridgeOptions,
  AccessibilityBridgeProjection,
  AccessibilityBridgeReceiveResult,
  AccessibilityBridgeResyncMessage,
  AccessibilityBridgeRevision,
  AccessibilityBridgeSnapshot,
  AccessibilityBridgeSnapshotMessage,
  AccessibilityBridgeState,
} from "./accessibility-bridge.ts";
export {
  CommandRegistry,
  CompositeKeyRouter,
  EventDispatcher,
  FocusManager,
  HitTester,
  KeyboardRouter,
  PointerRouter,
  SyntheticInteractionEvent,
  normalizeKeyStroke,
  quantizeInteractionRect,
  visualLayerRank,
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_COMPOSITE_KEYS,
  MAX_ESCAPE_ENTRIES,
  MAX_FOCUS_SCOPES,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  MAX_INTERACTION_DEPTH,
  MAX_INTERACTION_TARGETS,
} from "./interaction.ts";
export type {
  CommandArgumentField,
  CommandArgumentSchema,
  CommandArgumentValue,
  CommandConflictDiagnostic,
  CommandContext,
  CommandDefinition,
  CommandInput,
  CommandInvocation,
  CommandRegistration,
  CommandSource,
  CompositeKeyContract,
  CompositeKeyResolution,
  EscapeEntry,
  EscapeEntryKind,
  EscapeOutcome,
  EventDispatchResult,
  FocusDirection,
  FocusScopeDefinition,
  FocusState,
  HitRegion,
  HitTestResult,
  InteractionError,
  InteractionErrorCode,
  InteractionEventKind,
  InteractionEventPhase,
  InteractionInput,
  InteractionListener,
  InteractionRect,
  InteractionResult,
  InteractionTarget,
  KeyboardOutcome,
  KeyBinding,
  KeyModifier,
  KeyStroke,
  PointerBinding,
  PointerButton,
  PointerGesture,
  PointerOutcome,
  SyntheticEventSnapshot,
  VisualLayer,
} from "./interaction.ts";
export {
  createRetainedHost,
  createRetainedHostState,
  DEFAULT_RETAINED_QUEUE_CAPACITY,
  MAX_RETAINED_HIT_REGIONS,
  MAX_RETAINED_QUEUE_CAPACITY,
  reduceRetainedHostState,
  RetainedHost,
} from "./lifecycle.ts";
export type {
  RetainedCancellationReceipt,
  RetainedCloseReason,
  RetainedCloseReceipt,
  RetainedCommandState,
  RetainedFocusState,
  RetainedFrameBuild,
  RetainedFrameBuildReceipt,
  RetainedFrameCancellation,
  RetainedHitMapState,
  RetainedHitRegion,
  RetainedHitRegionInput,
  RetainedHostError,
  RetainedHostErrorCode,
  RetainedHostEvent,
  RetainedHostOperation,
  RetainedHostOptions,
  RetainedHostPhase,
  RetainedHostResult,
  RetainedHostState,
  RetainedInputRoute,
  RetainedInvalidationReason,
  RetainedPointerState,
  RetainedQueuedWork,
  RetainedQueueReceipt,
  RetainedRecoveryState,
  RetainedReductionReceipt,
  RetainedSceneAdmissionReceipt,
  RetainedSceneState,
  RetainedSchedulerInput,
  RetainedSchedulerState,
  RetainedViewport,
} from "./lifecycle.ts";
export type { NormalizedScene, SceneIdScopes } from "./scene-admission.ts";
export { auto, fixed, flex, percent, solveLayout } from "./layout.ts";
export type {
  LayoutAlignment,
  LayoutAxis,
  LayoutCondition,
  LayoutDiagnostic,
  LayoutInsets,
  LayoutIntrinsicSize,
  LayoutLength,
  LayoutNode,
  LayoutOverlay,
  LayoutOverflow,
  LayoutPlacement,
  LayoutRect,
  LayoutRequest,
  LayoutResult,
  LayoutViewport,
} from "./layout.ts";
export { analyzeLineBreaks, wrapLineBreaks } from "./line-break.ts";
export type {
  LineBreakAnalysis,
  LineBreakBoundary,
  LineBreakClass,
  LineBreakCluster,
  LineBreakOpportunity,
  LineBreakRequest,
  LineWrapRequest,
  WrappedLine,
} from "./line-break.ts";
export { getUnicodeProfile, renderUnicode, segmentUnicode, UNICODE_PROFILES } from "./unicode.ts";
export type {
  UnicodeCell,
  UnicodeCluster,
  UnicodeClusterKind,
  UnicodeDiagnostic,
  UnicodeDiagnosticCode,
  UnicodeProfile,
  UnicodeProfileId,
  UnicodeRenderRequest,
  UnicodeRenderResult,
  UnicodeSegmentRequest,
  UnicodeSegmentation,
  UnicodeSpan,
  UnicodeTextInput,
} from "./unicode.ts";
export {
  composeCellFrame,
  frameFromUnicode,
  resolveContinuationHead,
  resolveFrameCell,
} from "./frame.ts";
export type {
  CellFrameCursorInput,
  CellFrameInput,
  CellFrameLinkInput,
  CellFrameSpanInput,
  CellFrameStyleInput,
  FrameAttribute,
  FrameCellLocation,
  FrameCellResolution,
  FrameContinuationResolution,
} from "./frame.ts";
export { renderScene, renderSceneFrame, renderSceneSnapshot } from "./render-pipeline.ts";
export type { SceneRenderOptions, SceneRenderResult } from "./render-pipeline.ts";
export {
  compileStyle,
  createStyleCompiler,
  DARK_THEME,
  DEFAULT_THEME,
  LIGHT_THEME,
  resolveGlyph,
  resolveTheme,
  StyleCompiler,
} from "./style.ts";
export type {
  AuthorStyle,
  ColorDepth,
  DeclaredStyleIR,
  ResolvedTheme,
  StyleAttribute,
  StyleCapabilities,
  StyleCompilation,
  StyleCompileInput,
  StyleCompilerOptions,
  StyleEnvironment,
  StyleGlyphProfile,
  StyleIR,
  StyleLayoutIR,
  StyleLayoutPatch,
  StylePaintIR,
  StylePaintPatch,
  StyleInteractionPatch,
  StylePredicate,
  StyleRecipe,
  StyleState,
  StyleTheme,
  StyleVariant,
  StyleCompoundVariant,
  ThemeBranch,
  ThemeGlyph,
  ThemeMode,
} from "./style.ts";
export { renderScene, renderSceneFrame, renderSceneSnapshot } from "./render-pipeline.ts";
export type { SceneRenderOptions, SceneRenderResult } from "./render-pipeline.ts";

export interface CommittedScene {
  readonly canonicalJson: string;
  readonly ids: SceneIdScopes;
  readonly invalidationEpoch: bigint;
  readonly revision: bigint;
  readonly semanticHash: string;
  readonly sessionGeneration: bigint;
  readonly value: JsonValue;
}

export interface SemanticHostState {
  readonly committed: CommittedScene | null;
  readonly committedRevision: bigint | null;
  readonly invalidationEpoch: bigint;
  readonly sessionGeneration: bigint;
}

export class SemanticHost {
  #state: SemanticHostState;
  #historicalIds: SceneIdScopes;

  constructor(sessionGeneration: bigint) {
    if (sessionGeneration < 0n) {
      throw new RangeError("session generation must be non-negative");
    }
    this.#state = freezeState({
      committed: null,
      committedRevision: null,
      invalidationEpoch: 0n,
      sessionGeneration,
    });
    this.#historicalIds = emptySceneIdScopes();
  }

  get state(): SemanticHostState {
    return this.#state;
  }

  replaceScene(candidate: unknown): ContractResult<CommittedScene> {
    const normalized = normalizeSceneCandidate(candidate);
    if (!normalized.ok) return failure(normalized.error);

    const scene = asObject(normalized.value.value);
    if (scene === null) {
      return admissionFailure(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        "invalid-input",
        ["a validated scene snapshot"],
        ["non-object"],
        "send one complete closed scene snapshot",
      );
    }

    const candidateGeneration = readUint64(scene, "sessionGeneration");
    if (candidateGeneration !== this.#state.sessionGeneration) {
      return admissionFailure(
        "SYTUI_STALE_GENERATION",
        "stale-generation",
        [`session generation ${this.#state.sessionGeneration.toString()}`],
        [`session generation ${candidateGeneration.toString()}`],
        "refresh the current session generation and resend the complete scene",
      );
    }

    const candidateBaseRevision = readNullableUint64(scene, "baseRevision");
    if (candidateBaseRevision !== this.#state.committedRevision) {
      return admissionFailure(
        "SYTUI_BASE_REVISION_MISMATCH",
        "stale-generation",
        [formatRevision(this.#state.committedRevision)],
        [formatRevision(candidateBaseRevision)],
        "refresh the committed scene and resend a complete replacement",
      );
    }

    const candidateRevision = readUint64(scene, "revision");
    if (
      candidateRevision === 0n ||
      (this.#state.committedRevision !== null && candidateRevision <= this.#state.committedRevision)
    ) {
      return admissionFailure(
        "SYTUI_BASE_REVISION_MISMATCH",
        "stale-generation",
        [formatNextRevision(this.#state.committedRevision)],
        [`revision ${candidateRevision.toString()}`],
        "use a strictly newer revision based on the current committed scene",
      );
    }

    const activeIds = this.#state.committed?.ids ?? emptySceneIdScopes();
    const reused = findReusedSceneId(this.#historicalIds, activeIds, normalized.value.ids);
    if (reused !== null) {
      return admissionFailure(
        "SYTUI_CROSS_REFERENCE_INVALID",
        "invalid-input",
        [`an unused ${reused.scope} ID in session generation ${this.#state.sessionGeneration}`],
        [`reused ${reused.scope} ID ${reused.id}`],
        "allocate a new ID for removed scene content and retry the replacement",
      );
    }

    const nextEpoch = this.#state.invalidationEpoch + 1n;
    const committed = Object.freeze({
      canonicalJson: normalized.value.canonicalJson,
      ids: normalized.value.ids,
      invalidationEpoch: nextEpoch,
      revision: candidateRevision,
      semanticHash: normalized.value.semanticHash,
      sessionGeneration: candidateGeneration,
      value: normalized.value.value,
    });
    this.#historicalIds = mergeSceneIdScopes(this.#historicalIds, normalized.value.ids);
    this.#state = freezeState({
      committed,
      committedRevision: candidateRevision,
      invalidationEpoch: nextEpoch,
      sessionGeneration: this.#state.sessionGeneration,
    });
    return Object.freeze({ ok: true, value: committed });
  }
}

export function createSemanticHost(sessionGeneration: bigint): SemanticHost {
  return new SemanticHost(sessionGeneration);
}

function asObject(value: JsonValue): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUint64(value: JsonObject, key: string): bigint {
  const field = value[key];
  if (typeof field !== "string") throw new Error(`validated scene field ${key} is not a string`);
  return BigInt(field);
}

function readNullableUint64(value: JsonObject, key: string): bigint | null {
  const field = value[key];
  return field === null ? null : readUint64(value, key);
}

function formatRevision(revision: bigint | null): string {
  return revision === null ? "base revision null" : `base revision ${revision.toString()}`;
}

function formatNextRevision(revision: bigint | null): string {
  return revision === null
    ? "revision greater than zero"
    : `revision greater than ${revision.toString()}`;
}

function freezeState(state: SemanticHostState): SemanticHostState {
  return Object.freeze(state);
}

function failure(error: ContractError): ContractResult<never> {
  return Object.freeze({ ok: false, error });
}

function admissionFailure(
  code:
    | "SYTUI_BASE_REVISION_MISMATCH"
    | "SYTUI_CROSS_REFERENCE_INVALID"
    | "SYTUI_SCHEMA_VALIDATION_FAILED"
    | "SYTUI_STALE_GENERATION",
  errorClass: "invalid-input" | "stale-generation",
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ContractResult<never> {
  return contractFailure({
    code,
    class: errorClass,
    operation: "scene.admit",
    expected,
    received,
    remedy,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: "0.2",
    }),
  });
}

export type MemoryHostPhase =
  | "new"
  | "opening"
  | "active"
  | "closing"
  | "closed"
  | "desynchronized"
  | "recovering";

export type MemoryWriterState = "idle" | "writing" | "writerAccepted" | "failed" | "desynchronized";

export type MemoryRecoveryState = "none" | "full-frame-required" | "reconciling" | "restored";

export interface MemoryViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface MemoryTerminalOptions {
  readonly viewport?: MemoryViewport;
  readonly maxBytes?: number;
}

export interface MemoryTerminalSnapshot {
  readonly viewport: MemoryViewport;
  readonly maxBytes: number;
  readonly bytes: readonly number[];
  readonly text: string;
}

export type WriterFault =
  | Readonly<{
      readonly kind: "short-write";
      readonly offset: number;
      readonly acceptedBytes: number;
    }>
  | Readonly<{ readonly kind: "backpressure"; readonly offset: number }>
  | Readonly<{ readonly kind: "failure"; readonly offset: number }>
  | Readonly<{ readonly kind: "cancelled"; readonly offset: number }>;

export interface FaultingWriterOptions {
  readonly terminal?: MemoryTerminal;
  readonly faults?: readonly WriterFault[];
}

export type WriterWriteStatus = "progress" | "completed" | "backpressured" | "failed" | "cancelled";

export interface WriterTraceEntry {
  readonly offset: number;
  readonly acceptedBytes: number;
  readonly status: WriterWriteStatus;
  readonly fault: WriterFault["kind"] | null;
}

export interface FaultingWriterSnapshot {
  readonly state: MemoryWriterState;
  readonly transactionByteLength: number;
  readonly acceptedByteOffset: number;
  readonly waitingForDrain: boolean;
  readonly trace: readonly WriterTraceEntry[];
}

export interface WriterWriteReceipt {
  readonly status: WriterWriteStatus;
  readonly offset: number;
  readonly acceptedBytes: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly fault: WriterFault["kind"] | null;
}

export interface WriterDrainReceipt {
  readonly drained: boolean;
  readonly state: MemoryWriterState;
}

export type MemoryHostErrorCode =
  | "SYTUI_HOST_NOT_OPEN"
  | "SYTUI_HOST_CLOSED"
  | "SYTUI_HOST_TRANSACTION_PENDING"
  | "SYTUI_HOST_INVALID_VIEWPORT"
  | "SYTUI_HOST_RESIZE_DURING_WRITE"
  | "SYTUI_HOST_RECOVERY_REQUIRED"
  | "SYTUI_HOST_NO_SCENE"
  | "SYTUI_WRITER_OFFSET_INVALID"
  | "SYTUI_WRITER_OFFSET_MISMATCH"
  | "SYTUI_WRITER_TRANSACTION_MISMATCH"
  | "SYTUI_WRITER_DRAIN_REQUIRED"
  | "SYTUI_WRITER_FAILED"
  | "SYTUI_WRITER_CANCELLED"
  | "SYTUI_WRITER_DESYNCHRONIZED"
  | "SYTUI_MEMORY_LIMIT_EXCEEDED";

export type MemoryHostErrorClass =
  | "cancelled"
  | "host-failure"
  | "invalid-input"
  | "terminal-desynchronized";

export type MemoryHostOperation =
  | "host.open"
  | "host.replace-scene"
  | "host.render"
  | "host.resize"
  | "host.recover"
  | "host.close"
  | "writer.write"
  | "writer.drain";

export interface MemoryHostError {
  readonly code: MemoryHostErrorCode;
  readonly class: MemoryHostErrorClass;
  readonly operation: MemoryHostOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly terminalOutcome: "cancelled" | "desynchronized" | "failed" | "rejected";
  readonly contractId: "sytui.core" | null;
  readonly contractRevision: "0.2" | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ReturnType<typeof redactedCauseMetadata> | null;
  readonly redacted: true;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export type MemoryHostErrorUnion = ContractError | MemoryHostError;

export type MemoryHostResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: MemoryHostErrorUnion }>;

export interface MemoryTransactionTrace {
  readonly transactionId: string;
  readonly targetRevision: string;
  readonly totalBytes: number;
  readonly acceptedByteOffset: number;
  readonly writerState: MemoryWriterState;
  readonly recoveryState: MemoryRecoveryState;
  readonly outcome: "pending" | "completed" | "failed" | "cancelled";
  readonly backpressured: boolean;
}

export interface MemoryRenderReceipt {
  readonly status: "idle" | "pending" | "completed";
  readonly transaction: MemoryTransactionTrace | null;
  readonly state: MemoryHostState;
}

export interface MemorySceneCommit {
  readonly committed: CommittedScene;
  readonly transaction: MemoryTransactionTrace;
  readonly state: MemoryHostState;
}

export interface MemoryResizeReceipt {
  readonly viewport: MemoryViewport;
  readonly resizeEpoch: string;
  readonly baselineInvalidated: true;
  readonly state: MemoryHostState;
}

export interface MemoryRecoveryReceipt {
  readonly status: "pending" | "completed";
  readonly state: MemoryHostState;
}

export interface MemoryCloseReceipt {
  readonly alreadyClosed: boolean;
  readonly reason: "cancelled" | "failure" | "normal";
  readonly state: MemoryHostState;
}

export interface MemoryHostState {
  readonly phase: MemoryHostPhase;
  readonly sessionGeneration: string;
  readonly routeGeneration: string;
  readonly resizeEpoch: string;
  readonly viewport: MemoryViewport;
  readonly committed: CommittedScene | null;
  readonly committedRevision: string | null;
  readonly invalidationEpoch: string;
  readonly baselineRevision: string | null;
  readonly pendingTransaction: MemoryTransactionTrace | null;
  readonly writer: FaultingWriterSnapshot;
  readonly terminal: MemoryTerminalSnapshot;
  readonly recoveryState: MemoryRecoveryState;
  readonly closeReason: "cancelled" | "failure" | "normal" | null;
}

export class MemoryTerminal {
  #viewport: MemoryViewport;
  readonly #maxBytes: number;
  readonly #bytes: number[] = [];

  constructor(options: MemoryTerminalOptions = {}) {
    const viewport = validateViewportOrThrow(options.viewport ?? { columns: 80, rows: 24 });
    const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError("memory terminal maxBytes must be a positive safe integer");
    }
    this.#viewport = viewport;
    this.#maxBytes = maxBytes;
  }

  get viewport(): MemoryViewport {
    return this.#viewport;
  }

  append(bytes: Uint8Array): MemoryHostResult<null> {
    if (this.#bytes.length + bytes.byteLength > this.#maxBytes) {
      return memoryFailure(
        "SYTUI_MEMORY_LIMIT_EXCEEDED",
        "host-failure",
        "writer.write",
        "a memory terminal buffer within maxBytes",
        `buffer length ${this.#bytes.length + bytes.byteLength}`,
        "reduce the transaction or increase the explicit memory terminal limit",
        "failed",
      );
    }
    for (const byte of bytes) this.#bytes.push(byte);
    return memorySuccess(null);
  }

  replace(bytes: Uint8Array): MemoryHostResult<null> {
    if (bytes.byteLength > this.#maxBytes) {
      return memoryFailure(
        "SYTUI_MEMORY_LIMIT_EXCEEDED",
        "host-failure",
        "writer.write",
        "a replacement frame within maxBytes",
        `frame length ${bytes.byteLength}`,
        "reduce the transaction or increase the explicit memory terminal limit",
        "failed",
      );
    }
    this.clear();
    return this.append(bytes);
  }

  clear(): void {
    this.#bytes.length = 0;
  }

  resize(viewport: MemoryViewport): MemoryHostResult<MemoryTerminalSnapshot> {
    const checked = validateViewport(viewport);
    if (!checked.ok) return checked;
    this.#viewport = checked.value;
    this.clear();
    return memorySuccess(this.snapshot());
  }

  snapshot(): MemoryTerminalSnapshot {
    const bytes = Object.freeze([...this.#bytes]);
    return Object.freeze({
      viewport: this.#viewport,
      maxBytes: this.#maxBytes,
      bytes,
      text: new TextDecoder().decode(Uint8Array.from(bytes)),
    });
  }
}

export class FaultingWriter {
  readonly #terminal: MemoryTerminal;
  readonly #faults: readonly WriterFault[];
  readonly #consumedFaults = new Set<number>();
  readonly #trace: WriterTraceEntry[] = [];
  #transaction: Uint8Array | null = null;
  #acceptedByteOffset = 0;
  #state: MemoryWriterState = "idle";
  #waitingForDrain = false;
  #surfaceReplaced = false;

  constructor(terminal: MemoryTerminal, faults: readonly WriterFault[] = []) {
    this.#terminal = terminal;
    this.#faults = normalizeWriterFaultsOrThrow(faults);
  }

  get terminal(): MemoryTerminal {
    return this.#terminal;
  }

  write(
    bytes: Uint8Array,
    offset: number,
    replaceSurface = false,
  ): MemoryHostResult<WriterWriteReceipt> {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.byteLength) {
      return memoryFailure(
        "SYTUI_WRITER_OFFSET_INVALID",
        "invalid-input",
        "writer.write",
        "an offset within the transaction byte length",
        `offset ${String(offset)}`,
        "resume the transaction at its accepted byte offset",
        "rejected",
      );
    }
    if (this.#waitingForDrain) {
      return memoryFailure(
        "SYTUI_WRITER_DRAIN_REQUIRED",
        "host-failure",
        "writer.write",
        "drain before the next write",
        "write attempted while backpressured",
        "call drain and resume at the exact accepted byte offset",
        "failed",
      );
    }
    const transaction = this.#ensureTransaction(bytes, offset);
    if (!transaction.ok) return transaction;
    if (offset !== this.#acceptedByteOffset) {
      return memoryFailure(
        "SYTUI_WRITER_OFFSET_MISMATCH",
        "invalid-input",
        "writer.write",
        `offset ${this.#acceptedByteOffset}`,
        `offset ${offset}`,
        "resume the transaction at the exact accepted byte offset",
        "rejected",
      );
    }
    if (offset === bytes.byteLength) {
      this.#state = "writerAccepted";
      return memorySuccess(this.record(offset, 0, "completed", null, bytes.byteLength));
    }

    const faultIndex = this.#faults.findIndex(
      (fault, index) => fault.offset === offset && !this.#consumedFaults.has(index),
    );
    const fault = faultIndex === -1 ? null : this.#faults[faultIndex];
    if (fault !== null) this.#consumedFaults.add(faultIndex);
    if (fault?.kind === "backpressure") {
      this.#state = "writing";
      this.#waitingForDrain = true;
      return memorySuccess(this.record(offset, 0, "backpressured", fault.kind, bytes.byteLength));
    }
    if (fault?.kind === "failure") {
      this.#state = "failed";
      return memorySuccess(this.record(offset, 0, "failed", fault.kind, bytes.byteLength));
    }
    if (fault?.kind === "cancelled") {
      this.#state = "failed";
      return memorySuccess(this.record(offset, 0, "cancelled", fault.kind, bytes.byteLength));
    }

    const remaining = bytes.byteLength - offset;
    const accepted =
      fault?.kind === "short-write" ? Math.min(fault.acceptedBytes, remaining) : remaining;
    const chunk = bytes.slice(offset, offset + accepted);
    const shouldReplaceSurface = replaceSurface && !this.#surfaceReplaced;
    const appended = shouldReplaceSurface
      ? this.#terminal.replace(chunk)
      : this.#terminal.append(chunk);
    if (!appended.ok) {
      this.#state = "failed";
      return appended;
    }
    if (shouldReplaceSurface) this.#surfaceReplaced = true;
    this.#acceptedByteOffset += accepted;
    const status: WriterWriteStatus =
      this.#acceptedByteOffset === bytes.byteLength ? "completed" : "progress";
    this.#state = status === "completed" ? "writerAccepted" : "writing";
    return memorySuccess(
      this.record(offset, accepted, status, fault?.kind ?? null, bytes.byteLength),
    );
  }

  drain(): MemoryHostResult<WriterDrainReceipt> {
    if (!this.#waitingForDrain) {
      return memorySuccess({ drained: false, state: this.#state });
    }
    this.#waitingForDrain = false;
    this.#state = "writing";
    return memorySuccess({ drained: true, state: this.#state });
  }

  reset(): void {
    this.#transaction = null;
    this.#acceptedByteOffset = 0;
    this.#state = "idle";
    this.#waitingForDrain = false;
    this.#surfaceReplaced = false;
  }

  snapshot(): FaultingWriterSnapshot {
    return Object.freeze({
      state: this.#state,
      transactionByteLength: this.#transaction?.byteLength ?? 0,
      acceptedByteOffset: this.#acceptedByteOffset,
      waitingForDrain: this.#waitingForDrain,
      trace: Object.freeze(this.#trace.map((entry) => Object.freeze({ ...entry }))),
    });
  }

  #ensureTransaction(bytes: Uint8Array, offset: number): MemoryHostResult<null> {
    if (this.#transaction === null) {
      this.#transaction = Uint8Array.from(bytes);
      this.#surfaceReplaced = false;
      return memorySuccess(null);
    }
    if (offset === 0 && this.#state === "writerAccepted") {
      this.#transaction = Uint8Array.from(bytes);
      this.#acceptedByteOffset = 0;
      this.#state = "writing";
      this.#surfaceReplaced = false;
      return memorySuccess(null);
    }
    if (!sameBytes(this.#transaction, bytes)) {
      return memoryFailure(
        "SYTUI_WRITER_TRANSACTION_MISMATCH",
        "invalid-input",
        "writer.write",
        "the original transaction bytes",
        "different transaction bytes",
        "finish or reset the current transaction before writing new bytes",
        "rejected",
      );
    }
    return memorySuccess(null);
  }

  record(
    offset: number,
    acceptedBytes: number,
    status: WriterWriteStatus,
    fault: WriterFault["kind"] | null,
    totalBytes: number,
  ): WriterWriteReceipt {
    if (this.#trace.length < 256) {
      this.#trace.push(Object.freeze({ offset, acceptedBytes, status, fault }));
    }
    return Object.freeze({
      status,
      offset,
      acceptedBytes,
      nextOffset: this.#acceptedByteOffset,
      totalBytes,
      fault,
    });
  }
}

export interface MemoryHostOptions {
  readonly viewport?: MemoryViewport;
  readonly terminal?: MemoryTerminal;
  readonly faults?: readonly WriterFault[];
}

interface PendingMemoryTransaction {
  readonly id: string;
  readonly targetRevision: bigint;
  readonly bytes: Uint8Array;
  readonly recovery: boolean;
  readonly replaceSurface: boolean;
  acceptedByteOffset: number;
}

export class MemoryHost {
  readonly #semantic: SemanticHost;
  readonly #terminal: MemoryTerminal;
  readonly #writer: FaultingWriter;
  #phase: MemoryHostPhase = "new";
  #routeGeneration = 0n;
  #resizeEpoch = 0n;
  #baselineRevision: bigint | null = null;
  #pending: PendingMemoryTransaction | null = null;
  #nextTransactionId = 1n;
  #recoveryState: MemoryRecoveryState = "none";
  #closeReason: MemoryCloseReceipt["reason"] | null = null;

  constructor(sessionGeneration: bigint, options: MemoryHostOptions = {}) {
    this.#semantic = new SemanticHost(sessionGeneration);
    this.#terminal = options.terminal ?? new MemoryTerminal({ viewport: options.viewport });
    this.#writer = new FaultingWriter(this.#terminal, options.faults);
  }

  get state(): MemoryHostState {
    return this.#snapshot();
  }

  get terminal(): MemoryTerminal {
    return this.#terminal;
  }

  get writer(): FaultingWriter {
    return this.#writer;
  }

  open(): MemoryHostResult<MemoryHostState> {
    if (this.#phase === "closed" || this.#phase === "closing") {
      return memoryFailure(
        "SYTUI_HOST_CLOSED",
        "host-failure",
        "host.open",
        "a host that has not been closed",
        "closed host",
        "create a new host for a new session generation",
        "rejected",
      );
    }
    if (this.#phase === "desynchronized" || this.#phase === "recovering") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "terminal-desynchronized",
        "host.open",
        "a recoverable host state",
        this.#phase,
        "recover the existing host before opening it again",
        "desynchronized",
      );
    }
    this.#phase = this.#phase === "new" ? "opening" : this.#phase;
    this.#phase = "active";
    return memorySuccess(this.#snapshot());
  }

  replaceScene(candidate: unknown): MemoryHostResult<MemorySceneCommit> {
    const ready = this.#requireActive("host.replace-scene");
    if (!ready.ok) return ready;
    if (this.#pending !== null) {
      return memoryFailure(
        "SYTUI_HOST_TRANSACTION_PENDING",
        "host-failure",
        "host.replace-scene",
        "no encoded transaction awaiting writer completion",
        "pending transaction",
        "drain or recover the current transaction before replacing the scene",
        "failed",
      );
    }
    const admitted = this.#semantic.replaceScene(candidate);
    if (!admitted.ok) return admitted;
    const pending: PendingMemoryTransaction = {
      id: this.#nextTransactionId.toString(),
      targetRevision: admitted.value.revision,
      bytes: new TextEncoder().encode(admitted.value.canonicalJson),
      recovery: false,
      replaceSurface: this.#baselineRevision !== null,
      acceptedByteOffset: 0,
    };
    this.#nextTransactionId += 1n;
    this.#pending = pending;
    this.#recoveryState = "none";
    return memorySuccess({
      committed: admitted.value,
      transaction: this.#transactionTrace("pending"),
      state: this.#snapshot(),
    });
  }

  render(): MemoryHostResult<MemoryRenderReceipt> {
    const ready = this.#requireRenderable("host.render");
    if (!ready.ok) return ready;
    if (this.#pending === null) {
      const committed = this.#semantic.state.committed;
      if (committed === null) {
        return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
      }
      if (this.#baselineRevision === committed.revision) {
        return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
      }
      this.#pending = this.#makePending(
        committed.revision,
        committed.canonicalJson,
        false,
        this.#baselineRevision !== null,
      );
    }
    return this.#drivePending();
  }

  drain(): MemoryHostResult<MemoryRenderReceipt> {
    const ready = this.#requireRenderable("writer.drain");
    if (!ready.ok) return ready;
    const drained = this.#writer.drain();
    if (!drained.ok) return drained;
    if (this.#pending === null) {
      return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
    }
    return this.#drivePending();
  }

  resize(viewport: MemoryViewport): MemoryHostResult<MemoryResizeReceipt> {
    const ready = this.#requireRenderable("host.resize");
    if (!ready.ok) return ready;
    const checked = validateViewport(viewport);
    if (!checked.ok) return checked;
    const hadProgress = this.#pending !== null && this.#pending.acceptedByteOffset > 0;
    this.#pending = null;
    this.#writer.reset();
    this.#baselineRevision = null;
    this.#resizeEpoch += 1n;
    this.#terminal.resize(checked.value);
    if (hadProgress) {
      this.#phase = "desynchronized";
      this.#recoveryState = "full-frame-required";
      return memoryFailure(
        "SYTUI_HOST_RESIZE_DURING_WRITE",
        "terminal-desynchronized",
        "host.resize",
        "resize only before output begins or after a completed transaction",
        "resize after accepted output bytes",
        "recover with a complete frame at the new viewport",
        "desynchronized",
      );
    }
    return memorySuccess({
      viewport: checked.value,
      resizeEpoch: this.#resizeEpoch.toString(),
      baselineInvalidated: true,
      state: this.#snapshot(),
    });
  }

  recover(): MemoryHostResult<MemoryRecoveryReceipt> {
    if (this.#phase !== "desynchronized") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "host-failure",
        "host.recover",
        "a desynchronized host",
        this.#phase,
        "recover only after a writer or route failure marks the host desynchronized",
        "rejected",
      );
    }
    const committed = this.#semantic.state.committed;
    if (committed === null) {
      return memoryFailure(
        "SYTUI_HOST_NO_SCENE",
        "host-failure",
        "host.recover",
        "a committed scene to repaint",
        "no committed scene",
        "admit a complete scene before recovery",
        "failed",
      );
    }
    this.#phase = "recovering";
    this.#recoveryState = "reconciling";
    this.#baselineRevision = null;
    this.#terminal.clear();
    this.#writer.reset();
    this.#pending = this.#makePending(committed.revision, committed.canonicalJson, true, false);
    const rendered = this.#drivePending();
    if (!rendered.ok) return rendered;
    return memorySuccess({
      status: rendered.value.status === "completed" ? "completed" : "pending",
      state: rendered.value.state,
    });
  }

  close(reason: MemoryCloseReceipt["reason"] = "normal"): MemoryHostResult<MemoryCloseReceipt> {
    if (this.#phase === "closed") {
      return memorySuccess({
        alreadyClosed: true,
        reason: this.#closeReason ?? reason,
        state: this.#snapshot(),
      });
    }
    this.#phase = "closing";
    this.#pending = null;
    this.#writer.reset();
    this.#terminal.clear();
    this.#baselineRevision = null;
    this.#recoveryState = "none";
    this.#closeReason = reason;
    this.#phase = "closed";
    return memorySuccess({ alreadyClosed: false, reason, state: this.#snapshot() });
  }

  #makePending(
    revision: bigint,
    canonicalJson: string,
    recovery: boolean,
    replaceSurface: boolean,
  ): PendingMemoryTransaction {
    const pending: PendingMemoryTransaction = {
      id: this.#nextTransactionId.toString(),
      targetRevision: revision,
      bytes: new TextEncoder().encode(canonicalJson),
      recovery,
      replaceSurface,
      acceptedByteOffset: 0,
    };
    this.#nextTransactionId += 1n;
    return pending;
  }

  #drivePending(): MemoryHostResult<MemoryRenderReceipt> {
    const pending = this.#pending;
    if (pending === null) {
      return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
    }
    while (this.#pending !== null) {
      const current = this.#pending;
      const written = this.#writer.write(
        current.bytes,
        current.acceptedByteOffset,
        current.replaceSurface,
      );
      if (!written.ok) {
        const hadProgress = current.acceptedByteOffset > 0;
        this.#phase = hadProgress || current.recovery ? "desynchronized" : "active";
        if (hadProgress || current.recovery) {
          this.#baselineRevision = null;
          this.#recoveryState = "full-frame-required";
        }
        this.#pending = null;
        this.#writer.reset();
        return written;
      }
      current.acceptedByteOffset = written.value.nextOffset;
      if (written.value.status === "progress") continue;
      if (written.value.status === "backpressured") {
        this.#phase = current.recovery ? "recovering" : "active";
        return memorySuccess({
          status: "pending",
          transaction: this.#transactionTrace("pending"),
          state: this.#snapshot(),
        });
      }
      if (written.value.status === "failed" || written.value.status === "cancelled") {
        const hadProgress = current.acceptedByteOffset > 0;
        this.#pending = null;
        this.#writer.reset();
        if (hadProgress || current.recovery) this.#baselineRevision = null;
        this.#recoveryState = hadProgress ? "full-frame-required" : "none";
        this.#phase = hadProgress || current.recovery ? "desynchronized" : "active";
        return memoryFailure(
          written.value.status === "cancelled"
            ? "SYTUI_WRITER_CANCELLED"
            : hadProgress
              ? "SYTUI_WRITER_DESYNCHRONIZED"
              : "SYTUI_WRITER_FAILED",
          written.value.status === "cancelled"
            ? "cancelled"
            : hadProgress
              ? "terminal-desynchronized"
              : "host-failure",
          "host.render",
          hadProgress ? "a complete transaction or an explicit recovery" : "a writable transaction",
          `${written.value.status} at offset ${written.value.offset}`,
          hadProgress
            ? "call recover and repaint the complete committed scene"
            : "retry the transaction or close the host",
          hadProgress
            ? "desynchronized"
            : written.value.status === "cancelled"
              ? "cancelled"
              : "failed",
        );
      }
      const completedTransaction = this.#transactionTrace("completed");
      this.#pending = null;
      this.#baselineRevision = current.targetRevision;
      this.#recoveryState = current.recovery ? "restored" : "none";
      this.#phase = "active";
      return memorySuccess({
        status: "completed",
        transaction: completedTransaction,
        state: this.#snapshot(),
      });
    }
    return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
  }

  #requireActive(operation: MemoryHostOperation): MemoryHostResult<null> {
    if (this.#phase === "new" || this.#phase === "opening") {
      return memoryFailure(
        "SYTUI_HOST_NOT_OPEN",
        "host-failure",
        operation,
        "an active host session",
        this.#phase,
        "call open before using the session",
        "rejected",
      );
    }
    if (this.#phase === "closed" || this.#phase === "closing") {
      return memoryFailure(
        "SYTUI_HOST_CLOSED",
        "host-failure",
        operation,
        "an active host session",
        "closed host",
        "create a new host for a new session generation",
        "rejected",
      );
    }
    if (this.#phase === "desynchronized" || this.#phase === "recovering") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "terminal-desynchronized",
        operation,
        "an active synchronized host",
        this.#phase,
        "recover the complete committed scene before admitting new work",
        "desynchronized",
      );
    }
    return memorySuccess(null);
  }

  #requireRenderable(operation: MemoryHostOperation): MemoryHostResult<null> {
    if (this.#phase === "recovering") return memorySuccess(null);
    return this.#requireActive(operation);
  }

  #transactionTrace(outcome: MemoryTransactionTrace["outcome"]): MemoryTransactionTrace {
    const pending = this.#pending;
    if (pending === null) {
      return Object.freeze({
        transactionId: "0",
        targetRevision: this.#baselineRevision?.toString() ?? "0",
        totalBytes: 0,
        acceptedByteOffset: 0,
        writerState: this.#writer.snapshot().state,
        recoveryState: this.#recoveryState,
        outcome,
        backpressured: false,
      });
    }
    return Object.freeze({
      transactionId: pending.id,
      targetRevision: pending.targetRevision.toString(),
      totalBytes: pending.bytes.byteLength,
      acceptedByteOffset: pending.acceptedByteOffset,
      writerState: this.#writer.snapshot().state,
      recoveryState: this.#recoveryState,
      outcome,
      backpressured: this.#writer.snapshot().waitingForDrain,
    });
  }

  #snapshot(): MemoryHostState {
    const semantic = this.#semantic.state;
    return Object.freeze({
      phase: this.#phase,
      sessionGeneration: semantic.sessionGeneration.toString(),
      routeGeneration: this.#routeGeneration.toString(),
      resizeEpoch: this.#resizeEpoch.toString(),
      viewport: this.#terminal.viewport,
      committed: semantic.committed,
      committedRevision: semantic.committedRevision?.toString() ?? null,
      invalidationEpoch: semantic.invalidationEpoch.toString(),
      baselineRevision: this.#baselineRevision?.toString() ?? null,
      pendingTransaction: this.#pending === null ? null : this.#transactionTrace("pending"),
      writer: this.#writer.snapshot(),
      terminal: this.#terminal.snapshot(),
      recoveryState: this.#recoveryState,
      closeReason: this.#closeReason,
    });
  }
}

export function createMemoryHost(
  sessionGeneration: bigint,
  options: MemoryHostOptions = {},
): MemoryHost {
  return new MemoryHost(sessionGeneration, options);
}

export function createMemoryTerminal(options: MemoryTerminalOptions = {}): MemoryTerminal {
  return new MemoryTerminal(options);
}

export function createFaultingWriter(options: FaultingWriterOptions = {}): FaultingWriter {
  return new FaultingWriter(options.terminal ?? new MemoryTerminal(), options.faults);
}

function memorySuccess<Value>(value: Value): MemoryHostResult<Value> {
  return Object.freeze({ ok: true, value });
}

function memoryFailure(
  code: MemoryHostErrorCode,
  errorClass: MemoryHostErrorClass,
  operation: MemoryHostOperation,
  expected: string,
  received: string,
  remedy: string,
  terminalOutcome: MemoryHostError["terminalOutcome"],
  cause: ReturnType<typeof redactedCauseMetadata> | null = null,
): MemoryHostResult<never> {
  const error: MemoryHostError = Object.freeze({
    code,
    class: errorClass,
    operation,
    severity: "error",
    retryability: "after-correction",
    terminalOutcome,
    contractId: "sytui.core",
    contractRevision: "0.2",
    instanceId: null,
    generation: null,
    correlationId: null,
    traceId: null,
    cause,
    redacted: true,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
  });
  return Object.freeze({ ok: false, error });
}

function validateViewport(viewport: MemoryViewport): MemoryHostResult<MemoryViewport> {
  if (
    !Number.isSafeInteger(viewport.columns) ||
    !Number.isSafeInteger(viewport.rows) ||
    viewport.columns < 1 ||
    viewport.rows < 1 ||
    viewport.columns > 1_000_000 ||
    viewport.rows > 1_000_000
  ) {
    return memoryFailure(
      "SYTUI_HOST_INVALID_VIEWPORT",
      "invalid-input",
      "host.resize",
      "positive viewport dimensions no larger than 1000000",
      "invalid viewport dimensions",
      "provide positive safe-integer columns and rows",
      "rejected",
    );
  }
  return memorySuccess(Object.freeze({ columns: viewport.columns, rows: viewport.rows }));
}

function validateViewportOrThrow(viewport: MemoryViewport): MemoryViewport {
  const checked = validateViewport(viewport);
  if (!checked.ok) throw new RangeError(checked.error.remedy);
  return checked.value;
}

function normalizeWriterFaultsOrThrow(faults: readonly WriterFault[]): readonly WriterFault[] {
  for (const fault of faults) {
    if (!Number.isSafeInteger(fault.offset) || fault.offset < 0) {
      throw new RangeError("writer fault offsets must be non-negative safe integers");
    }
    if (
      fault.kind === "short-write" &&
      (!Number.isSafeInteger(fault.acceptedBytes) || fault.acceptedBytes < 1)
    ) {
      throw new RangeError("short-write faults must accept at least one byte");
    }
  }
  return Object.freeze(faults.map((fault) => Object.freeze({ ...fault })));
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
