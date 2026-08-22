import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  createFacadeInteractionHost,
  createNodeTerminalApp,
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  TerminalAppError,
  type InputParserEvent as InternalInputParserEvent,
  type InputInteractionHost,
  type InputInteractionHostOptions,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostWriteReceipt,
  type TerminalAppSnapshot,
  type TerminalAppStepReceipt,
  type TerminalAppRunReceipt,
  type InputInteractionArtifactSnapshot,
  type StdioInputStream,
  type StdioOutputStream,
  type TerminalDimensions,
} from "@sytui/host-node";
import { renderElement, type SceneRenderOptions as InternalSceneRenderOptions } from "@sytui/jsx";
import type * as PublicTypes from "./public-types.ts";
import {
  createActionInteractionOptions,
  normalizeInputBindings,
  synchronizeBoundInputFocus,
  validateInputBindings,
  type SytuiActionHandlers,
  type SytuiInputBinding,
} from "./input-binding.ts";

export type * from "./public-types.ts";

export {
  SytuiAppError,
  formatSytuiError,
  isSytuiError,
  type SytuiAppErrorOptions,
  type SytuiError,
} from "./errors.ts";

export type { SytuiActionHandlers, SytuiInputBinding } from "./input-binding.ts";

const DEFAULT_VIEWPORT = DEFAULT_TERMINAL_DIMENSIONS;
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

