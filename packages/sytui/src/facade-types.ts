import type * as PublicTypes from "./public-types.ts";
import type { SytuiActionHandlers, SytuiActionPolicy, SytuiInputBinding } from "./input-binding.ts";

declare const SYTUI_APP_STATE: unique symbol;

/** Positive terminal dimensions accepted by the high-level facade. */
export interface SytuiTerminalDimensions {
  readonly columns: number;
  readonly rows: number;
}

/** Input stream contract accepted by the high-level terminal facade. */
export interface SytuiInputStream {
  readonly columns?: number;
  readonly isRaw?: boolean;
  /** Return whether the stream is paused when the host exposes flow state. */
  readonly isPaused?: () => boolean;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  setRawMode?(enabled: boolean): unknown;
}

/** Output stream contract accepted by the high-level terminal facade. */
export interface SytuiOutputStream {
  readonly columns?: number;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  write(bytes: Uint8Array): boolean;
}

export interface SytuiRenderOptions {
  readonly defaultViewport?: SytuiTerminalDimensions;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: PublicTypes.SytuiTheme;
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
}

/**
 * Terminal output budgets enforced by the high-level facade and Node host.
 * Other runtime and extension budgets belong to their owning host boundary.
 */
export interface SytuiResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
}

/** Conservative bounded defaults for small and medium terminal applications. */
export const DEFAULT_RESOURCE_PROFILE: SytuiResourceProfile = Object.freeze({
  profileId: "sytui.default",
  revision: "0.1",
  outputBytes: 4_194_304,
  terminalOperations: 65_536,
  writeBoundaries: 16_384,
});

/** Signals the owned Node boundary can observe before restoring the terminal. */
export type SytuiProcessSignal =
  | "SIGABRT"
  | "SIGBREAK"
  | "SIGHUP"
  | "SIGINT"
  | "SIGPIPE"
  | "SIGQUIT"
  | "SIGTERM";

/** POSIX job-control signals handled by a distinct, explicitly typed hook. */
export type SytuiJobControlSignal = "SIGCONT" | "SIGTSTP";

/** Process failures that require terminal restoration before default handling. */
export type SytuiProcessFailureEvent = "uncaughtException" | "unhandledRejection";

/** Controls whether a high-level app may change stdin flow state. */
export type StdioInputOwnership = "borrowed" | "owned";

/**
 * Controls physical terminal mouse reporting independently from render styles.
 *
 * `auto` preserves route-derived defaults, `capture` uses mouse reports only
 * after the selected route has negotiated support, and `passthrough` leaves
 * terminal text selection and other terminal-owned pointer gestures intact.
 */
export type SytuiMouseCapturePolicy = "auto" | "capture" | "passthrough";

/** Signal source recorded on a completed public run receipt. */
export type SytuiRunSignal = SytuiProcessSignal | "interrupt" | "terminate";

/** Stable public outcome for one high-level terminal run. */
export type SytuiRunOutcome = "closed" | "eof" | "terminated" | "unavailable";

/** Process-signal ownership for a high-level run. */
export type SytuiSignalPolicy = "owned" | "caller";

/** Explicit job-control boundary used by the owned high-level runner. */
export interface SytuiJobControlHooks {
  on(signal: SytuiJobControlSignal, listener: () => void): unknown;
  removeListener(signal: SytuiJobControlSignal, listener: () => void): unknown;
}

/** The process boundary used by the owned high-level runner. */
export interface SytuiProcessHooks {
  on(signal: SytuiProcessSignal, listener: () => void): unknown;
  removeListener(signal: SytuiProcessSignal, listener: () => void): unknown;
  /** Signals supported by this process boundary; absent means capability is probed on use. */
  readonly supportedSignals?: readonly SytuiProcessSignal[];
  /** Restore the default action after the terminal has been closed. */
  readonly raise?: (signal: SytuiProcessSignal) => void;
  /** Observe uncaught process failures while the owned runner restores the terminal. */
  readonly onFailure?: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly removeFailureListener?: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  /** Re-raise a process failure after owned terminal cleanup. */
  readonly rethrow?: (cause: unknown) => void;
}

/**
 * Complete process capabilities required by the owned high-level runner.
 * Caller-owned embeddings may provide only the hooks they use.
 */
export interface SytuiOwnedProcessHooks extends SytuiProcessHooks {
  readonly raise: (signal: SytuiProcessSignal) => void;
  readonly onFailure: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly removeFailureListener: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly rethrow: (cause: unknown) => void;
}

