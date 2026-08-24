import type {
  ClipboardCapability,
  ClipboardOperationOptions,
  ClipboardReadReceipt,
  ClipboardResult,
  ClipboardWriteReceipt,
} from "@sytui/controllers";
import { SytuiAppError as SytuiAppErrorClass, type SytuiAppError } from "./errors.ts";
import { isWellFormedUtf16 } from "./input-text-utils.ts";
import type { SytuiInputKeyEvent } from "./public-types.ts";
import type { SytuiInputBinding, SytuiTextInputController } from "./input-binding.ts";

/** Result of a synchronous application-owned clipboard write. */
export type SytuiInputClipboardWriter = (text: string) => boolean | undefined;

/** The async capability accepted by a public input binding. */
export type SytuiInputClipboardCapability = Partial<
  Pick<ClipboardCapability, "readText" | "writeText">
> &
  Readonly<{
    /** The route identity used by route-scoped host adapters, when known. */
    readonly route?: ClipboardCapability["route"];
  }>;

/** Result returned by a public clipboard capability operation. */
export type SytuiInputClipboardResult<Value> = ClipboardResult<Value>;

export type SytuiInputClipboardReadReceipt = ClipboardReadReceipt;
export type SytuiInputClipboardWriteReceipt = ClipboardWriteReceipt;
export type SytuiInputClipboardOperationOptions = ClipboardOperationOptions;

/** Optional clipboard integration for a bound text input. */
export interface SytuiInputClipboard {
  readonly copy?: SytuiInputClipboardWriter;
  readonly cut?: SytuiInputClipboardWriter;
  /** Async route-aware capability used for copy, cut, and Ctrl-V paste. */
  readonly capability?: SytuiInputClipboardCapability;
  /** Defaults applied to every capability operation from this binding. */
  readonly options?: SytuiInputClipboardOperationOptions;
}

type ControllerInputModifier = "alt" | "control" | "meta" | "shift";

type SytuiControllerInput = Readonly<{
  readonly kind: "command";
  readonly commandId: string;
  readonly text?: string;
}>;

interface SytuiControllerError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted?: true;
}

interface SytuiControllerDispatchResult {
  readonly ok: boolean;
  readonly error?: SytuiControllerError;
}

export interface PendingClipboardOperation {
  readonly binding: SytuiInputBinding;
  readonly routeGeneration: string;
  readonly revision: bigint | null;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
  readonly wasFocused: boolean;
  readonly controller: AbortController;
}

export interface ClipboardBindingLifecycle {
  readonly hasAsyncCapability: boolean;
  synchronize(routeGeneration: string, focused: SytuiInputBinding | undefined): void;
  begin(binding: SytuiInputBinding, routeGeneration: string): PendingClipboardOperation | null;
  finish(operation: PendingClipboardOperation): void;
  isCurrent(operation: PendingClipboardOperation): boolean;
  dispose(): void;
}

const MAX_CLIPBOARD_CLEANUP_FAILURES = 16;
const CLIPBOARD_CLEANUP_FAILURE_MESSAGE = "SyTUI clipboard binding cleanup failed";
const CLIPBOARD_LIFECYCLES = new WeakMap<object, ClipboardBindingLifecycle>();
const CLIPBOARD_SIGNAL_CLEANUPS = new WeakMap<object, () => void>();