/** Resource budget used when an application does not need a custom profile. */
export interface SytuiResourceProfile {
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

/** Conservative bounded defaults for small and medium terminal applications. */
export const DEFAULT_RESOURCE_PROFILE: SytuiResourceProfile = Object.freeze({
  profileId: "sytui.default",
  revision: "0.1",
  memoryBytes: 16_777_216,
  stackBytes: 1_048_576,
  executionMicros: 1_000_000,
  hostCallMicros: 100_000,
  messageBytes: 4_194_304,
  sceneNodes: 4_096,
  sceneDepth: 256,
  pendingTasks: 64,
  eventsPerSecond: 1_000,
  outputBytes: 4_194_304,
  terminalOperations: 65_536,
  writeBoundaries: 16_384,
  persistentStateBytes: 0,
  restartsPerMinute: 10,
});

/** Signals for which the facade can request an orderly terminal close. */
export type SytuiProcessSignal = "SIGINT" | "SIGTERM";

/** Process-signal ownership for a high-level run. */
export type SytuiSignalPolicy = "owned" | "caller";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;

/** The narrow process boundary used by the owned high-level runner. */
export interface SytuiProcessHooks {
  on(signal: SytuiProcessSignal, listener: () => void): unknown;
  removeListener(signal: SytuiProcessSignal, listener: () => void): unknown;
}

export interface SytuiInterruptOptions {
  /** Disable both raw Ctrl-C handling and process signal ownership. */
  readonly enabled?: boolean;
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
  readonly onCommand?: (invocation: PublicTypes.SytuiCommandInvocation) => undefined;
  readonly onCommandAsync?: (
    invocation: PublicTypes.SytuiCommandInvocation,
  ) => undefined | Promise<void>;
  readonly onKey?: (event: PublicTypes.SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (
    event: PublicTypes.SytuiInputKeyEvent,
  ) => boolean | void | Promise<boolean | void>;
  readonly onPaste?: (event: PublicTypes.SytuiInputPasteEvent) => boolean | void;
  readonly onPasteAsync?: (
    event: PublicTypes.SytuiInputPasteEvent,
  ) => boolean | void | Promise<boolean | void>;
  readonly onResize?: (event: PublicTypes.SytuiInputResizeEvent) => void;
  readonly onText?: (event: PublicTypes.SytuiInputTextEvent) => boolean | void;
  readonly onTextAsync?: (
    event: PublicTypes.SytuiInputTextEvent,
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
  readonly outcome: "closed" | "eof" | "unavailable";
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
  /** Optional semantic host integration controls for private incubation use. */
  readonly advanced?: SytuiAdvancedAppOptions;
  /** Callback-only interaction customization; registry construction stays internal. */
  readonly interactionOptions?: SytuiInteractionOptions;
  /** Semantic command handlers shared by keyboard and pointer routes. */
  readonly actions?: SytuiActionHandlers;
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
  setState(next: State | ((current: State) => State)): void;
}

/** A static element or a viewport-aware element factory. */
export type SytuiStaticSource =
  | PublicTypes.UIElement
  | ((context?: PublicTypes.RenderContext) => PublicTypes.UIElement);

/**
 * Create an app source without repeating subscription and disposal plumbing.
 * State updates notify subscribers synchronously and are ignored after dispose.
 */
export function createAppSource<State>(
  options: SytuiAppSourceOptions<State>,
): SytuiAppSource<State> {
  let state = options.initialState;
  let disposed = false;
  const listeners = new Set<() => void>();
  const source: SytuiAppSource<State> = {
    getSnapshot: (): State => state,
    render: (snapshot: State, context?: PublicTypes.RenderContext): PublicTypes.UIElement =>
      options.render(snapshot, context),
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    setState: (next: State | ((current: State) => State)): void => {
      if (disposed) return;
      const nextState = isStateUpdater(next) ? next(state) : next;
      if (Object.is(nextState, state)) return;
      state = nextState;
      const pendingListeners = new Set<() => void>(listeners);
      for (const listener of pendingListeners) listener();
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
  };
  return Object.freeze(source);
}

function isStateUpdater<State>(
  value: State | ((current: State) => State),
): value is (current: State) => State {
  return typeof value === "function";
}

/**
 * Wrap one element in a source for apps that do not need application state.
 * A factory receives the live render context when the host has one.
 */
export function staticSource(element: SytuiStaticSource): SytuiAppSource<null> {
  return createAppSource({
    initialState: null,
    render: (_state: null, context?: PublicTypes.RenderContext): PublicTypes.UIElement =>
      typeof element === "function" ? element(context) : element,
  });
}

/**
 * Create the canonical renderer bridge for one terminal app instance.
 *
 * Each root is projected and rendered through `@sytui/jsx`; interaction
 * artifacts are adapted by the host package so this facade owns no duplicate
 * scene traversal or terminal encoding logic.
 */
export function createSytuiRenderRoot(options: SytuiRenderOptions = {}): SytuiRenderRoot {
  return createSytuiRenderRootWithProvider(options, () => options.styleEnvironment);
}

type SytuiRenderOptionsInternal = SytuiRenderOptions &
  Readonly<{
    readonly sessionGeneration?: bigint;
    readonly themeProfileHash?: string;
    readonly unicodeProfile?: InternalSceneRenderOptions["unicodeProfile"];
  }>;

function createSytuiRenderRootWithProvider(
  options: SytuiRenderOptionsInternal,
  styleEnvironment: () => Readonly<PublicTypes.StyleEnvironment> | undefined,
): SytuiRenderRoot {
  const defaultViewport = options.defaultViewport ?? DEFAULT_VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? 1n;
  let revision = 0n;
  return (root, context) => {
    const nextRevision = revision + 1n;
    const viewport = context.interaction.viewport ?? defaultViewport;
    // Keep theme data on the canonical JSX options; the facade owns no
    // duplicate glyph or scene-rendering pipeline.
    const renderOptions: InternalSceneRenderOptions = {
      baseRevision: revision === 0n ? null : revision,
      focusedNodeId: context.interaction.focusedNodeId,
      revision: nextRevision,
      sessionGeneration,
      theme: options.theme,
      themeProfileHash: options.themeProfileHash,
      styleEnvironment: styleEnvironment(),
      unicodeProfile: options.unicodeProfile,
      viewport,
    };
    const rendered = renderElement(root, renderOptions);
    if (!rendered.ok) {
      throw new TerminalAppError(
        "SYTUI_APP_RENDER_FAILURE",
        "a PublicTypes.UIElement tree that renders to a valid CellFrame",
        rendered.error.code,
        rendered.error.remedy,
      );
    }
    revision = nextRevision;
    return Object.freeze({
      artifacts: createInputInteractionArtifactSnapshot(rendered.value.result),
      frame: rendered.value.cellFrame,
    });
  };
}

/** Create a source-backed app using SyTUI's canonical Node host and renderer. */
export function createSytuiApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  const {
    actions,
    inputBinding,
    inputBindings: configuredInputBindings,
    render,
    source,
    styleEnvironment,
    theme,
  } = options;
  const { environment, input, interrupts, onRead, output, rawMode, resourceProfile, surfaceId } =
    options.advanced ?? {};
  const inputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
  let latestArtifacts: InputInteractionArtifactSnapshot | null = null;
  const renderParts = splitRenderOptions(render);
  const requestedStyleEnvironment = mergeStyleEnvironments(
    styleEnvironment,
    renderParts.styleEnvironment,
  );
  const requestedTheme = renderParts.options.theme ?? theme;
  const canonicalRenderOptions: SytuiRenderOptions =
    requestedTheme === undefined
      ? renderParts.options
      : Object.freeze({ ...renderParts.options, theme: requestedTheme });
  let resolvedStyleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
  const canonicalRenderRoot = createSytuiRenderRootWithProvider(
    canonicalRenderOptions,
    () => resolvedStyleEnvironment,
  );
  const renderRoot: SytuiRenderRoot = (root, context) => {
    const renderedOutput = canonicalRenderRoot(root, context);
    const artifacts = renderedOutput.artifacts ?? null;
    validateInputBindings(inputBindings, artifacts);
    return Object.freeze({
      ...renderedOutput,
      onCommit: (): void => {
        latestArtifacts = renderedOutput.artifacts ?? latestArtifacts;
        if (artifacts !== null) {
          if (inputBindings.length > 0) {
            synchronizeBoundInputFocus(
              inputBindings,
              artifacts,
              currentInteraction?.snapshot.focusedNodeId ?? null,
            );
          }
        }
        renderedOutput.onCommit?.();
      },
    });
  };
  let currentInteraction: ReturnType<typeof createFacadeInteractionHost> | undefined;
  const existingInteractionOptions = materializeInteractionOptions(options.interactionOptions);
  const interactionOptions = createActionInteractionOptions(
    existingInteractionOptions,
    actions,
    inputBindings,
    () => latestArtifacts,
    () => currentInteraction?.snapshot.focusedNodeId ?? null,
  );
  const dimensions = initialViewport(options, render);
  const publicInteraction = createFacadeInteractionHost(
    { ...existingInteractionOptions, ...interactionOptions },
    dimensions,
  );
  const interactionSurface = createSytuiInteractionSurface(publicInteraction);
  currentInteraction = publicInteraction;
  let app: SytuiApp<State> | null = null;
  const closeOnInterrupt = createInterruptCloser(() => app?.close());
  const read =
    interrupts?.enabled === false && onRead === undefined
      ? undefined
      : (receipt: NodeHostReadReceipt): void => {
          if (interrupts?.enabled !== false && hasInterrupt(receipt.events)) {
            closeOnInterrupt();
          }
          onRead?.(receipt);
        };
  const assembled = createNodeTerminalApp({
    ...(environment === undefined ? {} : { environment }),
    dimensions,
    ...(input === undefined ? {} : { input }),
    ...(read === undefined ? {} : { onRead: read }),
    ...(output === undefined ? {} : { output }),
    ...(rawMode === undefined ? {} : { rawMode }),
    ...(surfaceId === undefined ? {} : { surfaceId }),
    interaction: publicInteraction,
    renderRoot,
    resourceProfile: resourceProfile ?? DEFAULT_RESOURCE_PROFILE,
    source,
    ...(requestedStyleEnvironment === undefined
      ? {}
      : { styleEnvironment: requestedStyleEnvironment }),
  });
  resolvedStyleEnvironment = assembled.app.styleEnvironment;
  app = exposeLifecycle(assembled.app, interactionSurface);
  return app;
}

/** Run a source-backed app until the canonical host returns its receipt. */
export async function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<SytuiRunReceipt> {
  const app = createSytuiApp(options);
  let removeSignals: (() => void) | null = null;
  let outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>
    | null = null;
  try {
    removeSignals = installInterruptHandlers(app, options.advanced?.interrupts);
    outcome = Object.freeze({ kind: "fulfilled", value: await app.run() });
  } catch (cause: unknown) {
    let failure: unknown = cause;
    if (removeSignals === null) {
      try {
        await app.dispose();
      } catch (disposeCause: unknown) {
        failure = combineInterruptCleanupFailure(failure, disposeCause);
      }
    }
    outcome = Object.freeze({ kind: "rejected", cause: failure });
  }
  if (removeSignals !== null) {
    try {
      removeSignals();
    } catch (cleanupCause: unknown) {
      outcome =
        outcome?.kind === "rejected"
          ? Object.freeze({
              kind: "rejected",
              cause: combineInterruptCleanupFailure(outcome.cause, cleanupCause),
            })
          : Object.freeze({ kind: "rejected", cause: cleanupCause });
    }
  }
  if (outcome === null) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a completed high-level application run",
      "an empty run outcome",
      "retry the application run",
    );
  }
  if (outcome.kind === "rejected") throw outcome.cause;
  return outcome.value;
}

/** Familiar alias for the default SyTUI application entry point. */
export function createApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  return createSytuiApp(options);
}

