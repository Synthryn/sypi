import {
  TerminalAppError,
  type InputInteractionArtifactSnapshot,
  type InputInteractionHost,
  type InputParserEvent as InternalInputParserEvent,
  type NodeHostCloseReport,
  type NodeHostWriteReceipt,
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
  SytuiProcessHooks,
  SytuiProcessSignal,
} from "./index.ts";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;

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

export function hasInterrupt(events: readonly InternalInputParserEvent[]): boolean {
  return events.some(
    (event) =>
      (event.type === "key" &&
        event.eventType !== "release" &&
        (event.key === "c" || event.baseLayoutKey === "c") &&
        event.modifiers.includes("ctrl")) ||
      (event.type === "signal" && (event.signal === "interrupt" || event.signal === "terminate")),
  );
}

export function installInterruptHandlers<State>(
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

export function createSytuiInteractionSurface(host: InputInteractionHost): SytuiInteraction {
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