export function dispatchClipboardKey(
  binding: SytuiInputBinding,
  event: SytuiInputKeyEvent,
): boolean | undefined {
  const operation = clipboardOperation(event);
  if (operation === undefined || operation === "paste") return undefined;
  const clipboard = binding.clipboard;
  if (clipboard === undefined) return undefined;

  if (operation === "copy") {
    const writer = clipboard.copy;
    const copy = binding.controller.copy;
    if (writer === undefined || copy === undefined) return undefined;
    const result = copy.call(binding.controller);
    if (!result.ok) {
      const received = `${result.error.code}: ${result.error.received.join(", ")}`;
      throw clipboardInputFailure(
        "a copy-capable text input controller",
        received,
        result.error.remedy,
      );
    }
    if (!isBoundedClipboardText(result.value)) {
      throw clipboardInputFailure(
        "clipboard text within the text input limit",
        "unbounded or malformed text",
        "return well-formed UTF-16 text no longer than 65536 code units",
      );
    }
    if (result.value.length === 0) return true;
    return writer(result.value) === true;
  }

  const writer = clipboard.cut;
  const cut = binding.controller.cut;
  if (writer === undefined || cut === undefined) return undefined;
  let writerCalled = false;
  let accepted = false;
  const result = cut.call(binding.controller, (text) => {
    writerCalled = true;
    if (!isBoundedClipboardText(text)) return false;
    accepted = writer(text) === true;
    return accepted;
  });
  if (!result.ok) {
    const received = `${result.error.code}: ${result.error.received.join(", ")}`;
    throw clipboardInputFailure(
      "a cut-capable text input controller",
      received,
      result.error.remedy,
    );
  }
  return writerCalled ? accepted : true;
}

export async function dispatchClipboardKeyAsync(
  binding: SytuiInputBinding,
  event: SytuiInputKeyEvent,
  lifecycle: ClipboardBindingLifecycle,
): Promise<boolean | undefined> {
  const operation = clipboardOperation(event);
  if (operation === undefined) return undefined;
  const clipboard = binding.clipboard;
  const capability = clipboard?.capability;
  if (capability === undefined) return dispatchClipboardKey(binding, event);
  if (clipboard === undefined) return undefined;
  const readText = capability.readText;
  const writeText = capability.writeText;
  if (
    (operation === "paste" && readText === undefined) ||
    (operation !== "paste" && writeText === undefined)
  ) {
    return dispatchClipboardKey(binding, event);
  }
  const pending = lifecycle.begin(binding, event.routeGeneration);
  if (pending === null) return true;
  try {
    const options = clipboardOperationOptions(
      clipboard,
      capability,
      event.routeGeneration,
      pending,
    );
    if (options === null) return true;
    if (operation === "paste") {
      if (readText === undefined) return dispatchClipboardKey(binding, event);
      const read = await readText.call(capability, options);
      if (!read.ok) return clipboardOperationFailure(read.error.code, read.error.remedy);
      if (pending.controller.signal.aborted || !lifecycle.isCurrent(pending)) return true;
      return dispatchInputController(binding.controller, {
        kind: "command",
        commandId: "input.paste",
        text: read.value.text,
      });
    }
    const copied = binding.controller.copy;
    if (copied === undefined) return undefined;
    const copiedResult = copied.call(binding.controller);
    if (!copiedResult.ok) return controllerClipboardFailure(copiedResult.error);
    if (!isBoundedClipboardText(copiedResult.value)) {
      throw clipboardInputFailure(
        "clipboard text within the text input limit",
        "unbounded or malformed text",
        "return well-formed UTF-16 text no longer than 65536 code units",
      );
    }
    if (copiedResult.value.length === 0) return true;
    if (writeText === undefined) return dispatchClipboardKey(binding, event);
    const written = await writeText.call(capability, copiedResult.value, options);
    if (!written.ok) return clipboardOperationFailure(written.error.code, written.error.remedy);
    if (pending.controller.signal.aborted || !lifecycle.isCurrent(pending)) return true;
    if (operation === "copy") return true;
    const cut = binding.controller.cut;
    if (cut === undefined) return undefined;
    const cutResult = cut.call(binding.controller, () => true);
    if (!cutResult.ok) return controllerClipboardFailure(cutResult.error);
    return true;
  } finally {
    lifecycle.finish(pending);
  }
}

function clipboardOperation(event: SytuiInputKeyEvent): "copy" | "cut" | "paste" | undefined {
  if (event.eventType === "release" || (event.text !== undefined && event.text.length > 0)) {
    return undefined;
  }
  const modifiers = event.modifiers.map((modifier) =>
    modifier === "ctrl" ? ("control" as const) : modifier,
  );
  const hasControl = modifiers.includes("control");
  const hasMeta = modifiers.includes("meta");
  if (
    modifiers.includes("shift") ||
    modifiers.includes("alt") ||
    hasControl === hasMeta ||
    new Set<ControllerInputModifier>(modifiers).size !== modifiers.length
  ) {
    return undefined;
  }
  const key = (event.baseLayoutKey ?? event.shiftedKey ?? event.key).toLowerCase();
  if (key === "c") return "copy";
  if (key === "x") return "cut";
  if (key === "v") return "paste";
  return undefined;
}

