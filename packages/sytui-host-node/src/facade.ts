import type { NodeHostCloseReport, NodeHostWriteReceipt } from "./host-node.ts";
import {
  selectPlatformProfile,
  type ConptyBuildConfiguration,
  type PlatformModeCapabilities,
  type PlatformMouseCapturePolicy,
  type PlatformRouteHint,
} from "./platform-adapter.ts";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type StyleEnvironment,
} from "@sytui/core";
import {
  createTerminalApp,
  TerminalAppError,
  type TerminalApp,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  type TerminalAppRunReceipt,
  type TerminalAppSnapshot,
  type TerminalAppOptions,
} from "./app.ts";
import { InputInteractionHost, type InputInteractionHostOptions } from "./interaction-host.ts";

const DEFAULT_SOURCE_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const EMPTY_STYLE_ENVIRONMENT: Readonly<StyleEnvironment> = Object.freeze({});
const CLEANUP_SUCCESS = Object.freeze({ kind: "success" as const });

type CleanupOutcome =
  | Readonly<{ readonly kind: "success" }>
  | Readonly<{ readonly kind: "failure"; readonly cause: unknown }>;

/** Host-neutral terminal capabilities exposed to source render functions. */
export interface TerminalAppSourceRenderContext {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly styleEnvironment: Readonly<StyleEnvironment>;
}

/** The minimal source contract needed to connect a state store to a terminal app. */
export interface TerminalAppSource<State, Root> {
  getSnapshot(): State;
  /** Existing one-argument sources remain valid; hosts supply the context. */
  render(state: State, context?: TerminalAppSourceRenderContext): Root;
  subscribe(listener: () => void): () => void;
  /** Release source-owned resources when the facade leaves the terminal. */
  dispose?: () => void;
}

export interface TerminalAppFacadeOptions<State, Root> extends Omit<TerminalAppOptions, "render"> {
  /** Host evidence used to derive conservative style defaults. */
  readonly environment?: TerminalAppHostEnvironment;
  readonly source: TerminalAppSource<State, Root>;
  /** Optional style overrides; mouse must match the host-owned route selection. */
  readonly styleEnvironment?: StyleEnvironment;
  /** Optional physical mouse-reporting policy retained by the host selection. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  readonly renderRoot: (
    root: Root,
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  /** Internal lifecycle join that runs immediately before source disposal. */
  readonly beforeSourceCleanup?: () => void | Promise<void>;
}

export interface TerminalAppHostEnvironment {
  readonly capabilities?: PlatformModeCapabilities;
  readonly conptyBuild?: ConptyBuildConfiguration;
  readonly inputIsTTY?: boolean;
  readonly platform?: string;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly rawModeAvailable?: boolean;
  readonly route?: PlatformRouteHint;
  readonly term?: string;
}

/**
 * Build the default interaction graph while allowing a facade to install
 * application callbacks without exposing registry construction to consumers.
 * The optional viewport is seeded before the first render; resize events still
 * come from the owning terminal host afterward.
 */
export function createFacadeInteractionHost(
  options: Partial<InputInteractionHostOptions> = {},
  viewport: Readonly<{ readonly columns: number; readonly rows: number }> = {
    columns: 80,
    rows: 24,
  },
  routeGeneration = "1",
): InputInteractionHost {
  const interaction = new InputInteractionHost({
    commands: options.commands ?? new CommandRegistry(),
    dispatcher: options.dispatcher ?? new EventDispatcher(),
    focus: options.focus ?? new FocusManager(),
    hitTester: options.hitTester ?? new HitTester(),
    ...(options.onCommand === undefined ? {} : { onCommand: options.onCommand }),
    ...(options.onCommandAsync === undefined ? {} : { onCommandAsync: options.onCommandAsync }),
    ...(options.onKey === undefined ? {} : { onKey: options.onKey }),
    ...(options.onKeyAsync === undefined ? {} : { onKeyAsync: options.onKeyAsync }),
    ...(options.onMouse === undefined ? {} : { onMouse: options.onMouse }),
    ...(options.onMouseAsync === undefined ? {} : { onMouseAsync: options.onMouseAsync }),
    ...(options.onPaste === undefined ? {} : { onPaste: options.onPaste }),
    ...(options.onPasteAsync === undefined ? {} : { onPasteAsync: options.onPasteAsync }),
    ...(options.onResize === undefined ? {} : { onResize: options.onResize }),
    ...(options.onText === undefined ? {} : { onText: options.onText }),
    ...(options.onTextAsync === undefined ? {} : { onTextAsync: options.onTextAsync }),
    ...(options.lifecycle === undefined ? {} : { lifecycle: options.lifecycle }),
    ...(options.compositeKeyRouterOptions === undefined
      ? {}
      : { compositeKeyRouterOptions: options.compositeKeyRouterOptions }),
  });
  const seeded = interaction.dispatch({
    type: "resize",
    columns: viewport.columns,
    rows: viewport.rows,
    routeGeneration,
  });
  if (!seeded.ok) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an interaction host accepting its initial viewport",
      seeded.error.code,
      seeded.error.remedy,
    );
  }
  return interaction;
}