export interface SytuiInterruptOptions {
  /** Disable both raw Ctrl-C handling and process signal ownership. */
  readonly enabled?: boolean;
  /** Reacquire terminal modes and repaint around POSIX job-control signals. */
  readonly jobControl?: boolean;
  /** Optional stop callback used by an embedding process boundary. */
  readonly jobControlStop?: () => void;
  /** Explicit SIGTSTP/SIGCONT boundary; never inferred from process hooks. */
  readonly jobControlSource?: SytuiJobControlHooks;
  /** Leave process signal ownership with the caller for this high-level run. */
  readonly signalPolicy?: SytuiSignalPolicy;
  /** Inject process hooks for tests or an embedding runtime. */
  readonly process?: SytuiProcessHooks;
}

/** Immutable interaction snapshot exposed by a high-level application. */
export interface SytuiInteractionSnapshot {
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: SytuiTerminalDimensions | null;
}

export type SytuiInteractionRoute =
  | "focus"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";

/** Result of one semantic interaction route. */
export interface SytuiInteractionReceipt {
  readonly command: PublicTypes.SytuiCommandInvocation | null;
  readonly event: PublicTypes.SytuiInputEvent;
  readonly handled: boolean;
  readonly keyboard: PublicTypes.SytuiKeyboardOutcome | null;
  readonly pointer: PublicTypes.SytuiPointerOutcome | null;
  readonly route: SytuiInteractionRoute;
  readonly targetId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: SytuiTerminalDimensions | null;
}

/** Complete interaction metadata committed with a rendered frame. */
export interface SytuiInteractionArtifacts {
  readonly accessibility: PublicTypes.SytuiAccessibilitySnapshot;
  readonly bindings: readonly PublicTypes.SytuiCommandDefinition[];
  readonly commandTargets?: readonly PublicTypes.SytuiSceneRenderCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly PublicTypes.SytuiFocusScopeDefinition[];
  readonly hitRegions: readonly PublicTypes.SytuiHitRegion[];
  readonly parents: readonly PublicTypes.SytuiSceneRenderParent[];
  readonly sceneRevision: string;
  readonly sessionGeneration: string;
  readonly targets: readonly PublicTypes.SytuiInteractionTarget[];
}

