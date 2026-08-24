import {
  TerminalAppError,
  type InputInteractionArtifactSnapshot,
  type InputInteractionHost,
  type InputInteractionLifecycle,
  type InputParserEvent as InternalInputParserEvent,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostWriteReceipt,
  type NodeTerminalApp,
  type TerminalAppRunReceipt,
  type TerminalAppSnapshot,
  type TerminalAppStepReceipt,
} from "@sytui/host-node";
import type * as PublicTypes from "./public-types.ts";
import type {
  SytuiApp,
  SytuiOwnedProcessHooks,
  SytuiProcessFailureEvent,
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
import { isTerminatingRunSignal } from "./run-signal-boundary.ts";

const MAX_INTERRUPT_CLEANUP_FAILURES = 2;
const MAX_PENDING_INTERACTION_DISPATCHES = 64;
const MAX_INTERACTION_CALLBACK_JOIN_MS = 50;
const POSIX_PROCESS_SIGNALS: readonly SytuiProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
  "SIGQUIT",
  "SIGABRT",
  "SIGPIPE",
]);
const WINDOWS_PROCESS_SIGNALS: readonly SytuiProcessSignal[] = Object.freeze([
  "SIGINT",
  "SIGTERM",
  "SIGBREAK",
]);
const PROCESS_FAILURE_EVENTS: readonly SytuiProcessFailureEvent[] = Object.freeze([
  "uncaughtException",
  "unhandledRejection",
]);
const PROCESS_SIGNAL_PRIORITY: Readonly<Record<SytuiProcessSignal, number>> = Object.freeze({
  SIGINT: 10,
  SIGBREAK: 10,
  SIGTERM: 20,
  SIGHUP: 20,
  SIGPIPE: 20,
  SIGQUIT: 30,
  SIGABRT: 40,
});

function noopClose(): undefined {
  return undefined;
}

interface QueuedInteractionDispatch {
  readonly run: () => Promise<void>;
  readonly cancel: (cause: unknown) => void;
  readonly after: (() => void) | undefined;
}

interface DeferredInteractionDispatch<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value | PromiseLike<Value>) => void;
  readonly reject: (cause?: unknown) => void;
}

type EnqueueInteractionDispatch = <Value>(
  operation: () => Promise<Value>,
  after?: () => void,
) => Promise<Value>;

interface InteractionDispatchQueue {
  readonly enqueue: EnqueueInteractionDispatch;
  readonly tryBeginSynchronous: () => boolean;
  readonly endSynchronous: () => void;
}

export interface SytuiRunProcessBoundary {
  readonly explicit: boolean;
  readonly owned: SytuiOwnedProcessHooks | null;
}

type SytuiRunOutcomeState<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

export interface SytuiInteractionLifecycle extends InputInteractionLifecycle {
  readonly close: () => Promise<void>;
  readonly isClosing: () => boolean;
}

function interactionLifecycleError(): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "an open SyTUI interaction lifecycle",
    "the application interaction lifecycle is closing or closed",
    "await application close before dispatching more input",
  );
}

export function createSytuiInteractionLifecycle(
  joinTimeoutMs = MAX_INTERACTION_CALLBACK_JOIN_MS,
): SytuiInteractionLifecycle {
  const controller = new AbortController();
  let activeCallbacks = 0;
  let closing = false;
  let closeOperation: Promise<void> | null = null;
  let releaseJoin: (() => void) | null = null;

  const join = (): Promise<void> => {
    if (activeCallbacks === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      releaseJoin = resolve;
      setTimeout(() => resolve(), joinTimeoutMs);
    });
  };

  const lifecycle: SytuiInteractionLifecycle = {
    signal: controller.signal,
    beginCallback: (): (() => void) => {
      if (closing) return () => undefined;
      activeCallbacks += 1;
      let released = false;
      return (): void => {
        if (released) return;
        released = true;
        activeCallbacks -= 1;
        if (activeCallbacks === 0) releaseJoin?.();
      };
    },
    close: (): Promise<void> => {
      if (closeOperation !== null) return closeOperation;
      closing = true;
      controller.abort();
      closeOperation = join().finally(() => {
        releaseJoin = null;
      });
      return closeOperation;
    },
    isClosing: (): boolean => closing,
  };
  return Object.freeze(lifecycle);
}

const SYNCHRONOUS_DISPATCH_BUSY_RESULT: SytuiInteractionDispatchResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.dispatch",
    expected: Object.freeze(["no asynchronous interaction dispatch in progress"]),
    received: Object.freeze(["an asynchronous interaction dispatch is in progress"]),
    remedy: "await pending asynchronous interaction dispatches before dispatching synchronously",
    severity: "error",
    redacted: true,
  }),
});