/** Run the default SyTUI application entry point until it exits. */
export function runApp<State>(options: SytuiAppOptions<State>): Promise<SytuiRunReceipt> {
  return runSytuiApp(options);
}

function createInterruptCloser(close: () => Promise<unknown> | undefined): () => void {
  let closeOperation: Promise<unknown> | null = null;
  return (): void => {
    if (closeOperation !== null) return;
    const operation = close();
    if (operation === undefined) return;
    closeOperation = operation;
    void operation.catch(() => undefined);
  };
}

function hasInterrupt(events: readonly InternalInputParserEvent[]): boolean {
  return events.some(
    (event) =>
      (event.type === "key" &&
        event.eventType !== "release" &&
        (event.key === "c" || event.baseLayoutKey === "c") &&
        event.modifiers.includes("ctrl")) ||
      (event.type === "signal" && (event.signal === "interrupt" || event.signal === "terminate")),
  );
}

function installInterruptHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = options?.process ?? defaultProcessHooks();
  const closeOnInterrupt = createInterruptCloser(() => app.close());
  const listeners: readonly [SytuiProcessSignal, () => void][] = [
    ["SIGINT", closeOnInterrupt],
    ["SIGTERM", closeOnInterrupt],
  ];
  const installed: Array<readonly [SytuiProcessSignal, () => void]> = [];
  try {
    for (const [signal, listener] of listeners) {
      processHooks.on(signal, listener);
      installed.push([signal, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeInterruptHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  let removed = false;
  return (): void => {
    if (removed) return;
    removeInterruptHandlers(processHooks, installed);
    removed = true;
  };
}

function createSytuiInteractionSurface(host: InputInteractionHost): SytuiInteraction {
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return host.artifacts;
    },
    get snapshot(): InputInteractionHost["snapshot"] {
      return host.snapshot;
    },
    dispatch: (event: InternalInputParserEvent): SytuiInteractionDispatchResult =>
      host.dispatch(event),
    dispatchAsync: (event: InternalInputParserEvent): Promise<SytuiInteractionDispatchResult> =>
      host.dispatchAsync(event),
    dispatchBatchAsync: (
      events: readonly InternalInputParserEvent[],
    ): Promise<readonly SytuiInteractionDispatchResult[]> => host.dispatchBatchAsync(events),
  });
}

