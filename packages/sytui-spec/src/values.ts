import type { SemanticRole } from "./semantic-roles.ts";

export type Uint64String = string;
export type Sha256Digest = string;

export type ActionId = bigint;
export type Generation = bigint;
export type NodeId = bigint;
export type Revision = bigint;
export type SurfaceId = bigint;

export interface ContractIdentity {
  readonly contractId: "sytui.core";
  readonly revision: "0.7";
}

export type SurfaceKind = "fixed" | "fullscreen" | "inline" | "virtual";

export interface SceneSurface {
  readonly id: Uint64String;
  readonly kind: SurfaceKind;
  readonly columns: number;
  readonly rows: number;
  readonly ownership: "entire-viewport" | "owned-region";
}

export interface SurfaceRoot {
  readonly surfaceId: Uint64String;
  readonly nodeId: Uint64String;
}

export type PrimitiveKind =
  | "CustomSurface"
  | "Input"
  | "Overlay"
  | "Portal"
  | "ScrollArea"
  | "Text"
  | "View";

export type LengthValue =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly basisPoints: number; readonly kind: "percent" }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

export interface LayoutStyle {
  readonly direction: "column" | "row";
  readonly width: LengthValue;
  readonly height: LengthValue;
  readonly gap: number;
  readonly padding: number;
  readonly overflow: "clip" | "scroll" | "visible";
}

