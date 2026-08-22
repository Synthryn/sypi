import {
  createInputInteractionArtifactSnapshot,
  createFacadeInteractionHost,
  createNodeTerminalApp,
  TerminalAppError,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type InputParserEvent,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostWriteReceipt,
  type TerminalAppRenderContext,
  type TerminalAppRenderOutput,
  type TerminalAppSnapshot,
  type TerminalAppRunReceipt,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import {
  renderElement,
  type AppSource,
  type UIElement,
  type SceneRenderOptions,
  type StyleEnvironment,
} from "@sytui/jsx";
import {
  createActionInteractionOptions,
  normalizeInputBindings,
  synchronizeBoundInputFocus,
  validateInputBindings,
  type SytuiActionHandlers,
  type SytuiInputBinding,
} from "./input-binding.ts";

export type { SytuiActionHandlers, SytuiInputBinding } from "./input-binding.ts";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

/** A bounded pair of Unicode and ASCII terminal representations for one glyph. */
export type SytuiThemeGlyph = NonNullable<SceneRenderOptions["theme"]>["glyphs"][string];

/** Declarative theme data accepted by the public facade. */
export type SytuiTheme = NonNullable<SceneRenderOptions["theme"]>;

export interface SytuiRenderOptions {
  readonly defaultViewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly sessionGeneration?: bigint;
  readonly themeProfileHash?: string;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: SytuiTheme;
  readonly unicodeProfile?: SceneRenderOptions["unicodeProfile"];
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: StyleEnvironment;
}

/** Resource budget used when an application does not need a custom profile. */
export type SytuiResourceProfile = NonNullable<
  NodeTerminalAppFactoryOptions<unknown, UIElement>["resourceProfile"]
>;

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

export type SytuiProcessSignal = "SIGINT" | "SIGTERM";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;

/** The narrow process boundary used by the owned high-level runner. */
export interface SytuiProcessHooks {
  on(signal: SytuiProcessSignal, listener: () => void): unknown;
  removeListener(signal: SytuiProcessSignal, listener: () => void): unknown;
}

export interface SytuiInterruptOptions {
  /** Disable both raw Ctrl-C handling and process signal ownership. */
  readonly enabled?: boolean;
  /** Inject process hooks for tests or an embedding runtime. */
  readonly process?: SytuiProcessHooks;
}

export interface SytuiAppOptions<State> extends Omit<
  NodeTerminalAppFactoryOptions<State, UIElement>,
  "renderRoot" | "source" | "resourceProfile"
> {
  readonly source: AppSource<State>;
  /** Semantic command handlers shared by keyboard and pointer routes. */
  readonly actions?: SytuiActionHandlers;
  /** Optional controller bridge for the focused public `<Input>`. */
  readonly inputBinding?: SytuiInputBinding;
  /** Multiple independently-owned public inputs keyed by numeric scene node ID. */
  readonly inputBindings?: readonly SytuiInputBinding[];
  readonly interrupts?: SytuiInterruptOptions;
  readonly resourceProfile?: SytuiResourceProfile;
  readonly render?: SytuiRenderOptions;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: SytuiTheme;
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: StyleEnvironment;
}

/**
 * The application returned by the high-level facade.
 *
 * The assembled terminal boundaries remain available under their existing
 * names for diagnostics and adapters.  Lifecycle methods are also exposed on
 * the root so application code does not need to know about the internal
 * `app.app` assembly property.
 */
export type SytuiApp<State> = NodeTerminalApp<State, UIElement> & {
  readonly snapshot: TerminalAppSnapshot;
  /** Last source or facade lifecycle failure observed without an awaiter. */
  readonly lastError: unknown;
  start(): Promise<TerminalAppSnapshot>;
  run(): Promise<TerminalAppRunReceipt>;
  close(): Promise<NodeHostCloseReport>;
  invalidate(): Promise<NodeHostWriteReceipt | null>;
  whenIdle(): Promise<void>;
  /** Close the terminal and restore owned input/mode/listener state. */
  dispose(): Promise<NodeHostCloseReport>;
};

export type SytuiRenderRoot = (
  root: UIElement,
  context: TerminalAppRenderContext,
) => TerminalAppRenderOutput;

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

function createSytuiRenderRootWithProvider(
  options: SytuiRenderOptions,
  styleEnvironment: () => Readonly<StyleEnvironment> | undefined,
): SytuiRenderRoot {
  const defaultViewport = options.defaultViewport ?? DEFAULT_VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? 1n;
  let revision = 0n;
  return (root, context) => {
    const nextRevision = revision + 1n;
    const viewport = context.interaction.viewport ?? defaultViewport;
    // Keep theme data on the canonical JSX options; the facade owns no
    // duplicate glyph or scene-rendering pipeline.
    const renderOptions: SceneRenderOptions = {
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
        "a UIElement tree that renders to a valid CellFrame",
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
    interaction,
    interrupts,
    onRead,
    render,
    resourceProfile,
    source,
    styleEnvironment,
    theme,
    ...hostOptions
  } = options;
  const inputBindings = normalizeInputBindings(inputBinding, configuredInputBindings);
  if ((actions !== undefined || inputBindings.length > 0) && interaction !== undefined) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an interactionOptions-backed host when public actions are configured",
      "a preassembled interaction host when public actions or input bindings are configured",
      "remove interaction and configure the public actions/inputBinding map instead",
    );
  }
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
  let resolvedStyleEnvironment: Readonly<StyleEnvironment> | undefined;
  const canonicalRenderRoot = createSytuiRenderRootWithProvider(
    canonicalRenderOptions,
    () => resolvedStyleEnvironment,
  );
  const renderRoot: SytuiRenderRoot = (root, context) => {
    const output = canonicalRenderRoot(root, context);
    const artifacts = output.artifacts ?? null;
    validateInputBindings(inputBindings, artifacts);
    return Object.freeze({
      ...output,
      onCommit: (): void => {
        latestArtifacts = output.artifacts ?? latestArtifacts;
        if (artifacts !== null) {
          if (inputBindings.length > 0) {
            synchronizeBoundInputFocus(
              inputBindings,
              artifacts,
              currentInteraction?.snapshot.focusedNodeId ?? null,
            );
          }
        }
        output.onCommit?.();
      },
    });
  };
  let currentInteraction: ReturnType<typeof createFacadeInteractionHost> | undefined;
  const interactionOptions = createActionInteractionOptions(
    options.interactionOptions,
    actions,
    inputBindings,
    () => latestArtifacts,
    () => currentInteraction?.snapshot.focusedNodeId ?? null,
  );
  const publicInteraction =
    actions === undefined && inputBindings.length === 0
      ? interaction
      : createFacadeInteractionHost(
          { ...options.interactionOptions, ...interactionOptions },
          initialViewport(options, render),
          options.advanced?.routeConfiguration.route.routeGeneration,
        );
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
    ...hostOptions,
    ...(read === undefined ? {} : { onRead: read }),
    ...(actions === undefined &&
    inputBindings.length === 0 &&
    options.interactionOptions !== undefined
      ? { interactionOptions: options.interactionOptions }
      : {}),
    ...(publicInteraction === undefined ? {} : { interaction: publicInteraction }),
    renderRoot,
    resourceProfile: resourceProfile ?? DEFAULT_RESOURCE_PROFILE,
    source,
    ...(requestedStyleEnvironment === undefined
      ? {}
      : { styleEnvironment: requestedStyleEnvironment }),
  });
  resolvedStyleEnvironment = assembled.app.styleEnvironment;
  app = exposeLifecycle(assembled);
  return app;
}