function exposeLifecycle<State>(
  facade: {
    readonly app: {
      step(): Promise<TerminalAppStepReceipt>;
    };
    readonly snapshot: TerminalAppSnapshot;
    readonly lastError: unknown;
    readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment>;
    start(): Promise<TerminalAppSnapshot>;
    run(): Promise<TerminalAppRunReceipt>;
    close(): Promise<NodeHostCloseReport>;
    invalidate(): Promise<NodeHostWriteReceipt | null>;
    whenIdle(): Promise<void>;
  },
  interaction: SytuiInteraction,
): SytuiApp<State> {
  return Object.freeze({
    get snapshot(): TerminalAppSnapshot {
      return facade.snapshot;
    },
    interaction,
    styleEnvironment: facade.styleEnvironment,
    get lastError(): unknown {
      return facade.lastError;
    },
    start: (): Promise<TerminalAppSnapshot> => facade.start(),
    step: (): Promise<TerminalAppStepReceipt> => facade.app.step(),
    run: async (): Promise<TerminalAppRunReceipt> => {
      const receipt = await facade.run();
      assertFacadeHealthy(facade);
      return receipt;
    },
    close: (): Promise<NodeHostCloseReport> => facade.close(),
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    dispose: (): Promise<NodeHostCloseReport> => facade.close(),
  });
}