export interface PaintStyle {
  readonly foreground: string;
  readonly background: string;
  readonly emphasis: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

export interface InteractionStyle {
  readonly disabled: boolean;
  readonly focusable: boolean;
  readonly pointerEvents: "auto" | "none";
}

export interface DeclaredStyle {
  readonly layout: LayoutStyle;
  readonly paint: PaintStyle;
  readonly interaction: InteractionStyle;
}

export interface SemanticState {
  /** Canonical state for checkbox, radio, and switch roles. */
  readonly checked: boolean | null;
  /** Whether the semantic node is unavailable for interaction. */
  readonly disabled: boolean;
  /** Canonical state for expandable controls and tree or grid rows. */
  readonly expanded: boolean | null;
  /** Canonical state for options, tabs, rows, cells, and tree items. */
  readonly selected: boolean;
}

export interface SemanticInput {
  /** Role-specific state support and live defaults are exported by semanticRoleSemantics. */
  readonly role: SemanticRole;
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: SemanticState;
  readonly relationships: readonly Uint64String[];
  readonly live: "assertive" | "off" | "polite";
  readonly sensitive: boolean;
}

export interface KeyboardRoute {
  readonly keys: readonly string[];
}

export interface PointerRoute {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button: "auxiliary" | "primary" | "secondary" | null;
}

export interface ActionBinding {
  readonly actionId: Uint64String;
  readonly commandId: string;
  readonly title: string;
  readonly disabled: boolean;
  readonly keyboardRoutes: readonly KeyboardRoute[];
  readonly pointerRoutes: readonly PointerRoute[];
}

export type PrimitiveProps =
  | Readonly<{ readonly kind: "custom-surface"; readonly protocol: string; readonly alt: string }>
  | Readonly<{
      readonly kind: "input";
      readonly value: string;
      readonly placeholder: string;
      readonly multiline: boolean;
    }>
  | Readonly<{
      readonly kind: "overlay";
      readonly layer: "chrome" | "modal" | "popover" | "system";
    }>
  | Readonly<{ readonly kind: "portal" }>
  | Readonly<{
      readonly kind: "scroll-area";
      readonly offsetColumn: number;
      readonly offsetRow: number;
    }>
  | Readonly<{
      readonly kind: "text";
      readonly text: string;
      readonly selectable: boolean;
      /** Optional theme glyph identity; absent means authored text. */
      readonly glyph?: string;
    }>
  | Readonly<{ readonly kind: "view"; readonly label: string | null }>;

export interface SceneNode {
  readonly id: Uint64String;
  readonly kind: PrimitiveKind;
  readonly children: readonly Uint64String[];
  readonly props: PrimitiveProps;
  readonly style: DeclaredStyle;
  readonly semantics: SemanticInput | null;
  readonly bindings: readonly ActionBinding[];
  readonly portalTarget: Uint64String | null;
  /** Explicit visual anchor for an admitted popover surface. */
  readonly anchorId?: Uint64String;
}

export interface SceneSnapshot {
  readonly spec: ContractIdentity;
  readonly sessionGeneration: Uint64String;
  readonly baseRevision: Uint64String | null;
  readonly revision: Uint64String;
  readonly surfaces: readonly SceneSurface[];
  readonly roots: readonly SurfaceRoot[];
  readonly nodes: readonly SceneNode[];
}

export interface SceneSnapshotValue {
  readonly spec: ContractIdentity;
  readonly sessionGeneration: Generation;
  readonly baseRevision: Revision | null;
  readonly revision: Revision;
  readonly surfaces: readonly Readonly<Omit<SceneSurface, "id"> & { readonly id: SurfaceId }>[];
  readonly roots: readonly Readonly<{ readonly surfaceId: SurfaceId; readonly nodeId: NodeId }>[];
  readonly nodes: readonly Readonly<
    Omit<SceneNode, "children" | "id" | "portalTarget"> & {
      readonly children: readonly NodeId[];
      readonly id: NodeId;
      readonly portalTarget: SurfaceId | null;
    }
  >[];
}

export interface SemanticNodeProjection {
  readonly id: Uint64String;
  readonly parentId: Uint64String | null;
  readonly semantics: SemanticInput;
  readonly actionIds: readonly Uint64String[];
}

export type SemanticEvent =
  | Readonly<{
      readonly kind: "keyboard";
      readonly sequence: Uint64String;
      readonly targetId: Uint64String;
      readonly key: string;
      readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly sequence: Uint64String;
      readonly targetId: Uint64String;
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly column: number;
      readonly row: number;
    }>
  | Readonly<{
      readonly kind: "action";
      readonly sequence: Uint64String;
      readonly targetId: Uint64String;
      readonly actionId: Uint64String;
      readonly commandId: string;
      readonly inputRoute: "keyboard" | "pointer" | "programmatic";
      readonly outcome: "cancelled" | "completed" | "failed" | "rejected";
    }>
  | Readonly<{
      readonly kind: "lifecycle";
      readonly sequence: Uint64String;
      readonly state: "active" | "closed" | "closing" | "desynchronized" | "opening" | "recovering";
      readonly outcome: "completed" | "failed" | "pending";
    }>
  | Readonly<{
      readonly kind: "capability";
      readonly sequence: Uint64String;
      readonly feature: string;
      readonly state: "disabled" | "observed" | "unknown" | "unsupported";
      readonly routeGeneration: Uint64String;
    }>;

export interface SemanticSnapshot {
  readonly spec: Readonly<{ readonly contractId: "events"; readonly revision: "0.4" }>;
  readonly sessionGeneration: Uint64String;
  readonly revision: Uint64String;
  readonly focusedNodeId: Uint64String | null;
  readonly selectedNodeIds: readonly Uint64String[];
  readonly nodes: readonly SemanticNodeProjection[];
  readonly trace: readonly SemanticEvent[];
}

export interface CellStyleRecord {
  readonly id: Uint64String;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

export interface CellLinkRecord {
  readonly id: Uint64String;
  readonly uri: string;
}

export interface OwnerSpan {
  readonly id: Uint64String;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: Uint64String;
  readonly linkId: Uint64String | null;
  readonly semanticOwner: Uint64String;
  readonly hitOwner: Uint64String | null;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}

export type FrameCell =
  | Readonly<{
      readonly kind: "empty";
      readonly styleId: Uint64String;
      readonly linkId: Uint64String | null;
    }>
  | Readonly<{ readonly kind: "head"; readonly spanId: Uint64String }>
  | Readonly<{
      readonly kind: "continuation";
      readonly spanId: Uint64String;
      readonly headOffset: number;
    }>;

export interface CellFrame {
  readonly spec: Readonly<{ readonly contractId: "CellFrame"; readonly revision: "0.2" }>;
  readonly frameId: Uint64String;
  readonly sceneRevision: Uint64String;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: Sha256Digest;
  readonly themeProfileHash: Sha256Digest;
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly shape: "bar" | "block" | "underline";
  }> | null;
  readonly styles: readonly CellStyleRecord[];
  readonly links: readonly CellLinkRecord[];
  readonly spans: readonly OwnerSpan[];
  readonly cells: readonly FrameCell[];
  readonly frameHash: Sha256Digest;
}

export interface RouteHop {
  readonly kind: "conpty" | "screen" | "ssh" | "terminal" | "tmux" | "zellij";
  readonly name: string;
  readonly version: string | null;
  readonly configurationHash: Sha256Digest | null;
}

export interface RouteEvidence {
  readonly routeId: string;
  readonly routeGeneration: Uint64String;
  readonly observedAt: Uint64String;
  readonly topology: readonly RouteHop[];
}

export interface CapabilityEvidenceRecord {
  readonly feature: string;
  readonly state: "disabled" | "observed" | "unknown" | "unsupported";
  readonly source: "configuration" | "environment" | "probe" | "route-observation" | "user";
  readonly routeGeneration: Uint64String;
  readonly recognition: "confirmed" | "unknown";
  readonly conflict: boolean;
}

export interface CapabilitySnapshot {
  readonly routeGeneration: Uint64String;
  readonly evidence: readonly CapabilityEvidenceRecord[];
}

export interface ResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly messageBytes: number;
  readonly sceneNodes: number;
  readonly sceneDepth: number;
  readonly pendingTasks: number;
  readonly eventsPerSecond: number;
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
  readonly persistentStateBytes: number;
  readonly restartsPerMinute: number;
}