/** Run a source-backed app until the canonical host returns its receipt. */
export async function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<TerminalAppRunReceipt> {
  const app = createSytuiApp(options);
  let removeSignals: (() => void) | null = null;
  let outcome:
    | Readonly<{ readonly kind: "fulfilled"; readonly value: TerminalAppRunReceipt }>
    | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>
    | null = null;
  try {
    removeSignals = installInterruptHandlers(app, options.interrupts);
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
export function runApp<State>(options: SytuiAppOptions<State>): Promise<TerminalAppRunReceipt> {
  return runSytuiApp(options);
}

export type {
  AppSource,
  AppRenderContext,
  RenderContext,
  StyleEnvironment,
  UIElement,
  UIViewport,
} from "@sytui/jsx";
export type { UIActionContext, UIActionHandler } from "@sytui/jsx";
export type {
  NodeTerminalAppFactoryOptions,
  TerminalAppRenderContext,
  TerminalAppRenderOutput,
  TerminalAppRunReceipt,
  TerminalAppSourceRenderContext,
} from "@sytui/host-node";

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

function hasInterrupt(events: readonly InputParserEvent[]): boolean {
  return events.some(
    (event) =>
      (event.type === "key" && event.key === "c" && event.modifiers.includes("ctrl")) ||
      (event.type === "signal" && (event.signal === "interrupt" || event.signal === "terminate")),
  );
}

function installInterruptHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
): () => void {
  if (options?.enabled === false) return () => undefined;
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
    removed = true;
    removeInterruptHandlers(processHooks, installed);
  };
}

function exposeLifecycle<State>(assembled: NodeTerminalApp<State, UIElement>): SytuiApp<State> {
  const facade = assembled.app;
  return Object.freeze({
    ...assembled,
    get snapshot(): TerminalAppSnapshot {
      return facade.snapshot;
    },
    get lastError(): unknown {
      return facade.lastError;
    },
    start: (): Promise<TerminalAppSnapshot> => facade.start(),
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

function splitRenderOptions(render: SytuiRenderOptions | undefined): Readonly<{
  readonly options: SytuiRenderOptions;
  readonly styleEnvironment?: StyleEnvironment;
}> {
  if (render === undefined) return { options: {} };
  const { styleEnvironment, ...options } = render;
  return Object.freeze({
    options,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
  });
}

function mergeStyleEnvironments(
  appStyleEnvironment: StyleEnvironment | undefined,
  renderStyleEnvironment: StyleEnvironment | undefined,
): StyleEnvironment | undefined {
  if (appStyleEnvironment === undefined && renderStyleEnvironment === undefined) return undefined;
  return Object.freeze({ ...appStyleEnvironment, ...renderStyleEnvironment });
}

function initialViewport<State>(
  options: SytuiAppOptions<State>,
  render: SytuiRenderOptions | undefined,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  const configured = render?.defaultViewport;
  const output = options.output;
  return Object.freeze({
    columns:
      positiveDimension(configured?.columns) ??
      positiveDimension(output?.columns) ??
      positiveDimension(process.stdout.columns) ??
      DEFAULT_VIEWPORT.columns,
    rows:
      positiveDimension(configured?.rows) ??
      positiveDimension(output?.rows) ??
      positiveDimension(process.stdout.rows) ??
      DEFAULT_VIEWPORT.rows,
  });
}

function positiveDimension(value: number | undefined): number | null {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function defaultProcessHooks(): SytuiProcessHooks {
  return {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) => process.removeListener(signal, listener),
  };
}
