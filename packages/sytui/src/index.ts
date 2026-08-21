import {
  createInputInteractionArtifactSnapshot,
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
} from "@sytui/host-node";
import { renderElement, type AppSource, type UIElement, type SceneRenderOptions } from "@sytui/jsx";

const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

export interface SytuiRenderOptions {
  readonly defaultViewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly sessionGeneration?: bigint;
  readonly themeProfileHash?: string;
  readonly unicodeProfile?: SceneRenderOptions["unicodeProfile"];
}

export type SytuiProcessSignal = "SIGINT" | "SIGTERM";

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
  "renderRoot" | "source"
> {
  readonly source: AppSource<State>;
  readonly interrupts?: SytuiInterruptOptions;
  readonly render?: SytuiRenderOptions;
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
  const defaultViewport = options.defaultViewport ?? DEFAULT_VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? 1n;
  let revision = 0n;
  return (root, context) => {
    const nextRevision = revision + 1n;
    const viewport = context.interaction.viewport ?? defaultViewport;
    const rendered = renderElement(root, {
      baseRevision: revision === 0n ? null : revision,
      focusedNodeId: context.interaction.focusedNodeId,
      revision: nextRevision,
      sessionGeneration,
      themeProfileHash: options.themeProfileHash,
      unicodeProfile: options.unicodeProfile,
      viewport,
    });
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
  const { interrupts, onRead, render, source, ...hostOptions } = options;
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
    renderRoot: createSytuiRenderRoot(render),
    source,
  });
  app = exposeLifecycle(assembled);
  return app;
}

/** Run a source-backed app until the canonical host returns its receipt. */
export async function runSytuiApp<State>(
  options: SytuiAppOptions<State>,
): Promise<TerminalAppRunReceipt> {
  const app = createSytuiApp(options);
  const removeSignals = installInterruptHandlers(app, options.interrupts);
  try {
    return await app.run();
  } finally {
    removeSignals();
  }
}

/** Familiar alias for the default SyTUI application entry point. */
export function createApp<State>(options: SytuiAppOptions<State>): SytuiApp<State> {
  return createSytuiApp(options);
}

/** Run the default SyTUI application entry point until it exits. */
export function runApp<State>(options: SytuiAppOptions<State>): Promise<TerminalAppRunReceipt> {
  return runSytuiApp(options);
}

export type { AppSource, AppRenderContext, RenderContext, UIElement, UIViewport } from "@sytui/jsx";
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
    removeInterruptHandlers(processHooks, installed);
    throw cause;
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
    start: (): Promise<TerminalAppSnapshot> => facade.start(),
    run: (): Promise<TerminalAppRunReceipt> => facade.run(),
    close: (): Promise<NodeHostCloseReport> => facade.close(),
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    dispose: (): Promise<NodeHostCloseReport> => facade.close(),
  });
}

function removeInterruptHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessSignal, () => void])[],
): void {
  for (const [signal, listener] of listeners) processHooks.removeListener(signal, listener);
}

function defaultProcessHooks(): SytuiProcessHooks {
  return {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) => process.removeListener(signal, listener),
  };
}
