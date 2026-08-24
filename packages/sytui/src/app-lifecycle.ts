import {
  TerminalAppError,
  type InputInteractionArtifactSnapshot,
  type InputInteractionHost,
  type InputParserEvent as InternalInputParserEvent,
  type NodeHostCloseReport,
  type NodeHostWriteReceipt,
  type NodeTerminalApp,
  type TerminalAppRunReceipt,
  type TerminalAppSnapshot,
  type TerminalAppStepReceipt,
} from "@sytui/host-node";
import type * as PublicTypes from "./public-types.ts";
import type {
  SytuiApp,
  SytuiInteraction,
  SytuiInteractionDispatchResult,
  SytuiInterruptOptions,
  SytuiCompiledKeymap,
  SytuiProcessHooks,
  SytuiProcessSignal,
  SytuiRunReceipt,
  SytuiRunSignal,
} from "./index.ts";
import { bindInputBindingLifecycle } from "./input-binding-lifecycle.ts";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;
const MAX_PENDING_INTERACTION_DISPATCHES = 64;

function noopClose(): undefined {
  return undefined;
}

interface QueuedInteractionDispatch {
  readonly run: () => Promise<void>;
}

interface DeferredInteractionDispatch<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value | PromiseLike<Value>) => void;
  readonly reject: (cause?: unknown) => void;
}

type EnqueueInteractionDispatch = <Value>(operation: () => Promise<Value>) => Promise<Value>;

function createDeferredInteractionDispatch<Value>(): DeferredInteractionDispatch<Value> {
  let resolveOperation: ((value: Value | PromiseLike<Value>) => void) | undefined;
  let rejectOperation: ((cause?: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolveOperation = resolve;
    rejectOperation = reject;
  });
  if (resolveOperation === undefined || rejectOperation === undefined) {
    throw new Error("interaction dispatch deferred operation was not initialized");
  }
  return Object.freeze({ promise, resolve: resolveOperation, reject: rejectOperation });
}

function createInteractionDispatchQueue(): EnqueueInteractionDispatch {
  const pending: QueuedInteractionDispatch[] = [];
  let draining = false;

  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      while (pending.length > 0) {
        const task = pending.shift();
        if (task === undefined) break;
        await task.run();
      }
    } finally {
      draining = false;
      if (pending.length > 0) void drain();
    }
  };

  return <Value>(operation: () => Promise<Value>): Promise<Value> => {
    if (pending.length + (draining ? 1 : 0) >= MAX_PENDING_INTERACTION_DISPATCHES) {
      return Promise.reject(
        new TerminalAppError(
          "SYTUI_APP_INPUT_FAILURE",
          "an interaction dispatch queue with available capacity",
          "interaction dispatch queue capacity exceeded",
          "await pending interaction dispatches before sending more input",
        ),
      );
    }
    const result = createDeferredInteractionDispatch<Value>();
    pending.push({
      run: async (): Promise<void> => {
        try {
          result.resolve(await operation());
        } catch (cause: unknown) {
          result.reject(cause);
        }
      },
    });
    void drain();
    return result.promise;
  };
}

export function createInterruptCloser(close: () => Promise<unknown> | undefined): () => void {
  let closeOperation: Promise<unknown> | null = null;
  return (): void => {
    if (closeOperation !== null) return;
    const operation = close();
    if (operation === undefined) return;
    closeOperation = operation;
    void operation.catch(() => undefined);
  };
}

export function interruptSignal(
  events: readonly InternalInputParserEvent[],
): SytuiRunSignal | null {
  for (const event of events) {
    if (
      event.type === "key" &&
      event.eventType !== "release" &&
      (event.key === "c" || event.baseLayoutKey === "c") &&
      event.modifiers.includes("ctrl")
    ) {
      return "interrupt";
    }
    if (event.type === "signal" && (event.signal === "interrupt" || event.signal === "terminate")) {
      return event.signal;
    }
  }
  return null;
}

export function hasInterrupt(events: readonly InternalInputParserEvent[]): boolean {
  return interruptSignal(events) !== null;
}

export function installInterruptHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
  onSignal?: (signal: SytuiProcessSignal) => void,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = options?.process ?? defaultProcessHooks();
  const closeOnInterrupt = createInterruptCloser(() => app.close());
  const listeners: readonly (readonly [SytuiProcessSignal, () => void])[] = (
    ["SIGINT", "SIGTERM"] as const
  ).map((signal): readonly [SytuiProcessSignal, () => void] => [
    signal,
    (): void => {
      onSignal?.(signal);
      closeOnInterrupt();
    },
  ]);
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

