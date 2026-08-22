import type { NodeHostCloseReport, NodeHostWriteReceipt } from "./host-node.ts";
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
  /** Optional style overrides validated against the owning terminal route. */
  readonly styleEnvironment?: StyleEnvironment;
  readonly renderRoot: (
    root: Root,
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
}

export interface TerminalAppHostEnvironment {
  readonly inputIsTTY?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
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
    ...(options.onPaste === undefined ? {} : { onPaste: options.onPaste }),
    ...(options.onPasteAsync === undefined ? {} : { onPasteAsync: options.onPasteAsync }),
    ...(options.onResize === undefined ? {} : { onResize: options.onResize }),
    ...(options.onText === undefined ? {} : { onText: options.onText }),
    ...(options.onTextAsync === undefined ? {} : { onTextAsync: options.onTextAsync }),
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
 * remains owned by the caller; disposing the facade only removes its listener.
 */
export class TerminalAppFacade<State, Root> {
  readonly #app: TerminalApp;
  readonly #source: TerminalAppSource<State, Root>;
  readonly #styleEnvironment: Readonly<StyleEnvironment>;
  #unsubscribe: (() => void) | null;
  #disposed = false;
  #lastError: unknown = null;
  #pending = false;
  #scheduled: Promise<NodeHostWriteReceipt | null> | null = null;

  constructor(
    app: TerminalApp,
    source: TerminalAppSource<State, Root>,
    styleEnvironment: Readonly<StyleEnvironment> = EMPTY_STYLE_ENVIRONMENT,
  ) {
    this.#app = app;
    this.#source = source;
    this.#styleEnvironment = styleEnvironment;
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
    return this.#app
      .start()
      .then(async (snapshot) => {
        if (!this.#pending || this.#app.snapshot.state !== "active") return snapshot;
        await this.scheduleRender();
        return this.#app.snapshot;
      })
      .catch((cause: unknown) => {
        this.dispose();
        throw cause;
      });
  }

  run(): Promise<TerminalAppRunReceipt> {
    this.assertOpen();
    return this.#app.run().finally(() => this.dispose());
  }

  close(): Promise<NodeHostCloseReport> {
    this.dispose();
    return this.#app.close();
  }

  /** Mark source state dirty and render once the app is active. */
  invalidate(): Promise<NodeHostWriteReceipt | null> {
    this.assertOpen();
    this.#pending = true;
    const state = this.#app.snapshot.state;
    if (state === "new" || state === "opening") {
      return Promise.resolve(null);
    }
    if (state !== "active") return this.#app.requestRender();
    return this.scheduleRender();
  }

  /** Wait for a source-triggered render already queued by the facade. */
  async whenIdle(): Promise<void> {
    while (this.#scheduled !== null) await this.#scheduled;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = null;
    try {
      unsubscribe?.();
    } catch (cause: unknown) {
      this.#lastError ??= cause;
    }
    try {
      this.#source.dispose?.();
    } catch (cause: unknown) {
      this.#lastError ??= cause;
    }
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
      operation = this.#app.requestRender();
    }
    const tracked = operation.then(
      (output) => {
        this.#scheduled = null;
        if (this.#pending && this.#app.snapshot.state === "active") this.scheduleAutomatically();
        return output;
      },
      (cause: unknown) => {
        this.#scheduled = null;
        this.#lastError = cause;
        this.dispose();
        throw cause;
      },
    );
    this.#scheduled = tracked;
    return tracked;
  }

  private scheduleAutomatically(): void {
    void this.scheduleRender().catch((cause: unknown) => {
      this.#lastError = cause;
    });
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
  return new TerminalAppFacade(app, source, styleEnvironment);
}

function resolveStyleEnvironment<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): Readonly<StyleEnvironment> {
  const hostEnvironment = options.environment ?? {};
  const inputIsTTY = hostEnvironment.inputIsTTY ?? readTTY(Reflect.get(options, "input"), "stdin");
  const outputIsTTY =
    hostEnvironment.outputIsTTY ?? readTTY(Reflect.get(options, "output"), "stdout");
  const term = hostEnvironment.term ?? readAmbientTerm();
  const ambientNoColor = hostEnvironment.noColor ?? readAmbientNoColor();
  const interactive = inputIsTTY && outputIsTTY && term !== "dumb";
  const defaults: StyleEnvironment = Object.freeze({
    ascii: ambientNoColor || !outputIsTTY || term === "dumb",
    colorDepth:
      ambientNoColor || !outputIsTTY || term === "dumb" ? "monochrome" : termColorDepth(term),
    mouse: interactive,
    noColor: ambientNoColor || !outputIsTTY || term === "dumb",
  });
  const explicit = options.styleEnvironment;
  if (explicit !== undefined) validateStyleOverride(explicit, defaults, interactive);
  const merged = { ...defaults, ...explicit };
  if (merged.noColor === true || merged.colorDepth === "monochrome") {
    merged.noColor = true;
    merged.colorDepth = "monochrome";
  }
  return Object.freeze(merged);
}

function readTTY(value: unknown, stream: "stdin" | "stdout"): boolean {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, "isTTY");
    if (typeof descriptor?.value === "boolean") return descriptor.value;
  }
  const ambient = stream === "stdin" ? process.stdin : process.stdout;
  return ambient.isTTY ?? false;
}

function readAmbientTerm(): string | undefined {
  const descriptor = readEnvironmentDescriptor("TERM");
  return typeof descriptor === "string" ? descriptor : undefined;
}

function readAmbientNoColor(): boolean {
  return readEnvironmentDescriptor("NO_COLOR") !== undefined;
}

function readEnvironmentDescriptor(key: "NO_COLOR" | "TERM"): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(process.env, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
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
  interactive: boolean,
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
  if (override.mouse === true && !interactive) {
    throw incoherentStyleOverride("mouse=true requires interactive input and output TTYs");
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