const LIFECYCLE_CLOSED_RESULT: SytuiInteractionDispatchResult = Object.freeze({
  ok: false,
  error: Object.freeze({
    code: "interaction-event-failed",
    operation: "interaction.dispatch",
    expected: Object.freeze(["an open SyTUI interaction lifecycle"]),
    received: Object.freeze(["the application interaction lifecycle is closing or closed"]),
    remedy: "create a fresh terminal app before dispatching input",
    severity: "error",
    redacted: true,
  }),
});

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
  // The queue owns cancellation admission. Mark its internal rejection as
  // observed before returning so a close racing the caller's await cannot
  // surface an unhandled rejection while preserving the caller's promise.
  void promise.then(undefined, () => undefined);
  return Object.freeze({ promise, resolve: resolveOperation, reject: rejectOperation });
}

function createInteractionDispatchQueue(
  lifecycle: SytuiInteractionLifecycle,
): InteractionDispatchQueue {
  const pending: QueuedInteractionDispatch[] = [];
  let draining = false;
  let synchronous = false;

  const rejectOnClose = <Value>(operation: Promise<Value>): Promise<Value> =>
    new Promise<Value>((resolve, reject) => {
      let settled = false;
      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        lifecycle.signal.removeEventListener("abort", onAbort);
        callback();
      };
      const onAbort = (): void => settle(() => reject(interactionLifecycleError()));
      void operation.then(
        (value) => settle(() => resolve(value)),
        (cause: unknown) => settle(() => reject(cause)),
      );
      if (lifecycle.signal.aborted) onAbort();
      else lifecycle.signal.addEventListener("abort", onAbort, { once: true });
    });

  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      while (pending.length > 0) {
        if (lifecycle.isClosing()) break;
        const task = pending.shift();
        if (task === undefined) break;
        await task.run();
      }
    } finally {
      draining = false;
      if (pending.length > 0) void drain();
    }
  };

  const enqueue: EnqueueInteractionDispatch = <Value>(
    operation: () => Promise<Value>,
    after?: () => void,
  ): Promise<Value> => {
    if (lifecycle.isClosing()) return Promise.reject(interactionLifecycleError());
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
          const guarded = rejectOnClose(Promise.resolve().then(operation));
          result.resolve(await guarded);
          after?.();
        } catch (cause: unknown) {
          result.reject(cause);
        }
      },
      cancel: (cause: unknown): void => result.reject(cause),
      after,
    });
    void drain();
    return result.promise;
  };

  const queue = Object.freeze({
    enqueue,
    tryBeginSynchronous: (): boolean => {
      if (lifecycle.isClosing() || synchronous || draining || pending.length > 0) return false;
      synchronous = true;
      return true;
    },
    endSynchronous: (): void => {
      synchronous = false;
    },
  });
  lifecycle.signal.addEventListener(
    "abort",
    () => {
      const cause = interactionLifecycleError();
      while (pending.length > 0) pending.shift()?.cancel(cause);
    },
    { once: true },
  );
  return queue;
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

export function createReadHandler(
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

export function installInterruptHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
  onSignal?: (signal: SytuiProcessSignal) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const signals = processSignals(processHooks);
  if (signals.length === 0) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with at least one supported signal",
      "no supported process signals",
      "declare a supported signal or use caller-owned signal policy",
    );
  }
  const closeOnInterrupt = createInterruptCloser(() => app.close());
  const listeners: readonly (readonly [SytuiProcessSignal, () => void])[] = signals.map(
    (signal): readonly [SytuiProcessSignal, () => void] => [
      signal,
      (): void => {
        onSignal?.(signal);
        closeOnInterrupt();
      },
    ],
  );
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

export function installProcessFailureHandlers<State>(
  app: SytuiApp<State>,
  options: SytuiInterruptOptions | undefined,
  notifyFailure?: (event: SytuiProcessFailureEvent, cause: unknown) => void,
  ownedProcessHooks?: SytuiOwnedProcessHooks,
): () => void {
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return () => undefined;
  }
  const processHooks = ownedProcessHooks ?? requireOwnedProcessHooks(resolveProcessHooks(options));
  const closeOnFailure = createInterruptCloser(() => app.close());
  const listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[] =
    PROCESS_FAILURE_EVENTS.map(
      (event): readonly [SytuiProcessFailureEvent, (cause: unknown) => void] => [
        event,
        (cause: unknown): void => {
          notifyFailure?.(event, cause);
          closeOnFailure();
        },
      ],
    );
  const installed: Array<readonly [SytuiProcessFailureEvent, (cause: unknown) => void]> = [];
  try {
    for (const [event, listener] of listeners) {
      processHooks.onFailure(event, listener);
      installed.push([event, listener]);
    }
  } catch (cause: unknown) {
    let failure: unknown = cause;
    try {
      removeProcessFailureHandlers(processHooks, installed);
    } catch (cleanupCause: unknown) {
      failure = combineInterruptCleanupFailure(failure, cleanupCause);
    }
    throw failure;
  }
  let removed = false;
  return (): void => {
    if (removed) return;
    removeProcessFailureHandlers(processHooks, installed);
    removed = true;
  };
}