export interface ModeLease {
  readonly mode: "alternate-screen" | "bracketed-paste" | "cursor" | "focus" | "mouse" | "raw";
  readonly count: number;
  readonly priorState: "disabled" | "enabled" | "unknown";
  readonly targetState: "disabled" | "enabled";
  readonly state: "acquired" | "released" | "restoring";
}

export type TerminalOperation =
  | Readonly<{ readonly kind: "cursor"; readonly column: number; readonly row: number }>
  | Readonly<{ readonly kind: "style"; readonly styleId: Uint64String }>
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{ readonly kind: "erase"; readonly cells: number }>
  | Readonly<{ readonly kind: "link"; readonly linkId: Uint64String | null }>
  | Readonly<{ readonly kind: "feature"; readonly feature: string; readonly enabled: boolean }>;

export interface TerminalTransaction {
  readonly spec: Readonly<{
    readonly contractId: "TerminalTransaction";
    readonly revision: "0.2";
  }>;
  readonly transactionId: Uint64String;
  readonly baselineFrameId: Uint64String | null;
  readonly targetFrameId: Uint64String;
  readonly routeEvidence: RouteEvidence;
  readonly capabilitySnapshot: CapabilitySnapshot;
  readonly resourceProfile: ResourceProfile;
  readonly modeEpoch: Uint64String;
  readonly operations: readonly TerminalOperation[];
  readonly encodedBase64: string;
  readonly writeBoundaries: readonly number[];
  readonly acceptedByteOffset: number;
  readonly writerState:
    | "desynchronized"
    | "failed"
    | "idle"
    | "recovering"
    | "writerAccepted"
    | "writing";
  readonly recoveryState: "full-frame-required" | "none" | "reconciling" | "restored";
  readonly modeLeases: readonly ModeLease[];
  readonly outcome: "completed" | "desynchronized" | "failed" | "pending";
}