/** Callback-only interaction customization; registry construction stays internal. */
export interface SytuiInteractionOptions {
  /** Command observer; any returned value is ignored by the terminal host. */
  readonly onCommand?: (invocation: PublicTypes.SytuiCommandInvocation) => void;
  readonly onCommandAsync?: (
    invocation: PublicTypes.SytuiCommandInvocation,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onKey?: (event: PublicTypes.SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (
    event: PublicTypes.SytuiInputKeyEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onMouse?: (event: PublicTypes.SytuiInputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (
    event: PublicTypes.SytuiInputMouseEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onPaste?: (event: PublicTypes.SytuiInputPasteEvent) => boolean | void;
  readonly onPasteAsync?: (
    event: PublicTypes.SytuiInputPasteEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onResize?: (event: PublicTypes.SytuiInputResizeEvent) => void;
  /** Called for native IME start/update/end/cancel phases. */
  readonly onComposition?: (event: PublicTypes.SytuiInputTextEvent) => boolean | void;
  readonly onCompositionAsync?: (
    event: PublicTypes.SytuiInputTextEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  /** Lifecycle hooks allow embedders to observe focus and suspend cancellation. */
  readonly onFocus?: (event: PublicTypes.SytuiInputFocusEvent) => void;
  readonly onFocusAsync?: (
    event: PublicTypes.SytuiInputFocusEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onSignal?: (event: PublicTypes.SytuiInputSignalEvent) => void;
  readonly onSignalAsync?: (
    event: PublicTypes.SytuiInputSignalEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onText?: (event: PublicTypes.SytuiInputTextEvent) => boolean | void;
  readonly onTextAsync?: (
    event: PublicTypes.SytuiInputTextEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
}

export type SytuiInteractionDispatchResult =
  PublicTypes.SytuiInteractionResult<SytuiInteractionReceipt>;

/** Programmatic input surface shared by terminal hosts and deterministic tests. */
export interface SytuiInteraction {
  readonly artifacts: SytuiInteractionArtifacts | null;
  readonly snapshot: SytuiInteractionSnapshot;
  dispatch(event: PublicTypes.SytuiInputEvent): SytuiInteractionDispatchResult;
  dispatchAsync(event: PublicTypes.SytuiInputEvent): Promise<SytuiInteractionDispatchResult>;
  dispatchBatchAsync(
    events: readonly PublicTypes.SytuiInputEvent[],
  ): Promise<readonly SytuiInteractionDispatchResult[]>;
}

/** Bounded Windows build evidence used to select the ConPTY route. */
export interface SytuiConptyBuild {
  readonly major: number;
  readonly minor: number;
  readonly build: number;
}

/** Terminal environment hints accepted by the high-level Node facade. */
export interface SytuiTerminalEnvironment {
  /**
   * A caller-provided Windows build witness. The host validates this tuple
   * before enabling ConPTY; malformed or unsupported evidence falls back to
   * the control-free route.
   */
  readonly conptyBuild?: SytuiConptyBuild;
  /** Trusted initial dimensions used when no explicit render viewport is set. */
  readonly dimensions?: SytuiTerminalDimensions;
  readonly inputIsTTY?: boolean;
  /** Optional route identity used to scope capability witnesses. */
  readonly route?: "direct" | "pipe" | "ssh" | "tmux" | "zellij" | "screen";
  /** Optional route-scoped terminal mode evidence. */
  readonly capabilities?: Readonly<{
    readonly route?: "direct" | "pipe" | "ssh" | "tmux" | "zellij" | "screen";
    readonly alternateScreen?: boolean;
    readonly bracketedPaste?: boolean;
    readonly cursor?: boolean;
    readonly mouse?: boolean;
  }>;
  /** Optional environment-level physical mouse policy for host integrations. */
  readonly mouseCapture?: SytuiMouseCapturePolicy;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  readonly term?: string;
}

/**
 * Private-incubation host integration controls for deterministic embeddings.
 *
 * These options are deliberately nested so the default application contract
 * remains semantic. They are available for injected streams, lifecycle
 * ownership, and route evidence while the package is not a public release.
 */
export interface SytuiAdvancedAppOptions {
  readonly environment?: SytuiTerminalEnvironment;
  readonly input?: SytuiInputStream;
  /** `borrowed` leaves caller-managed stdin flow untouched; `owned` is the default. */
  readonly inputOwnership?: StdioInputOwnership;
  /** Request application mouse reports or preserve terminal text selection. */
  readonly mouseCapture?: SytuiMouseCapturePolicy;
  readonly output?: SytuiOutputStream;
  readonly rawMode?: boolean;
  readonly surfaceId?: string;
  /** Observe bounded input receipts without owning the terminal lifecycle. */
  readonly onRead?: (receipt: SytuiInputReadReceipt) => void;
  readonly interrupts?: SytuiInterruptOptions;
  readonly resourceProfile?: SytuiResourceProfile;
}

/** Public lifecycle state for one high-level terminal application. */
export type SytuiAppState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

/** Snapshot of application lifecycle and frame progress. */
export interface SytuiAppSnapshot {
  readonly frameId: string | null;
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly state: SytuiAppState;
}

/** Read result delivered to the optional high-level input observer. */
export interface SytuiInputReadReceipt {
  readonly error: unknown;
  readonly events: readonly PublicTypes.SytuiInputEvent[];
  readonly outcome: "eof" | "events" | "unavailable";
}

/** Public write result; session and writer receipts remain host-owned. */
export interface SytuiWriteReceipt {
  readonly probeError: unknown;
  readonly probeReadiness: "failed" | "not-requested" | "quarantined" | "ready";
}

/** A teardown issue reported by a high-level close. */
export interface SytuiCloseIssue {
  readonly error: unknown;
  readonly outcome: "failed" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

/** One teardown step reported by a high-level close. */
export interface SytuiCloseStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

/** Public close report; terminal implementation details stay private. */
export interface SytuiCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly SytuiCloseIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly SytuiCloseStep[];
}

/** One bounded step through the high-level input and render lifecycle. */
export interface SytuiStepReceipt {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly input: SytuiInputReadReceipt;
  readonly output: SytuiWriteReceipt | null;
  readonly outcome: "eof" | "events" | "unavailable";
}

/** Completion receipt returned by the high-level application runner. */
export interface SytuiRunReceipt {
  readonly close: SytuiCloseReport;
  readonly error: unknown;
  readonly framesWritten: number;
  readonly inputEvents: number;
  /** The signal that requested closure, when a signal path ended the run. */
  readonly signal: SytuiRunSignal | null;
  readonly outcome: SytuiRunOutcome;
  readonly steps: number;
}

/** Render lifecycle phase visible to a high-level render root. */
export type SytuiRenderReason = "initial" | "input" | "refresh";

/** Context supplied to a high-level render root. */
export interface SytuiRenderContext {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly interaction: SytuiInteractionSnapshot;
  readonly previousFrame: PublicTypes.SytuiCellFrame | null;
  readonly reason: SytuiRenderReason;
}

/** Frame output accepted from a high-level render root. */
export interface SytuiRenderOutput {
  readonly artifacts?: SytuiInteractionArtifacts;
  readonly frame: PublicTypes.SytuiCellFrame;
  readonly reuseArtifacts?: true;
  readonly onCommit?: () => void;
}

/** Explicit high-level options for the standard SyTUI application facade. */
export interface SytuiAppOptions<State> {
  readonly source: PublicTypes.AppSource<State>;
  /** Optional application commands compiled through the host interaction registry. */
  readonly keymap?: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap;
  /** Bounded compiler controls used when `keymap` is an authored definition. */
  readonly keymapOptions?: PublicTypes.SytuiKeymapCompileOptions;
  /** Optional semantic host integration controls for private incubation use. */
  readonly advanced?: SytuiAdvancedAppOptions;
  /** Callback-only interaction customization; registry construction stays internal. */
  readonly interactionOptions?: SytuiInteractionOptions;
  /** Semantic command handlers shared by keyboard and pointer routes. */
  readonly actions?: SytuiActionHandlers;
  /** Missing action handlers fail by default; opt in to unmanaged commands. */
  readonly actionPolicy?: SytuiActionPolicy;
  /** Optional controller bridge for the focused public `<Input>`. */
  readonly inputBinding?: SytuiInputBinding;
  /** Multiple independently-owned public inputs keyed by numeric scene node ID. */
  readonly inputBindings?: readonly SytuiInputBinding[];
  readonly render?: SytuiRenderOptions;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: PublicTypes.SytuiTheme;
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
}

/** The lifecycle surface returned by the high-level facade. */
export interface SytuiApp<State> {
  /** @internal Keeps the state parameter attached without exposing source state. */
  readonly [SYTUI_APP_STATE]?: State;
  readonly snapshot: SytuiAppSnapshot;
  readonly interaction: SytuiInteraction;
  /** Immutable application keymap published alongside scene bindings. */
  readonly keymap: PublicTypes.SytuiCompiledKeymap | null;
  readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment>;
  /** Last source or facade lifecycle failure observed without an awaiter. */
  readonly lastError: unknown;
  start(): Promise<SytuiAppSnapshot>;
  step(): Promise<SytuiStepReceipt>;
  run(): Promise<SytuiRunReceipt>;
  close(): Promise<SytuiCloseReport>;
  invalidate(): Promise<SytuiWriteReceipt | null>;
  whenIdle(): Promise<void>;
  /** Close the terminal and restore owned input/mode/listener state. */
  dispose(): Promise<SytuiCloseReport>;
}

export type SytuiRenderRoot = (
  root: PublicTypes.UIElement,
  context: SytuiRenderContext,
) => SytuiRenderOutput;

/** A render function accepted by the low-ceremony source factory. */
export type SytuiSourceRender<State> = (
  state: State,
  context?: PublicTypes.RenderContext,
) => PublicTypes.UIElement;

/** The minimal source definition for an application-owned state store. */
export interface SytuiAppSourceOptions<State> {
  readonly initialState: State;
  readonly render: SytuiSourceRender<State>;
}

/** A source with a small, synchronous state update surface for app code. */
export interface SytuiAppSource<State> extends PublicTypes.AppSource<State> {
  /** Replace the snapshot, including when the snapshot itself is callable. */
  setState(next: State): void;
  /** Derive a replacement snapshot from the current value. */
  updateState(updater: (current: State) => State): void;
}

/** A static element or a viewport-aware element factory. */
export type SytuiStaticSource =
  | PublicTypes.UIElement
  | ((context?: PublicTypes.RenderContext) => PublicTypes.UIElement);

/**
 * Create an app source without repeating subscription and disposal plumbing.
 * State updates notify subscribers synchronously and are ignored after dispose.
 */