/**
 * Owns the bridge between an application source and a TerminalApp. The source
 * remains owned by the caller; facade cleanup removes its listener and invokes
 * the optional source disposer exactly once.
 */
export class TerminalAppFacade<State, Root> {
  readonly #app: TerminalApp;
  readonly #source: TerminalAppSource<State, Root>;
  readonly #styleEnvironment: Readonly<StyleEnvironment>;
  #unsubscribe: (() => void) | null;
  #disposed = false;
  #cleanupOperation: Promise<CleanupOutcome> | null = null;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #lastError: unknown = null;
  #pending = false;
  #scheduled: Promise<NodeHostWriteReceipt | null> | null = null;
  readonly #beforeSourceCleanup: (() => void | Promise<void>) | undefined;
  #beforeSourceCleanupOperation: Promise<void> | null = null;

  constructor(
    app: TerminalApp,
    source: TerminalAppSource<State, Root>,
    styleEnvironment: Readonly<StyleEnvironment> = EMPTY_STYLE_ENVIRONMENT,
    beforeSourceCleanup?: () => void | Promise<void>,
  ) {
    this.#app = app;
    this.#source = source;
    this.#styleEnvironment = styleEnvironment;
    this.#beforeSourceCleanup = beforeSourceCleanup;
    this.#unsubscribe = source.subscribe(() => this.sourceChanged());
  }

  get app(): TerminalApp {
    return this.#app;
  }

  get source(): TerminalAppSource<State, Root> {
    return this.#source;
  }

  /** The single host-derived style environment used by source and root renders. */
  get styleEnvironment(): Readonly<StyleEnvironment> {
    return this.#styleEnvironment;
  }

  get snapshot(): TerminalAppSnapshot {
    return this.#app.snapshot;
  }

  /** An automatic source refresh failure, if one occurred without an awaiter. */
  get lastError(): unknown {
    return this.#lastError;
  }

