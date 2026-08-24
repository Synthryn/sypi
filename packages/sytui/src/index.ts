import {
  CommandRegistry,
  createStyleStateSnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
  HoverOwnerTracker,
} from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  createFacadeInteractionHost,
  createNodeTerminalApp,
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  normalizeTerminalResourceProfile,
  type InputInteractionHostOptions,
  type NodeHostReadReceipt,
  type InputInteractionArtifactSnapshot,
  type NodeTerminalApp,
  type StdioJobControlSignalSource,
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
import { compileKeymap } from "./keymap.ts";
import {
  createActionInteractionOptions,
  normalizeInputBindings,
  synchronizeBoundInputFocus,
  validateInputBindings,
} from "./input-binding.ts";
import { createInputAttachmentManager, createInputAwareSource } from "./input-attachment.ts";
import {
  combineInterruptCleanupFailure,
  applySytuiRunSignal,
  bindAssembledPublicApp,
  createSytuiInteractionSurface,
  createInterruptLifecycle,
  installInterruptHandlers,
  installProcessFailureHandlers,
  interruptSignal,
  resolveProcessHooks,
} from "./app-lifecycle.ts";
import { adaptPublicApp, adaptPublicFailure } from "./error-boundary.ts";
import { SytuiAppError } from "./errors.ts";
import {
  DEFAULT_RESOURCE_PROFILE,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiAdvancedAppOptions,
  type SytuiAppSource,
  type SytuiAppSourceOptions,
  type SytuiInteractionOptions,
  type SytuiInteractionReceipt,
  type SytuiInterruptOptions,
  type SytuiProcessFailureEvent,
  type SytuiRenderContext,
  type SytuiRenderOptions,
  type SytuiRenderRoot,
  type SytuiRunReceipt,
  type SytuiRunSignal,
  type SytuiStaticSource,
} from "./facade-types.ts";
import { projectedHoverOwner } from "./hover-state.ts";
import { createJobControlSignalSource, defaultJobControlStop } from "./job-control-boundary.ts";
import { normalizePublicCommandInvocation, normalizePublicMouseEvent } from "./pointer-metadata.ts";

export type * from "./public-types.ts";
export * from "./adapters.ts";