export interface AccessibilityNode {
  readonly id: Uint64String;
  readonly parentId: Uint64String | null;
  readonly role: SemanticInput["role"];
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: SemanticState;
  readonly relationships: readonly Uint64String[];
  readonly actions: readonly ("activate" | "decrement" | "focus" | "increment" | "set-value")[];
  readonly textRange: Readonly<{ readonly start: number; readonly end: number }> | null;
  readonly bounds: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
    readonly coordinateSpace: "surface-cells";
  }> | null;
  readonly redacted: boolean;
}

export interface AccessibilitySnapshot {
  readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.4" }>;
  readonly sessionGeneration: Uint64String;
  readonly revision: Uint64String;
  readonly focusedNodeId: Uint64String | null;
  readonly nodes: readonly AccessibilityNode[];
  readonly textualProjection: readonly Readonly<{
    readonly nodeId: Uint64String;
    readonly order: number;
    readonly text: string;
  }>[];
  readonly liveUpdates: readonly Readonly<{
    readonly nodeId: Uint64String;
    readonly politeness: "assertive" | "polite";
    readonly text: string;
  }>[];
  readonly fullResync: boolean;
}

export interface BridgeAction {
  readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.4" }>;
  readonly sessionGeneration: Uint64String;
  readonly revision: Uint64String;
  readonly nodeId: Uint64String;
  readonly action: "activate" | "decrement" | "focus" | "increment" | "set-value";
  readonly value: string | null;
}

export interface CapabilityRequest {
  readonly capability: string;
  readonly required: boolean;
  readonly scope: string;
}

export interface ExtensionManifest {
  readonly manifestRevision: "0.1";
  readonly packageId: string;
  readonly artifactVersion: string;
  readonly artifactDigest: Sha256Digest;
  readonly contractId: "sytui.core";
  readonly contractRevision: "0.7";
  readonly semanticHash: Sha256Digest;
  readonly contributionId: string;
  readonly displayName: string;
  readonly extensionClass: "backend" | "component" | "declarative" | "library";
  readonly capabilityRequests: readonly CapabilityRequest[];
  readonly resourceProfile: ResourceProfile;
  readonly stateSchemaRevision: Uint64String;
  readonly platforms: readonly string[];
  readonly licenseExpression: string;
  readonly publisher: Readonly<{ readonly name: string; readonly source: string }>;
  readonly provenanceDigest: Sha256Digest | null;
}

export interface FailureRecord {
  readonly code: string;
  readonly class:
    | "cancelled"
    | "contract-mismatch"
    | "host-failure"
    | "internal-invariant"
    | "invalid-input"
    | "resource-limit"
    | "security-refusal"
    | "stale-generation"
    | "terminal-desynchronized"
    | "unavailable-capability";
  readonly operation: string;
  readonly severity: "error" | "fatal" | "warning";
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly remedy: string;
  readonly terminalOutcome:
    | "cancelled"
    | "completed"
    | "desynchronized"
    | "failed"
    | "rejected"
    | "unavailable";
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly instanceId: Uint64String | null;
  readonly generation: Uint64String | null;
  readonly correlationId: Uint64String | null;
  readonly traceId: Uint64String | null;
  readonly committedRevision: Uint64String | null;
  readonly cause: Readonly<{
    readonly kind: "error" | "unknown";
    readonly name: "Error" | "unknown";
    readonly messageLength: number | null;
    readonly redacted: true;
  }> | null;
  readonly redacted: true;
}

export type TaskOutcome =
  | Readonly<{
      readonly kind: "completed";
      readonly taskId: Uint64String;
      readonly resultId: string;
    }>
  | Readonly<{ readonly kind: "cancelled"; readonly taskId: Uint64String; readonly reason: string }>
  | Readonly<{
      readonly kind: "unavailable";
      readonly taskId: Uint64String;
      readonly capability: string;
    }>
  | Readonly<{
      readonly kind: "failed";
      readonly taskId: Uint64String;
      readonly failure: FailureRecord;
    }>;