export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  lifecycle?: SytuiInteractionLifecycle,
): SytuiInteraction;
export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  onInterrupt?: (signal: SytuiRunSignal) => void,
  lifecycle?: SytuiInteractionLifecycle,
): SytuiInteraction;
export function createSytuiInteractionSurface(
  host: InputInteractionHost,
  onInterruptOrLifecycle?: ((signal: SytuiRunSignal) => void) | SytuiInteractionLifecycle,
  maybeLifecycle?: SytuiInteractionLifecycle,
): SytuiInteraction {
  const onInterrupt =
    typeof onInterruptOrLifecycle === "function" ? onInterruptOrLifecycle : undefined;
  const lifecycle =
    typeof onInterruptOrLifecycle === "function"
      ? (maybeLifecycle ?? createSytuiInteractionLifecycle())
      : (onInterruptOrLifecycle ?? maybeLifecycle ?? createSytuiInteractionLifecycle());
  const enqueue = createInteractionDispatchQueue(lifecycle);
  const notifyInterrupt = (events: readonly InternalInputParserEvent[]): void => {
    const signal = interruptSignal(events);
    if (signal === null) return;
    // Programmatic key dispatch is an input-routing probe, not the terminal
    // read boundary that owns raw Ctrl-C teardown. Signal events still close
    // immediately; terminal parser reads use createReadHandler below.
    if (signal === "interrupt" && !events.some((event) => event.type === "signal")) return;
    onInterrupt?.(signal);
  };
  return Object.freeze({
    get artifacts(): InputInteractionArtifactSnapshot | null {
      return host.artifacts;
    },
    get snapshot(): InputInteractionHost["snapshot"] {
      return host.snapshot;
    },
    dispatch: (event: InternalInputParserEvent): SytuiInteractionDispatchResult => {
      if (lifecycle.isClosing()) return LIFECYCLE_CLOSED_RESULT;
      if (!enqueue.tryBeginSynchronous()) {
        notifyInterrupt([event]);
        return SYNCHRONOUS_DISPATCH_BUSY_RESULT;
      }
      try {
        // Dispatch first so a terminating signal can return its typed receipt
        // before the interrupt closer tears down the host lifecycle.
        const result = host.dispatch(event);
        notifyInterrupt([event]);
        return result;
      } finally {
        enqueue.endSynchronous();
      }
    },
    dispatchAsync: (event: InternalInputParserEvent): Promise<SytuiInteractionDispatchResult> =>
      enqueue.enqueue(
        () => host.dispatchAsync(event),
        () => notifyInterrupt([event]),
      ),
    dispatchBatchAsync: (
      events: readonly InternalInputParserEvent[],
    ): Promise<readonly SytuiInteractionDispatchResult[]> =>
      enqueue.enqueue(
        () => host.dispatchBatchAsync(events),
        () => notifyInterrupt(events),
      ),
  });
}

export function resolveProcessHooks(options: SytuiInterruptOptions | undefined): SytuiProcessHooks {
  return options?.process ?? defaultProcessHooks();
}

export function resolveRunProcessBoundary(
  options: SytuiInterruptOptions | undefined,
): SytuiRunProcessBoundary {
  const configured = options?.process;
  const explicit = configured !== undefined;
  if (options?.enabled === false || options?.signalPolicy === "caller") {
    return Object.freeze({ explicit, owned: null });
  }
  return Object.freeze({
    explicit,
    owned: requireOwnedProcessHooks(configured ?? resolveProcessHooks(undefined)),
  });
}

export function cleanupRunHandlers<Value>(
  outcome: SytuiRunOutcomeState<Value> | null,
  removeSignals: (() => void) | null,
  removeProcessFailures: (() => void) | null,
): SytuiRunOutcomeState<Value> | null {
  return applyRunHandlerCleanup(
    applyRunHandlerCleanup(outcome, removeSignals),
    removeProcessFailures,
  );
}