export {
  compileKeymap,
  defineKeymap,
  formatCommandConflict,
  formatCanonicalKeySequence,
  formatKeySequence,
  formatKeySignature,
  parseKeySequence,
} from "./keymap.ts";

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
  SytuiInputClipboardCapability,
  SytuiInputClipboard,
  SytuiInputClipboardOperationOptions,
  SytuiInputClipboardReadReceipt,
  SytuiInputClipboardResult,
  SytuiInputClipboardWriteReceipt,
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
const MAX_SOURCE_NOTIFICATION_FAILURES = 16;
const SOURCE_NOTIFICATION_FAILURE_MESSAGE = "SyTUI source notification failed";
export { DEFAULT_RESOURCE_PROFILE };
export type * from "./facade-types.ts";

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
    const failures: unknown[] = [];
    const pendingListeners = new Set<() => void>(listeners);
    for (const listener of pendingListeners) {
      try {
        listener();
      } catch (cause: unknown) {
        if (failures.length < MAX_SOURCE_NOTIFICATION_FAILURES) failures.push(cause);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, SOURCE_NOTIFICATION_FAILURE_MESSAGE);
    }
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
  const hoverOwners = new HoverOwnerTracker();
  return (root, context) => {
    try {
      const nextRevision = revision + 1n;
      const viewport = context.interaction.viewport ?? defaultViewport;
      const hoveredNodeId = projectedHoverOwner(hoverOwners.ownerId, committedArtifacts, context);
      const styleState = committedStyleState(committedArtifacts, context, hoveredNodeId);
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
          hoverOwners.commit(hoveredNodeId);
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
  hoveredNodeId: bigint | null,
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
    hoveredNodeId,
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
  return createSytuiAppInternal(options, false);
}

function createSytuiAppInternal<State>(
  options: SytuiAppOptions<State>,
  runOwnedJobControl: boolean,
): SytuiApp<State> {
  try {
    const configuredKeymap = resolveConfiguredKeymap(options.keymap, options.keymapOptions);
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
    const jobControlOptions = resolveJobControlOptions(interrupts, runOwnedJobControl);
    const { enabled: jobControl, source: jobControlSource } = jobControlOptions;
    const explicitInputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
    const inputAttachmentManager = createInputAttachmentManager(explicitInputBindings);
    const source = createInputAwareSource(configuredSource, inputAttachmentManager);
    let latestArtifacts: InputInteractionArtifactSnapshot | null = null;
    const renderParts = splitRenderOptions(render);
    const requestedStyleEnvironment = mergeStyleEnvironments(
      styleEnvironment,
      renderParts.styleEnvironment,
    );
    const canonicalRenderOptions: SytuiRenderOptions =
      renderParts.options.theme === undefined && theme === undefined
        ? renderParts.options
        : Object.freeze({ ...renderParts.options, theme: renderParts.options.theme ?? theme });
    let resolvedStyleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined;
    const canonicalRenderRoot = createSytuiRenderRootWithProvider(
      canonicalRenderOptions,
      () => resolvedStyleEnvironment,
    );
    const renderRoot: SytuiRenderRoot = (root, context) => {
      const attachedRoot = inputAttachmentManager.discover(root);
      const renderedOutput = canonicalRenderRoot(attachedRoot, context);
      const artifacts = mergeApplicationKeymap(renderedOutput.artifacts ?? null, configuredKeymap);
      const inputBindings = inputAttachmentManager.bindings();
      validateInputBindings(inputBindings, artifacts);
      return Object.freeze({
        ...renderedOutput,
        onCommit: (): void => {
          latestArtifacts = artifacts ?? latestArtifacts;
          if (artifacts !== null && inputBindings.length > 0) {
            synchronizeBoundInputFocus(
              inputBindings,
              artifacts,
              currentInteraction?.snapshot.focusedNodeId ?? null,
            );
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
    const lifecycle = createInterruptLifecycle(interrupts?.enabled !== false);
    const interactionParts = createPublicInteraction(
      existingInteractionOptions,
      interactionOptions,
      dimensions,
      configuredKeymap,
      lifecycle.requestClose,
    );
    const { interaction: publicInteraction, surface: interactionSurface } = interactionParts;
    currentInteraction = publicInteraction;
    let suspendForJobControl: (() => void) | null = null,
      resumeFromJobControl: (() => void) | null = null;
    const assembled = assemblePublicNodeApp({
      dimensions,
      environment,
      input,
      inputOwnership: options.advanced?.inputOwnership,
      interaction: publicInteraction,
      jobControl,
      jobControlResume: () => resumeFromJobControl?.(),
      jobControlSource,
      jobControlStop: jobControlOptions.stop,
      jobControlSuspended: () => suspendForJobControl?.(),
      onRead: createReadHandler(interrupts, onRead, lifecycle.requestClose),
      output,
      rawMode,
      renderRoot,
      resourceProfile: normalizeTerminalResourceProfile(
        resourceProfile ?? DEFAULT_RESOURCE_PROFILE,
      ),
      source,
      styleEnvironment: requestedStyleEnvironment,
      surfaceId,
    });
    suspendForJobControl = () => assembled.app.suspendForJobControl();
    resumeFromJobControl = () => assembled.app.resumeFromJobControl();
    resolvedStyleEnvironment = assembled.app.styleEnvironment;
    const publicApp = bindAssembledPublicApp<State>(
      assembled,
      interactionSurface,
      configuredKeymap,
      lifecycle.signal,
      interactionOptions,
    );
    lifecycle.attach(() => publicApp.close());
    return adaptPublicApp(publicApp);
  } catch (cause: unknown) {
    throw adaptPublicFailure(cause);
  }
}

function createPublicInteraction(
  existingInteractionOptions: ReturnType<typeof materializeInteractionOptions>,
  interactionOptions: ReturnType<typeof createActionInteractionOptions>,
  dimensions: TerminalDimensions,
  configuredKeymap: PublicTypes.SytuiCompiledKeymap | null,
  onInterrupt: ((signal: SytuiRunSignal) => void) | undefined,
): {
  readonly interaction: ReturnType<typeof createFacadeInteractionHost>;
  readonly surface: ReturnType<typeof createSytuiInteractionSurface>;
} {
  const interaction = createFacadeInteractionHost(
    {
      ...existingInteractionOptions,
      ...interactionOptions,
      ...(configuredKeymap === null
        ? {}
        : {
            compositeKeyRouterOptions: Object.freeze({
              timeoutMs: configuredKeymap.timeoutMs,
            }),
          }),
    },
    dimensions,
  );
  return Object.freeze({
    interaction,
    surface: createSytuiInteractionSurface(interaction, onInterrupt),
  });
}

interface PublicNodeAssemblyRequest<State> {
  readonly dimensions: TerminalDimensions;
  readonly environment: SytuiAdvancedAppOptions["environment"];
  readonly input: StdioInputStream | undefined;
  readonly inputOwnership: SytuiAdvancedAppOptions["inputOwnership"];
  readonly interaction: ReturnType<typeof createFacadeInteractionHost>;
  readonly jobControl: boolean;
  readonly jobControlResume: () => void;
  readonly jobControlSource: StdioJobControlSignalSource | undefined;
  readonly jobControlStop: (() => void) | undefined;
  readonly jobControlSuspended: () => void;
  readonly onRead: ((receipt: NodeHostReadReceipt) => void) | undefined;
  readonly output: StdioOutputStream | undefined;
  readonly rawMode: boolean | undefined;
  readonly renderRoot: SytuiRenderRoot;
  readonly resourceProfile: ReturnType<typeof normalizeTerminalResourceProfile>;
  readonly source: PublicTypes.AppSource<State>;
  readonly styleEnvironment: PublicTypes.StyleEnvironment | undefined;
  readonly surfaceId: string | undefined;
}

function assemblePublicNodeApp<State>(
  request: PublicNodeAssemblyRequest<State>,
): NodeTerminalApp<State, PublicTypes.UIElement> {
  return createNodeTerminalApp({
    ...(request.environment === undefined ? {} : { environment: request.environment }),
    dimensions: request.dimensions,
    ...(request.input === undefined ? {} : { input: request.input }),
    ...(request.inputOwnership === undefined ? {} : { inputOwnership: request.inputOwnership }),
    ...(request.onRead === undefined ? {} : { onRead: request.onRead }),
    ...(request.output === undefined ? {} : { output: request.output }),
    ...(request.rawMode === undefined ? {} : { rawMode: request.rawMode }),
    ...(request.surfaceId === undefined ? {} : { surfaceId: request.surfaceId }),
    ...(request.jobControl ? { jobControl: request.jobControl } : {}),
    ...(request.jobControlSource === undefined
      ? {}
      : { jobControlSource: request.jobControlSource }),
    ...(request.jobControlStop === undefined ? {} : { jobControlStop: request.jobControlStop }),
    ...(request.jobControl
      ? {
          jobControlResume: request.jobControlResume,
          jobControlSuspended: request.jobControlSuspended,
        }
      : {}),
    interaction: request.interaction,
    renderRoot: request.renderRoot,
    resourceProfile: request.resourceProfile,
    source: request.source,
    ...(request.styleEnvironment === undefined
      ? {}
      : { styleEnvironment: request.styleEnvironment }),
  });
}

/** Run a source-backed app until the canonical host returns its receipt. */
export async function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<SytuiRunReceipt> {
  const app = createSytuiAppInternal(options, true);
  let removeSignals: (() => void) | null = null;
  let removeProcessFailures: (() => void) | null = null;
  let processSignal: SytuiRunSignal | null = null;
  let processFailure: { readonly event: SytuiProcessFailureEvent; readonly cause: unknown } | null =
    null;
  let outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: SytuiRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>
    | null = null;
  try {
    removeSignals = installInterruptHandlers(app, options.advanced?.interrupts, (signal) => {
      processSignal ??= signal;
    });
    removeProcessFailures = installProcessFailureHandlers(
      app,
      options.advanced?.interrupts,
      (event, cause): void => {
        processFailure ??= Object.freeze({ event, cause });
      },
    );
    outcome = Object.freeze({ kind: "fulfilled", value: await app.run() });
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      await app.dispose();
    } catch (disposeCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, disposeCause);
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
  if (removeProcessFailures !== null) {
    try {
      removeProcessFailures();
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
  const processHooks = resolveProcessHooks(options.advanced?.interrupts);
  const pendingProcessFailure = processFailure as {
    readonly event: SytuiProcessFailureEvent;
    readonly cause: unknown;
  } | null;
  if (pendingProcessFailure !== null) processHooks.rethrow?.(pendingProcessFailure.cause);
  if (processSignal !== null && processSignal !== "interrupt" && processSignal !== "terminate") {
    processHooks.raise?.(processSignal);
  }
  if (outcome.kind === "rejected") throw adaptPublicFailure(outcome.cause);
  return applySytuiRunSignal(outcome.value, processSignal);
}

/** Familiar alias for the default SyTUI application entry point. */
export function createApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  return createSytuiApp(options);
}

/** Run the default SyTUI application entry point until it exits. */
export function runApp<State>(options: SytuiAppOptions<State>): Promise<SytuiRunReceipt> {
  return runSytuiApp(options);
}

function resolveConfiguredKeymap(
  input: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap | undefined,
  options: PublicTypes.SytuiKeymapCompileOptions | undefined,
): PublicTypes.SytuiCompiledKeymap | null {
  if (input === undefined) return null;
  if (isCompiledKeymap(input)) return input;
  const compiled = compileKeymap(input, options);
  if (compiled.ok) return compiled.value;
  throw new SytuiAppError({
    code: compiled.error.code,
    message: compiled.error.received.join(", "),
    remedy: compiled.error.remedy,
    cause: compiled.error.expected.join(", "),
  });
}

function isCompiledKeymap(
  value: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap,
): value is PublicTypes.SytuiCompiledKeymap {
  return (
    !Array.isArray(value) &&
    typeof value === "object" &&
    value !== null &&
    "commands" in value &&
    "inspection" in value &&
    typeof value.inspect === "function"
  );
}

function mergeApplicationKeymap(
  artifacts: InputInteractionArtifactSnapshot | null,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null || keymap === null || keymap.commands.length === 0) return artifacts;
  return Object.freeze({
    ...artifacts,
    bindings: Object.freeze([...keymap.commands, ...artifacts.bindings]),
  });
}

function materializeInteractionOptions(
  options: SytuiInteractionOptions | undefined,
): InputInteractionHostOptions | undefined {
  if (options === undefined) return undefined;
  const { onCommand, onCommandAsync, onMouse, onMouseAsync, ...handlers } = options;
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
            onCommand(normalizePublicCommandInvocation(invocation));
            return undefined;
          },
        }),
    ...(onCommandAsync === undefined
      ? {}
      : {
          onCommandAsync: async (invocation: PublicTypes.SytuiCommandInvocation): Promise<void> => {
            await onCommandAsync(normalizePublicCommandInvocation(invocation));
          },
        }),
    ...(onMouse === undefined
      ? {}
      : {
          onMouse: (event: PublicTypes.SytuiInputMouseEvent): boolean | void =>
            onMouse(normalizePublicMouseEvent(event)),
        }),
    ...(onMouseAsync === undefined
      ? {}
      : {
          onMouseAsync: async (event: PublicTypes.SytuiInputMouseEvent): Promise<boolean | void> =>
            onMouseAsync(normalizePublicMouseEvent(event)),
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

interface JobControlOptions {
  readonly enabled: boolean;
  readonly source?: StdioJobControlSignalSource;
  readonly stop?: () => void;
}

function resolveJobControlOptions(
  interrupts: SytuiInterruptOptions | undefined,
  runOwnedJobControl: boolean,
): JobControlOptions {
  const enabled =
    interrupts?.enabled !== false &&
    (interrupts?.jobControl === true ||
      (interrupts?.jobControl === undefined &&
        runOwnedJobControl &&
        interrupts?.signalPolicy !== "caller"));
  if (!enabled) return Object.freeze({ enabled: false });
  const source = createJobControlSignalSource(
    interrupts?.jobControlSource,
    runOwnedJobControl && interrupts?.process === undefined,
  );
  if (source === undefined) return Object.freeze({ enabled: false });
  const stop =
    interrupts?.jobControlStop ??
    (runOwnedJobControl &&
    interrupts?.process === undefined &&
    interrupts?.jobControlSource === undefined
      ? defaultJobControlStop
      : undefined);
  return Object.freeze({
    enabled: true,
    ...(source === undefined ? {} : { source }),
    ...(stop === undefined ? {} : { stop }),
  });
}

function createReadHandler(
  interrupts: SytuiInterruptOptions | undefined,
  onRead: ((receipt: NodeHostReadReceipt) => void) | undefined,
  onInterrupt: (signal: SytuiRunSignal) => void,
): ((receipt: NodeHostReadReceipt) => void) | undefined {
  if (interrupts?.enabled === false && onRead === undefined) return undefined;
  return (receipt: NodeHostReadReceipt): void => {
    if (interrupts?.enabled !== false) {
      const signal = interruptSignal(receipt.events);
      if (signal !== null) onInterrupt(signal);
    }
    onRead?.(receipt);
  };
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