export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  onInterrupt?: (signal: SytuiRunSignal) => void,
): SytuiInteraction {
  const enqueue = createInteractionDispatchQueue();
  const notifyInterrupt = (event: InternalInputParserEvent): void => {
    const signal = interruptSignal([event]);
    if (signal !== null) onInterrupt?.(signal);
  };
  const notifyBatchInterrupt = (events: readonly InternalInputParserEvent[]): void => {
    const signal = interruptSignal(events);
    if (signal !== null) onInterrupt?.(signal);
  };
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return host.artifacts;
    },
    get snapshot(): InputInteractionHost["snapshot"] {
      return host.snapshot;
    },
    dispatch: (event: InternalInputParserEvent): SytuiInteractionDispatchResult => {
      notifyInterrupt(event);
      return host.dispatch(event);
    },
    dispatchAsync: (event: InternalInputParserEvent): Promise<SytuiInteractionDispatchResult> =>
      enqueue(async () => {
        notifyInterrupt(event);
        return host.dispatchAsync(event);
      }),
    dispatchBatchAsync: (
      events: readonly InternalInputParserEvent[],
    ): Promise<readonly SytuiInteractionDispatchResult[]> =>
      enqueue(async () => {
        notifyBatchInterrupt(events);
        return host.dispatchBatchAsync(events);
      }),
  });
}

export function exposeLifecycle<State>(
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
  keymap: SytuiCompiledKeymap | null,
  runSignal: () => SytuiRunSignal | null,
): SytuiApp<State> {
  return Object.freeze({
    get snapshot(): TerminalAppSnapshot {
      return facade.snapshot;
    },
    interaction,
    keymap,
    styleEnvironment: facade.styleEnvironment,
    get lastError(): unknown {
      return facade.lastError;
    },
    start: (): Promise<TerminalAppSnapshot> => facade.start(),
    step: (): Promise<TerminalAppStepReceipt> => facade.app.step(),
    run: async (): Promise<SytuiRunReceipt> => {
      const receipt = await facade.run();
      assertFacadeHealthy(facade);
      return createSytuiRunReceipt(receipt, runSignal());
    },
    close: (): Promise<NodeHostCloseReport> => facade.close(),
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    dispose: (): Promise<NodeHostCloseReport> => facade.close(),
  });
}

export function createSytuiRunReceipt(
  receipt: TerminalAppRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  const outcome =
    signal === "SIGTERM" || signal === "terminate"
      ? "terminated"
      : signal === null
        ? receipt.outcome
        : "closed";
  return Object.freeze({ ...receipt, outcome, signal });
}

export function applySytuiRunSignal(
  receipt: SytuiRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  if (signal === null) return receipt;
  const outcome = signal === "SIGTERM" || signal === "terminate" ? "terminated" : "closed";
  return Object.freeze({ ...receipt, outcome, signal });
}

export function createInterruptLifecycle(enabled: boolean): {
  readonly attach: (close: () => Promise<unknown> | undefined) => void;
  readonly requestClose: (signal: SytuiRunSignal) => void;
  readonly signal: () => SytuiRunSignal | null;
} {
  let signal: SytuiRunSignal | null = null;
  let closeApp: () => Promise<unknown> | undefined = noopClose;
  const close = createInterruptCloser(() => closeApp());
  return Object.freeze({
    attach: (nextClose: () => Promise<unknown> | undefined): void => {
      closeApp = nextClose;
    },
    requestClose: (nextSignal: SytuiRunSignal): void => {
      if (!enabled) return;
      signal ??= nextSignal;
      close();
    },
    signal: (): SytuiRunSignal | null => signal,
  });
}

export function bindAssembledPublicApp<State>(
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  interaction: SytuiInteraction,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
  runSignal: () => SytuiRunSignal | null,
  interactionOptions: object | undefined,
): SytuiApp<State> {
  return bindInputBindingLifecycle(
    exposeLifecycle(assembled.app, interaction, keymap, runSignal),
    interactionOptions,
  );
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

export function removeInterruptHandlers(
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

export function combineInterruptCleanupFailure(primary: unknown, cleanup: unknown): AggregateError {
  return new AggregateError(
    [primary, cleanup].slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
    "SyTUI application and interrupt handler cleanup failed",
  );
}

function defaultProcessHooks(): SytuiProcessHooks {
  return {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) => process.removeListener(signal, listener),
  };
}
