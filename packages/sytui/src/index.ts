import {
  CommandRegistry,
  createStyleStateSnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
} from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  createFacadeInteractionHost,
  createNodeTerminalApp,
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  type InputInteractionHostOptions,
  type NodeHostReadReceipt,
  type InputInteractionArtifactSnapshot,
  type StdioInputStream,
  type StdioOutputStream,
  type TerminalDimensions,
} from "@sytui/host-node";
import {
  cx as composeClassName,
  renderElement,
  type SceneRenderOptions as InternalSceneRenderOptions,
} from "@sytui/jsx";
import type * as PublicTypes from "./public-types.ts";
import {
  createActionInteractionOptions,
  normalizeInputBindings,
  synchronizeBoundInputFocus,
  validateInputBindings,
  type SytuiActionHandlers,
  type SytuiActionPolicy,
  type SytuiInputBinding,
} from "./input-binding.ts";
import { createInputAttachmentManager, createInputAwareSource } from "./input-attachment.ts";
import {
  combineInterruptCleanupFailure,
  createInterruptCloser,
  createSytuiInteractionSurface,
  exposeLifecycle,
  hasInterrupt,
  installInterruptHandlers,
} from "./app-lifecycle.ts";
import { adaptPublicApp, adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";

export type * from "./public-types.ts";

/** Compose bounded Tailwind-like class values without exposing the JSX package. */
export function cx(
  ...values: readonly PublicTypes.SytuiClassNameValue[]
): PublicTypes.SytuiComposedClassName | undefined {
  return composeClassName(...values);
}

export {
  SytuiAppError,
  formatSytuiError,
  isSytuiError,
  type SytuiAppErrorOptions,
  type SytuiError,
} from "./errors.ts";

export type {
  SytuiActionHandlers,
  SytuiActionPolicy,
  SytuiInputClipboard,
  SytuiInputBinding,
  SytuiInputClipboardWriter,
  SytuiTextInputController,
} from "./input-binding.ts";
export {
  attachInput,
  createInputAttachment,
  createInputRef,
  type SytuiInputAttachment,
  type SytuiInputAttachmentController,
  type SytuiInputAttachmentOptions,
} from "./input-attachment.ts";
export { createControllerSource } from "./controller-source.ts";
export type {
  SytuiControllerMap,
  SytuiControllerSource,
  SytuiControllerSourceInput,
  SytuiControllerSourceOptions,
} from "./controller-source.ts";
export { createThemeProvider, defineTheme, glyph, token } from "./theme.ts";
export type {
  ThemeColorDepth,
  ThemeCompilation,
  ThemeCompiledStyle,
  ThemeContractError,
  ThemeGlyphName,
  ThemeGlyphNameOf,
  ThemeProvider,
  ThemeRecipeName,
  ThemeProviderCompileInput,
  ThemeProviderEnvironment,
  ThemeProviderOptions,
  ThemeResolved,
  ThemeResult,
  ThemeStyleCapabilities,
  ThemeStyleState,
  ThemeToken,
  ThemeTokenName,
  ThemeUtilityAliasName,
} from "./theme.ts";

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
  /** Command observer; any returned value is ignored by the terminal host. */
  readonly onCommand?: (invocation: PublicTypes.SytuiCommandInvocation) => void;
  readonly onCommandAsync?: (
    invocation: PublicTypes.SytuiCommandInvocation,
  ) => void | Promise<void>;
  readonly onKey?: (event: PublicTypes.SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (
    event: PublicTypes.SytuiInputKeyEvent,
  ) => boolean | void | Promise<boolean | void>;
  readonly onMouse?: (event: PublicTypes.SytuiInputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (
    event: PublicTypes.SytuiInputMouseEvent,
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
    setState: (next: State): void => {
      if (disposed) return;
      if (Object.is(next, state)) return;
      state = next;
      notify();
    },
    updateState: (updater: (current: State) => State): void => {
      if (disposed) return;
      const nextState = updater(state);
      if (Object.is(nextState, state)) return;
      state = nextState;
      notify();
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
  };

  function notify(): void {
    const pendingListeners = new Set<() => void>(listeners);
    for (const listener of pendingListeners) listener();
  }

  return Object.freeze(source);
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
  let committedRevision = 0n;
  let committedArtifacts: InputInteractionArtifactSnapshot | null = null;
  return (root, context) => {
    try {
      const nextRevision = revision + 1n;
      const viewport = context.interaction.viewport ?? defaultViewport;
      const styleState = committedStyleState(committedArtifacts, context);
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
        ...(styleState === undefined ? {} : { styleState }),
      };
      const rendered = renderElement(root, renderOptions);
      if (!rendered.ok) {
        throw new SytuiAppError({
          code: "SYTUI_APP_RENDER_FAILURE",
          message: rendered.error.code,
          remedy: rendered.error.remedy,
          cause: rendered.error.received.join(", "),
        });
      }
      revision = nextRevision;
      const artifacts = createInputInteractionArtifactSnapshot(rendered.value.result);
      return Object.freeze({
        artifacts,
        frame: rendered.value.cellFrame,
        onCommit: (): void => {
          if (nextRevision < committedRevision) return;
          committedRevision = nextRevision;
          committedArtifacts = artifacts;
        },
      });
    } catch (cause: unknown) {
      throw adaptPublicFailure(cause);
    }
  };
}

/**
 * Reuse only the last artifact publication when lowering stateful styles.
 * Rendering never publishes into this closure; the commit callback runs after
 * the host has written and accepted the matching frame.
 */
function committedStyleState(
  artifacts: InputInteractionArtifactSnapshot | null,
  context: SytuiRenderContext,
): ReturnType<typeof createStyleStateSnapshot> | undefined {
  if (artifacts === null) return undefined;
  const targetIds = new Set<string>(artifacts.targets.map((target) => target.nodeId.toString(10)));
  const focusedNodeId = context.interaction.focusedNodeId;
  const committedFocus =
    focusedNodeId !== null && targetIds.has(focusedNodeId.toString(10)) ? focusedNodeId : null;
  const semanticState = committedSemanticState(artifacts, targetIds);
  const activeNodeIds = activeStyleNodeIds(context.events, targetIds);
  return createStyleStateSnapshot({
    activeNodeIds,
    disabledNodeIds: semanticState.disabledNodeIds,
    focusedNodeId: committedFocus,
    interaction: artifacts,
    selectedNodeIds: semanticState.selectedNodeIds,
  });
}

function committedSemanticState(
  artifacts: InputInteractionArtifactSnapshot,
  targetIds: ReadonlySet<string>,
): {
  readonly disabledNodeIds: readonly bigint[];
  readonly selectedNodeIds: readonly bigint[];
} {
  const disabled: bigint[] = [];
  const selected: bigint[] = [];
  const disabledSeen = new Set<string>();
  const selectedSeen = new Set<string>();
  for (const node of artifacts.accessibility.nodes) {
    if (!targetIds.has(node.id)) continue;
    if (node.state.disabled && !disabledSeen.has(node.id)) {
      disabledSeen.add(node.id);
      disabled.push(BigInt(node.id));
    }
    if (node.state.selected && !selectedSeen.has(node.id)) {
      selectedSeen.add(node.id);
      selected.push(BigInt(node.id));
    }
  }
  return Object.freeze({
    disabledNodeIds: Object.freeze(disabled),
    selectedNodeIds: Object.freeze(selected),
  });
}

function activeStyleNodeIds(
  events: readonly SytuiInteractionReceipt[],
  targetIds: ReadonlySet<string>,
): readonly bigint[] {
  let active: bigint | null = null;
  for (const receipt of events) {
    if (receipt.event.type !== "mouse") continue;
    const targetId = receipt.pointer?.targetId ?? receipt.targetId;
    if (targetId === null || !targetIds.has(targetId.toString(10))) continue;
    if (receipt.event.action === "press") active = targetId;
    else if (receipt.event.action === "release") active = null;
  }
  return active === null ? Object.freeze([]) : Object.freeze([active]);
}

/** Create a source-backed app using SyTUI's canonical Node host and renderer. */
export function createSytuiApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  try {
    const {
      actionPolicy,
      actions,
      inputBinding,
      inputBindings: configuredInputBindings,
      render,
      source: configuredSource,
      styleEnvironment,
      theme,
    } = options;
    const { environment, input, interrupts, onRead, output, rawMode, resourceProfile, surfaceId } =
      options.advanced ?? {};
    const explicitInputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
    const inputAttachmentManager = createInputAttachmentManager(explicitInputBindings);
    const source = createInputAwareSource(configuredSource, inputAttachmentManager);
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
      inputAttachmentManager.discover(root);
      const renderedOutput = canonicalRenderRoot(root, context);
      const artifacts = renderedOutput.artifacts ?? null;
      const inputBindings = inputAttachmentManager.bindings();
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
      actionPolicy,
      inputAttachmentManager.bindings,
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
    return adaptPublicApp(app);
  } catch (cause: unknown) {
    throw adaptPublicFailure(cause);
  }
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
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "an empty run outcome",
      remedy: "retry the application run",
    });
  }
  if (outcome.kind === "rejected") throw adaptPublicFailure(outcome.cause);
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

function materializeInteractionOptions(
  options: SytuiInteractionOptions | undefined,
): InputInteractionHostOptions | undefined {
  if (options === undefined) return undefined;
  const { onCommand, onCommandAsync, ...handlers } = options;
  return {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    ...handlers,
    ...(onCommand === undefined
      ? {}
      : {
          onCommand: (invocation: PublicTypes.SytuiCommandInvocation): undefined => {
            onCommand(invocation);
            return undefined;
          },
        }),
    ...(onCommandAsync === undefined
      ? {}
      : {
          onCommandAsync: async (invocation: PublicTypes.SytuiCommandInvocation): Promise<void> => {
            await onCommandAsync(invocation);
          },
        }),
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