function assertFacadeHealthy(facade: { readonly lastError: unknown }): void {
  const failure = facade.lastError;
  if (failure === null) return;
  if (failure instanceof Error) throw failure;
  throw new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "a facade without an unobserved lifecycle failure",
    "a non-Error source or facade lifecycle failure",
    "repair the source lifecycle callback and create a fresh terminal app",
  );
}

function removeInterruptHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessSignal, () => void])[],
): void {
  const failures: unknown[] = [];
  for (const [signal, listener] of listeners) {
    try {
      processHooks.removeListener(signal, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI interrupt handler cleanup failed",
    );
  }
}

function combineInterruptCleanupFailure(primary: unknown, cleanup: unknown): AggregateError {
  return new AggregateError(
    [primary, cleanup].slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
    "SyTUI application and interrupt handler cleanup failed",
  );
}

function materializeInteractionOptions(
  options: SytuiInteractionOptions | undefined,
): InputInteractionHostOptions | undefined {
  if (options === undefined) return undefined;
  return {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    ...options,
  };
}

function splitRenderOptions(render: SytuiRenderOptions | undefined): Readonly<{
  readonly options: SytuiRenderOptions;
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
}> {
  if (render === undefined) return { options: {} };
  const { styleEnvironment, ...options } = render;
  return Object.freeze({
    options,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
  });
}

function mergeStyleEnvironments(
  appStyleEnvironment: PublicTypes.StyleEnvironment | undefined,
  renderStyleEnvironment: PublicTypes.StyleEnvironment | undefined,
): PublicTypes.StyleEnvironment | undefined {
  if (appStyleEnvironment === undefined && renderStyleEnvironment === undefined) return undefined;
  return Object.freeze({ ...appStyleEnvironment, ...renderStyleEnvironment });
}

function initialViewport<State>(
  options: SytuiAppOptions<State>,
  render: SytuiRenderOptions | undefined,
): TerminalDimensions {
  const advanced = options.advanced;
  const input = advanced?.input ?? process.stdin;
  const output = advanced?.output ?? process.stdout;
  const outputIsTTY = configuredTTY(advanced?.environment?.outputIsTTY, output);
  const inputIsTTY = configuredTTY(advanced?.environment?.inputIsTTY, input);
  return (
    parseTerminalDimensions(render?.defaultViewport) ??
    parseTerminalDimensions(advanced?.environment?.dimensions) ??
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS
  );
}

function configuredTTY(configured: unknown, stream: StdioInputStream | StdioOutputStream): boolean {
  if (configured === true) return true;
  if (configured !== undefined) return false;
  return streamIsTTY(stream);
}

function streamIsTTY(stream: StdioInputStream | StdioOutputStream): boolean {
  try {
    return stream.isTTY === true;
  } catch {
    return false;
  }
}

function defaultProcessHooks(): SytuiProcessHooks {
  return {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) => process.removeListener(signal, listener),
  };
}
