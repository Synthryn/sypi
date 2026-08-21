import type { NodeHostCloseReport, NodeHostWriteReceipt } from "./host-node.ts";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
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

/** Host-neutral terminal dimensions exposed to source render functions. */
export interface TerminalAppSourceRenderContext {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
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
  readonly source: TerminalAppSource<State, Root>;
  readonly renderRoot: (
    root: Root,
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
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
  #unsubscribe: (() => void) | null;
  #disposed = false;
  #lastError: unknown = null;
  #pending = false;
  #scheduled: Promise<NodeHostWriteReceipt | null> | null = null;

  constructor(app: TerminalApp, source: TerminalAppSource<State, Root>) {
    this.#app = app;
    this.#source = source;
    this.#unsubscribe = source.subscribe(() => this.sourceChanged());
  }

  get app(): TerminalApp {
    return this.#app;
  }

  get source(): TerminalAppSource<State, Root> {
    return this.#source;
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
  const app = createTerminalApp({
    ...appOptions,
    render: (context) => {
      const sourceContext: TerminalAppSourceRenderContext = {
        viewport: context.interaction.viewport ?? DEFAULT_SOURCE_VIEWPORT,
      };
      return renderRoot(source.render(source.getSnapshot(), sourceContext), context);
    },
  });
  return new TerminalAppFacade(app, source);
}

export async function runApp<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createApp(options).run();
}