function applyRunHandlerCleanup<Value>(
  outcome: SytuiRunOutcomeState<Value> | null,
  remove: (() => void) | null,
): SytuiRunOutcomeState<Value> | null {
  if (remove === null) return outcome;
  try {
    remove();
    return outcome;
  } catch (cause: unknown) {
    return outcome?.kind === "rejected"
      ? Object.freeze({
          kind: "rejected",
          cause: combineInterruptCleanupFailure(outcome.cause, cause),
        })
      : Object.freeze({ kind: "rejected", cause });
  }
}

/** Keep the most forceful process signal observed while cleanup is pending. */
export function escalateProcessSignal(
  current: SytuiProcessSignal | null,
  next: SytuiProcessSignal,
): SytuiProcessSignal {
  if (current === null) return next;
  return PROCESS_SIGNAL_PRIORITY[next] > PROCESS_SIGNAL_PRIORITY[current] ? next : current;
}

/** Validate the capabilities that the owned runner must use after cleanup. */
export function requireOwnedProcessHooks(processHooks: SytuiProcessHooks): SytuiOwnedProcessHooks {
  if (isOwnedProcessHooks(processHooks)) return processHooks;
  throw new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "a complete owned process boundary",
    "an incomplete owned process boundary",
    "provide on, removeListener, raise, onFailure, removeFailureListener, and rethrow or use caller-owned signal policy",
  );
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
  interactionLifecycle: SytuiInteractionLifecycle,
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
      await interactionLifecycle.close();
      assertFacadeHealthy(facade);
      return createSytuiRunReceipt(receipt, runSignal());
    },
    close: async (): Promise<NodeHostCloseReport> => {
      const closing = facade.close();
      await interactionLifecycle.close();
      return closing;
    },
    invalidate: (): Promise<NodeHostWriteReceipt | null> => facade.invalidate(),
    whenIdle: (): Promise<void> => facade.whenIdle(),
    dispose: async (): Promise<NodeHostCloseReport> => {
      const closing = facade.close();
      await interactionLifecycle.close();
      return closing;
    },
  });
}

export function createSytuiRunReceipt(
  receipt: TerminalAppRunReceipt,
  signal: SytuiRunSignal | null,
): SytuiRunReceipt {
  const outcome = isTerminatingRunSignal(signal)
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
  const outcome = isTerminatingRunSignal(signal) ? "terminated" : "closed";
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
  interactionLifecycle: SytuiInteractionLifecycle,
): SytuiApp<State> {
  return bindInputBindingLifecycle(
    exposeLifecycle(assembled.app, interaction, keymap, runSignal, interactionLifecycle),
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

function removeProcessFailureHandlers(
  processHooks: SytuiProcessHooks,
  listeners: readonly (readonly [SytuiProcessFailureEvent, (cause: unknown) => void])[],
): void {
  const removeFailureListener = processHooks.removeFailureListener;
  if (removeFailureListener === undefined) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "a process boundary with a failure cleanup hook",
      "missing removeFailureListener",
      "provide paired process failure hooks or use caller-owned policy",
    );
  }
  const failures: unknown[] = [];
  for (const [event, listener] of listeners) {
    try {
      removeFailureListener.call(processHooks, event, listener);
    } catch (cause: unknown) {
      failures.push(cause);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures.slice(0, MAX_INTERRUPT_CLEANUP_FAILURES),
      "SyTUI process failure handler cleanup failed",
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
    supportedSignals: processSupportedSignals(process.platform),
    raise: (signal): void => {
      process.kill(process.pid, signal);
    },
    onFailure: (event, listener): unknown => process.on(event, listener),
    removeFailureListener: (event, listener): unknown => process.removeListener(event, listener),
    rethrow: (cause): void => {
      queueMicrotask(() => {
        throw cause;
      });
    },
  };
}

function isOwnedProcessHooks(value: SytuiProcessHooks): value is SytuiOwnedProcessHooks {
  try {
    return (
      typeof value.on === "function" &&
      typeof value.removeListener === "function" &&
      typeof value.raise === "function" &&
      typeof value.onFailure === "function" &&
      typeof value.removeFailureListener === "function" &&
      typeof value.rethrow === "function"
    );
  } catch {
    return false;
  }
}

function processSignals(processHooks: SytuiProcessHooks): readonly SytuiProcessSignal[] {
  const supported = processHooks.supportedSignals;
  if (supported === undefined) return processSupportedSignals(process.platform);
  const supportedSet = new Set<SytuiProcessSignal>(supported);
  const candidates = processSupportedSignals(process.platform);
  return Object.freeze(candidates.filter((signal) => supportedSet.has(signal)));
}

function processSupportedSignals(platform: string): readonly SytuiProcessSignal[] {
  return platform === "win32" ? WINDOWS_PROCESS_SIGNALS : POSIX_PROCESS_SIGNALS;
}