export interface Scenario {
  readonly spec: Readonly<{ readonly contractId: "scenarios"; readonly revision: "0.2" }>;
  readonly scenarioId: string;
  readonly contractHash: Sha256Digest;
  readonly seed: Uint64String;
  readonly initialViewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly unicodeProfileHash: Sha256Digest;
  readonly themeHash: Sha256Digest;
  readonly routeEvidence: RouteEvidence;
  readonly capabilitySnapshot: CapabilitySnapshot;
  readonly events: readonly ScenarioEvent[];
  readonly expectedOutcome: "closed" | "completed" | "desynchronized" | "failed" | "unavailable";
}

export type ScenarioEvent =
  | Readonly<{
      readonly kind: "input";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly inputId: string;
      readonly route: "keyboard" | "pointer";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly columns: number;
      readonly rows: number;
      readonly routeGeneration: Uint64String;
    }>
  | Readonly<{
      readonly kind: "output-capacity";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly bytes: number;
    }>
  | Readonly<{
      readonly kind: "external-result";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly resultId: string;
      readonly outcome: "cancelled" | "completed" | "failed" | "unavailable";
    }>
  | Readonly<{
      readonly kind: "fault";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly faultId: string;
      readonly boundary: string;
      readonly atOffset: number | null;
    }>
  | Readonly<{
      readonly kind: "close";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly reason: "cancelled" | "failure" | "normal";
    }>;

export interface TraceRecord {
  readonly spec: Readonly<{ readonly contractId: "traces"; readonly revision: "0.2" }>;
  readonly traceSchema: "0.1";
  readonly contractHash: Sha256Digest;
  readonly buildHash: Sha256Digest;
  readonly sessionId: Uint64String;
  readonly runId: Uint64String;
  readonly sequence: Uint64String;
  readonly monotonicMicros: Uint64String;
  readonly semanticRevision: Uint64String;
  readonly frameId: Uint64String | null;
  readonly routeGeneration: Uint64String;
  readonly boundary: string;
  readonly direction: "in" | "internal" | "out";
  readonly eventKind: string;
  readonly phase: string;
  readonly result: string;
  readonly errorCode: string | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly capabilityProfileHash: Sha256Digest;
  readonly unicodeProfileHash: Sha256Digest;
  readonly themeHash: Sha256Digest;
  readonly queueDepth: number;
  readonly bytesAttempted: number;
  readonly bytesAccepted: number;
  readonly droppedTraceRecords: number;
}

export interface TraceGap {
  readonly spec: Readonly<{ readonly contractId: "traces"; readonly revision: "0.2" }>;
  readonly traceSchema: "0.1";
  readonly sessionId: Uint64String;
  readonly runId: Uint64String;
  readonly fromSequence: Uint64String;
  readonly toSequence: Uint64String;
  readonly droppedRecords: number;
  readonly reason: "buffer-overflow" | "disabled" | "sampling";
}

export interface BenchmarkEnvironment {
  readonly environmentId: string;
  readonly os: string;
  readonly architecture: string;
  readonly cpu: string;
  readonly memoryBytes: number;
  readonly runtime: string;
  readonly compiler: string;
  readonly powerPolicy: string;
  readonly routeHash: Sha256Digest;
  readonly artifactHash: Sha256Digest;
  readonly clock: string;
}

export interface BenchmarkResult {
  readonly benchmarkRevision: "0.1";
  readonly workloadId:
    | "W00"
    | "W01"
    | "W02"
    | "W03"
    | "W04"
    | "W05"
    | "W06"
    | "W07"
    | "W08"
    | "W09"
    | "W10"
    | "W11";
  readonly environmentId: string;
  readonly artifactHash: Sha256Digest;
  readonly correctnessHash: Sha256Digest;
  readonly status: "available" | "failed" | "unavailable";
  readonly samples: number;
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly p99Micros: number;
  readonly maxMicros: number;
  readonly cpuMicros: number;
  readonly allocations: number;
  readonly rssBytes: number;
  readonly queuePeak: number;
  readonly bytes: number;
  readonly writeCalls: number;
  readonly changedCells: number;
}
