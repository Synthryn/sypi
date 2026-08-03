/**
 * Session-scoped transaction host for interactive extension tools.
 *
 * Interactive tools may wait on a board, dialog, or child session.  This host
 * gives those waits one package-owned reload and shutdown boundary without
 * taking their UI or domain contracts away from the adapter.
 */
import {
  createAbortRoot,
  type AbortReceipt,
  type AbortRootOptions,
  type AbortScope,
} from "./abort.ts";

/** One currently-live interactive tool session. */
export interface InteractiveToolSession {
  readonly generation: number;
  readonly signal: AbortSignal;
  run<T>(
    name: string,
    execute: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

class ToolSession implements InteractiveToolSession {
  readonly generation: number;
  private readonly root: AbortScope;

  constructor(generation: number, root: AbortScope) {
    this.generation = generation;
    this.root = root;
  }

  get signal(): AbortSignal {
    return this.root.signal;
  }

  async run<T>(
    name: string,
    execute: (signal: AbortSignal) => Promise<T>,
    external?: AbortSignal,
  ): Promise<T> {
    const scope = this.root.child("tool", name);
    const abortExternal = (): void => {
      void scope.abort();
    };
    if (external?.aborted === true) abortExternal();
    else external?.addEventListener("abort", abortExternal, { once: true });
    try {
      return await execute(scope.signal);
    } finally {
      external?.removeEventListener("abort", abortExternal);
      scope.close();
    }
  }

  async shutdown(): Promise<AbortReceipt> {
    return this.root.abort();
  }
}

/** Package-owned lifecycle for all interactive tool transactions in one adapter. */
export class InteractiveToolHost {
  private readonly abort: AbortRootOptions;
  private current: ToolSession | undefined;
  private generation = 0;

  constructor(options: { readonly abort?: AbortRootOptions } = {}) {
    this.abort = options.abort ?? {};
  }

  /** Start a new session generation, cancelling every prior interactive wait. */
  async start(label: string): Promise<InteractiveToolSession> {
    await this.current?.shutdown();
    const session = new ToolSession(
      (this.generation += 1),
      createAbortRoot(`interactive-tools:${label}`, this.abort),
    );
    this.current = session;
    return session;
  }

  /** Run an interactive operation in the current session generation. */
  async run<T>(
    name: string,
    execute: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const session = this.current ?? (await this.start("implicit"));
    return session.run(name, execute, signal);
  }

  /** Cancel the current generation.  A second shutdown is intentionally inert. */
  async shutdown(): Promise<AbortReceipt | undefined> {
    const session = this.current;
    this.current = undefined;
    return session?.shutdown();
  }
}

/**
 * Adapter-local registration gate.  It makes one interactive tool definition
 * idempotent while keeping registration itself at the ExtensionAPI boundary.
 */
export class InteractiveToolRegistration {
  private readonly host: InteractiveToolHost;
  private readonly names = new Set<string>();

  constructor(options: { readonly abort?: AbortRootOptions } = {}) {
    this.host = new InteractiveToolHost(options);
  }

  /** Invoke `install` only on the first registration of `name`. */
  register(name: string, install: () => void): boolean {
    if (this.names.has(name)) return false;
    this.names.add(name);
    install();
    return true;
  }

  start(label: string): Promise<InteractiveToolSession> {
    return this.host.start(label);
  }

  run<T>(
    name: string,
    execute: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.host.run(name, execute, signal);
  }

  shutdown(): Promise<AbortReceipt | undefined> {
    return this.host.shutdown();
  }
}

/** Create the package-owned lifecycle and duplicate-registration gate. */
export function createInteractiveToolRegistration(
  options: { readonly abort?: AbortRootOptions } = {},
): InteractiveToolRegistration {
  return new InteractiveToolRegistration(options);
}