function isBoundedClipboardText(value: string): boolean {
  return value.length <= 65_536 && isWellFormedUtf16(value);
}

function clipboardOperationOptions(
  clipboard: SytuiInputClipboard,
  capability: SytuiInputClipboardCapability,
  routeGeneration: string,
  pending: PendingClipboardOperation,
): ClipboardOperationOptions | null {
  const defaults = clipboard.options;
  const configuredRoute = defaults?.route ?? capability.route ?? undefined;
  if (configuredRoute !== undefined && configuredRoute !== null) {
    if (configuredRoute.routeGeneration !== routeGeneration) return null;
  }
  const signal = compositeClipboardSignal(pending, defaults?.signal);
  return Object.freeze({
    ...defaults,
    ...(configuredRoute === undefined || configuredRoute === null
      ? {}
      : { route: configuredRoute }),
    signal,
    userGesture: true,
  });
}

function compositeClipboardSignal(
  pending: PendingClipboardOperation,
  external: AbortSignal | undefined,
): AbortSignal {
  if (external === undefined) return pending.controller.signal;
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const removePending = (): void => pending.controller.signal.removeEventListener("abort", abort);
  const removeExternal = (): void => external.removeEventListener("abort", abort);
  pending.controller.signal.addEventListener("abort", abort, { once: true });
  external.addEventListener("abort", abort, { once: true });
  if (pending.controller.signal.aborted || external.aborted) controller.abort();
  CLIPBOARD_SIGNAL_CLEANUPS.set(pending, () => {
    removePending();
    removeExternal();
  });
  return controller.signal;
}

function controllerClipboardFailure(error: SytuiControllerError): never {
  const received = `${error.code}: ${error.received.join(", ")}`;
  throw clipboardInputFailure("a usable text input controller", received, error.remedy);
}

function clipboardOperationFailure(code: string, remedy: string): never {
  throw clipboardInputFailure("an accepted clipboard operation", `clipboard:${code}`, remedy);
}