  start(): Promise<TerminalAppSnapshot> {
    this.assertOpen();
    const operation = this.#app.start().then(async (snapshot) => {
      if (!this.#pending || this.#app.snapshot.state !== "active") return snapshot;
      await this.scheduleRender();
      return this.#app.snapshot;
    });
    return this.failWithCleanup(operation);
  }

  run(): Promise<TerminalAppRunReceipt> {
    this.assertOpen();
    return this.completeLifecycle(this.#app.run());
  }

  close(): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    const operation = this.completeLifecycle(this.#app.close());
    this.#closeOperation = operation;
    return operation;
  }

  /** Mark source state dirty and render once the app is active. */
  invalidate(): Promise<NodeHostWriteReceipt | null> {
    this.assertOpen();
    const inInputHandler = this.#app.isInputHandlerContext();
    if (!(inInputHandler && this.#scheduled !== null)) this.#pending = true;
    const state = this.#app.snapshot.state;
    if (state === "new" || state === "opening") {
      return Promise.resolve(null);
    }
    if (state !== "active") return this.failWithCleanup(this.#app.requestRender());
    const operation = this.scheduleRender();
    if (inInputHandler) {
      void this.failWithCleanup(operation).catch((cause: unknown) => {
        this.recordBackgroundFailure(cause);
      });
      return Promise.resolve(null);
    }
    return this.failWithCleanup(operation);
  }

  /** Mark the next post-resume render as a complete terminal recovery frame. */
  resumeFromJobControl(): void {
    if (this.#disposed) return;
    this.#app.invalidateForTerminalRecovery();
    this.#pending = true;
    if (this.#app.snapshot.state === "active") this.scheduleAutomatically();
  }

  /** Stop any pending source refresh before a synchronous job-control stop. */
  suspendForJobControl(): void {
    if (this.#disposed) return;
    this.#app.invalidateForTerminalRecovery();
  }

  /** Wait for a source-triggered render already queued by the facade. */
  async whenIdle(): Promise<void> {
    if (this.#app.isInputHandlerContext()) return;
    while (this.#scheduled !== null) await this.#scheduled;
  }

  dispose(): void {
    void this.cleanupSource().catch((cause: unknown) => {
      this.#lastError ??= cause;
    });
  }

  private sourceChanged(): void {
    if (this.#disposed) return;
    this.#pending = true;
    if (this.#app.snapshot.state !== "active") return;
    this.scheduleAutomatically();
  }

  private scheduleRender(): Promise<NodeHostWriteReceipt | null> {
    if (this.#scheduled !== null) return this.#scheduled;
    let operation: Promise<NodeHostWriteReceipt | null>;
    if (!this.#pending || this.#app.snapshot.state !== "active") {
      operation = Promise.resolve(null);
    } else {
      this.#pending = false;
      const request = this.#app.requestRender({ settleDuringInput: "acknowledge" });
      const idle = this.#app.whenIdle();
      operation = Promise.all([request, idle]).then(([output]) => output);
    }
    const tracked = operation.then(
      (output) => {
        this.#scheduled = null;
        if (this.#pending && this.#app.snapshot.state === "active") this.scheduleAutomatically();
        return output;
      },
      (cause: unknown) => {
        this.#scheduled = null;
        throw cause;
      },
    );
    this.#scheduled = tracked;
    return tracked;
  }

  private scheduleAutomatically(): void {
    void this.failWithCleanup(this.scheduleRender()).catch((cause: unknown) => {
      this.recordBackgroundFailure(cause);
    });
  }

  private recordBackgroundFailure(cause: unknown): void {
    if (this.#closeOperation !== null) return;
    this.#lastError = cause;
  }

  private failWithCleanup<Value>(operation: Promise<Value>): Promise<Value> {
    return operation.catch(async (cause: unknown) => {
      throw await this.combineWithCleanup(cause);
    });
  }

  private completeLifecycle<Value>(operation: Promise<Value>): Promise<Value> {
    return operation.then(
      async (value) => {
        const cleanup = await this.cleanupSource();
        if (cleanup.kind === "failure") throw cleanup.cause;
        return value;
      },
      async (cause: unknown) => {
        const cleanup = await this.cleanupSource();
        if (cleanup.kind === "failure") {
          throw new AggregateError(
            [cause, cleanup.cause],
            "SyTUI terminal app and source cleanup failed",
          );
        }
        throw cause;
      },
    );
  }

  private beforeSourceCleanup(): Promise<void> {
    if (this.#beforeSourceCleanupOperation !== null) return this.#beforeSourceCleanupOperation;
    const operation = Promise.resolve().then(() => this.#beforeSourceCleanup?.());
    this.#beforeSourceCleanupOperation = operation.then(() => undefined);
    return this.#beforeSourceCleanupOperation;
  }

  private async combineWithCleanup(cause: unknown): Promise<unknown> {
    const cleanup = await this.cleanupSource();
    if (cleanup.kind === "success") return cause;
    const combined = new AggregateError(
      [cause, cleanup.cause],
      "SyTUI terminal app and source cleanup failed",
    );
    return combined;
  }

  private cleanupSource(): Promise<CleanupOutcome> {
    if (this.#cleanupOperation !== null) return this.#cleanupOperation;
    this.#disposed = true;
    if (this.#beforeSourceCleanup === undefined) {
      const cleanup = this.finishSourceCleanup(this.disposeSource());
      this.#cleanupOperation = Promise.resolve(cleanup);
      return this.#cleanupOperation;
    }
    const operation = this.beforeSourceCleanup().then(
      () => this.disposeSource(),
      (cause: unknown) => {
        const sourceCleanup = this.disposeSource();
        return sourceCleanup.kind === "success"
          ? sourceCleanupFailure([cause])
          : sourceCleanupFailure([cause, sourceCleanup.cause]);
      },
    );
    this.#cleanupOperation = operation.then((cleanup) => this.finishSourceCleanup(cleanup));
    return this.#cleanupOperation;
  }

  private finishSourceCleanup(cleanup: CleanupOutcome): CleanupOutcome {
    if (cleanup.kind === "failure") this.#lastError ??= cleanup.cause;
    return cleanup;
  }

  private disposeSource(): CleanupOutcome {
    const failures: unknown[] = [];
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = null;
    try {
      unsubscribe?.();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    try {
      this.#source.dispose?.();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    return sourceCleanupFailure(failures);
  }

  private assertOpen(): void {
    if (!this.#disposed) return;
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an active terminal app facade",
      "disposed",
      "create a fresh terminal app facade before mounting the source",
    );
  }
}

export function createApp<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): TerminalAppFacade<State, Root> {
  const { source, renderRoot, ...appOptions } = options;
  const styleEnvironment = resolveStyleEnvironment(options);
  const app = createTerminalApp({
    ...appOptions,
    render: (context) => {
      const sourceContext: TerminalAppSourceRenderContext = {
        viewport: context.interaction.viewport ?? DEFAULT_SOURCE_VIEWPORT,
        styleEnvironment,
      };
      return renderRoot(source.render(source.getSnapshot(), sourceContext), context);
    },
  });
  return new TerminalAppFacade(app, source, styleEnvironment, options.beforeSourceCleanup);
}

function resolveStyleEnvironment<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): Readonly<StyleEnvironment> {
  const hostEnvironment = options.environment ?? {};
  const outputIsTTY = hostEnvironment.outputIsTTY ?? false;
  const term = hostEnvironment.term;
  const ambientNoColor = hostEnvironment.noColor ?? false;
  const selection = selectPlatformProfile({
    ...hostEnvironment,
    ...(options.mouseCapture === undefined ? {} : { mouseCapture: options.mouseCapture }),
  });
  const defaults: StyleEnvironment = Object.freeze({
    ascii: ambientNoColor || !outputIsTTY || term === "dumb",
    colorDepth:
      ambientNoColor || !outputIsTTY || term === "dumb" ? "monochrome" : termColorDepth(term),
    mouse: selection.modes.mouse,
    noColor: ambientNoColor || !outputIsTTY || term === "dumb",
  });
  const explicit = options.styleEnvironment;
  if (explicit !== undefined) validateStyleOverride(explicit, defaults, selection.modes.mouse);
  const merged = { ...defaults, ...explicit };
  if (merged.noColor === true || merged.colorDepth === "monochrome") {
    merged.noColor = true;
    merged.colorDepth = "monochrome";
  }
  return Object.freeze(merged);
}

function termColorDepth(term: string | undefined): "ansi16" | "ansi256" | "truecolor" {
  const normalized = term?.toLowerCase() ?? "";
  if (normalized.includes("truecolor") || normalized.includes("24bit")) return "truecolor";
  if (normalized.includes("256color")) return "ansi256";
  return "ansi16";
}

function validateStyleOverride(
  override: StyleEnvironment,
  defaults: StyleEnvironment,
  mouseCapability: boolean,
): void {
  if (override.noColor === false && defaults.noColor === true) {
    throw incoherentStyleOverride("noColor=false cannot override a no-color terminal");
  }
  if (override.colorDepth !== undefined && defaults.noColor === true) {
    if (override.colorDepth !== "monochrome") {
      throw incoherentStyleOverride("a color depth cannot override a no-color terminal");
    }
  }
  if (
    override.noColor === true &&
    override.colorDepth !== undefined &&
    override.colorDepth !== "monochrome"
  ) {
    throw incoherentStyleOverride("noColor=true requires a monochrome color depth");
  }
  if (override.noColor === false && override.colorDepth === "monochrome") {
    throw incoherentStyleOverride("noColor=false cannot use a monochrome color depth");
  }
  if (override.mouse !== undefined && override.mouse !== mouseCapability) {
    throw incoherentStyleOverride(
      mouseCapability
        ? "mouse=false cannot override negotiated terminal mouse capture"
        : "mouse=true requires negotiated terminal mouse capture",
    );
  }
  if (override.ascii === false && defaults.ascii === true) {
    throw incoherentStyleOverride("ascii=false cannot override a conservative ASCII terminal");
  }
}

function incoherentStyleOverride(received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "style overrides coherent with the owning terminal environment",
    received,
    "remove the conflicting style override or provide matching terminal evidence",
  );
}

export async function runApp<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createApp(options).run();
}

function sourceCleanupFailure(failures: readonly unknown[]): CleanupOutcome {
  if (failures.length === 0) return CLEANUP_SUCCESS;
  if (failures.length === 1) {
    return Object.freeze({ cause: failures[0], kind: "failure" as const });
  }
  return Object.freeze({
    cause: new AggregateError(failures, "SyTUI source cleanup failed"),
    kind: "failure" as const,
  });
}