export function createClipboardBindingLifecycle(
  getInputBindings: () => readonly SytuiInputBinding[],
): ClipboardBindingLifecycle {
  const pending = new Map<SytuiTextInputController, PendingClipboardOperation>();
  const unsubscribe = new Map<SytuiTextInputController, () => void>();
  let currentRouteGeneration: string | null = null;
  let currentFocused: SytuiInputBinding | undefined;
  let disposed = false;
  const ensureSubscriptions = (): void => {
    for (const binding of getInputBindings()) {
      if (binding.clipboard?.capability === undefined || unsubscribe.has(binding.controller)) {
        continue;
      }
      const listener = (): void => {
        if (binding.controller.snapshot.focused) return;
        pending.get(binding.controller)?.controller.abort();
      };
      const remove = binding.controller.subscribe?.(listener);
      if (remove !== undefined) unsubscribe.set(binding.controller, remove);
    }
  };
  const lifecycle: ClipboardBindingLifecycle = {
    get hasAsyncCapability(): boolean {
      ensureSubscriptions();
      return getInputBindings().some((binding) => binding.clipboard?.capability !== undefined);
    },
    synchronize: (routeGeneration, focused) => {
      if (disposed) return;
      ensureSubscriptions();
      const routeChanged =
        currentRouteGeneration !== null && currentRouteGeneration !== routeGeneration;
      currentRouteGeneration = routeGeneration;
      currentFocused = focused;
      for (const operation of pending.values()) {
        if (
          routeChanged ||
          operation.routeGeneration !== routeGeneration ||
          !sameInputBinding(operation.binding, focused)
        ) {
          operation.controller.abort();
        }
      }
    },
    begin: (binding, routeGeneration) => {
      if (disposed || binding.clipboard?.capability === undefined) return null;
      ensureSubscriptions();
      pending.get(binding.controller)?.controller.abort();
      const snapshot = binding.controller.snapshot;
      const operation: PendingClipboardOperation = {
        binding,
        routeGeneration,
        revision: typeof snapshot.revision === "bigint" ? snapshot.revision : null,
        selectionStart:
          typeof snapshot.selectionStart === "number" ? snapshot.selectionStart : null,
        selectionEnd: typeof snapshot.selectionEnd === "number" ? snapshot.selectionEnd : null,
        wasFocused: snapshot.focused,
        controller: new AbortController(),
      };
      pending.set(binding.controller, operation);
      return operation;
    },
    finish: (operation) => {
      if (pending.get(operation.binding.controller) === operation) {
        pending.delete(operation.binding.controller);
      }
      CLIPBOARD_SIGNAL_CLEANUPS.get(operation)?.();
      CLIPBOARD_SIGNAL_CLEANUPS.delete(operation);
    },
    isCurrent: (operation) => {
      if (disposed || operation.controller.signal.aborted) return false;
      if (pending.get(operation.binding.controller) !== operation) return false;
      if (currentRouteGeneration !== operation.routeGeneration) return false;
      if (!sameInputBinding(currentFocused, operation.binding)) return false;
      const snapshot = operation.binding.controller.snapshot;
      if (operation.revision !== null && snapshot.revision !== operation.revision) return false;
      if (
        operation.selectionStart !== null &&
        snapshot.selectionStart !== operation.selectionStart
      ) {
        return false;
      }
      if (operation.selectionEnd !== null && snapshot.selectionEnd !== operation.selectionEnd) {
        return false;
      }
      return !operation.wasFocused || snapshot.focused;
    },
    dispose: () => {
      const failures: unknown[] = [];
      if (!disposed) {
        disposed = true;
        for (const operation of pending.values()) {
          try {
            operation.controller.abort();
          } catch (cause: unknown) {
            if (failures.length < MAX_CLIPBOARD_CLEANUP_FAILURES) failures.push(cause);
          }
        }
        pending.clear();
        currentFocused = undefined;
        currentRouteGeneration = null;
      }
      for (const [controller, remove] of unsubscribe) {
        try {
          remove();
          unsubscribe.delete(controller);
        } catch (cause: unknown) {
          if (failures.length < MAX_CLIPBOARD_CLEANUP_FAILURES) failures.push(cause);
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, CLIPBOARD_CLEANUP_FAILURE_MESSAGE);
      }
    },
  };
  return lifecycle;
}

export function registerClipboardBindingLifecycle(
  interactionOptions: object,
  lifecycle: ClipboardBindingLifecycle,
): void {
  if (lifecycle.hasAsyncCapability) CLIPBOARD_LIFECYCLES.set(interactionOptions, lifecycle);
}

function sameInputBinding(
  left: SytuiInputBinding | undefined,
  right: SytuiInputBinding | undefined,
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.nodeId === right.nodeId &&
    left.controller === right.controller
  );
}

export function cleanupInputBindingOperations(interactionOptions: object | undefined): void {
  if (interactionOptions === undefined) return;
  CLIPBOARD_LIFECYCLES.get(interactionOptions)?.dispose();
}

function dispatchInputController(
  controller: SytuiTextInputController,
  input: SytuiControllerInput,
): boolean {
  const result = controller.dispatch(input) as SytuiControllerDispatchResult;
  if (!result.ok) {
    const error = result.error;
    if (error === undefined) {
      throw clipboardInputFailure(
        "a bounded text input controller dispatch",
        "missing controller error",
        "return a complete controller result",
      );
    }
    throw clipboardInputFailure(
      "a bounded text input controller dispatch",
      `${error.code}: ${error.received.join(", ")}`,
      error.remedy,
    );
  }
  return true;
}

function clipboardInputFailure(expected: string, received: string, remedy: string): SytuiAppError {
  return new SytuiAppErrorClass({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}`,
  });
}
