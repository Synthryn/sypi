import {
  MAX_CLIPBOARD_BYTES,
  type ClipboardCapability,
  type ClipboardErrorCode,
  type ClipboardOperationOptions,
  type ClipboardReadReceipt,
  type ClipboardRoute,
  type ClipboardResult,
  type ClipboardWriteReceipt,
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
const MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH = 65_536;
const MAX_PUBLIC_CLIPBOARD_ERROR_TEXT_LENGTH = 256;
const MAX_PUBLIC_CLIPBOARD_ERROR_ITEMS = 16;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const CLIPBOARD_ROUTE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/u;
const CLIPBOARD_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  "clipboard-unavailable",
  "clipboard-invalid-input",
  "clipboard-limit-exceeded",
  "clipboard-adapter-failed",
  "clipboard-rejected",
  "clipboard-permission-denied",
  "clipboard-cancelled",
  "clipboard-timeout",
  "clipboard-route-stale",
]);
const CLIPBOARD_LIFECYCLES = new WeakMap<object, ClipboardBindingLifecycle>();
const CLIPBOARD_SIGNAL_CLEANUPS = new WeakMap<object, () => void>();

type PublicClipboardReadMethod = (options: ClipboardOperationOptions) => unknown;
type PublicClipboardWriteMethod = (text: string, options: ClipboardOperationOptions) => unknown;

interface ValidatedClipboardCapability {
  readonly owner: object;
  readonly readText?: PublicClipboardReadMethod;
  readonly writeText?: PublicClipboardWriteMethod;
  readonly route?: ClipboardRoute;
}

type ValidatedClipboardResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{
      readonly ok: false;
      readonly error: { readonly code: ClipboardErrorCode; readonly remedy: string };
    }>;

const MISSING_PUBLIC_CLIPBOARD_FIELD = Symbol("missing public clipboard field");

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
  const rawCapability = clipboard?.capability;
  if (rawCapability === undefined) return dispatchClipboardKey(binding, event);
  if (clipboard === undefined) return undefined;
  const capability = validatePublicClipboardCapability(rawCapability);
  if (capability === null) throw malformedClipboardCapabilityFailure();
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
      const read = await invokeClipboardRead(capability, readText, options);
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
    const written = await invokeClipboardWrite(capability, writeText, copiedResult.value, options);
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
  return value.length <= MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH && isWellFormedUtf16(value);
}

function validatePublicClipboardCapability(value: unknown): ValidatedClipboardCapability | null {
  if (!isObjectLike(value)) return null;
  try {
    const candidate = value as {
      readonly readText?: unknown;
      readonly writeText?: unknown;
      readonly route?: unknown;
    };
    const readText = candidate.readText;
    const writeText = candidate.writeText;
    if (readText !== undefined && !isPublicClipboardReadMethod(readText)) return null;
    if (writeText !== undefined && !isPublicClipboardWriteMethod(writeText)) return null;
    const routeValue = candidate.route;
    if (routeValue === undefined || routeValue === null) {
      return {
        owner: value,
        ...(readText === undefined ? {} : { readText }),
        ...(writeText === undefined ? {} : { writeText }),
      };
    }
    const route = normalizePublicClipboardRoute(routeValue);
    if (route === null) return null;
    return {
      owner: value,
      ...(readText === undefined ? {} : { readText }),
      ...(writeText === undefined ? {} : { writeText }),
      route,
    };
  } catch {
    return null;
  }
}

function isPublicClipboardReadMethod(value: unknown): value is PublicClipboardReadMethod {
  return typeof value === "function";
}

function isPublicClipboardWriteMethod(value: unknown): value is PublicClipboardWriteMethod {
  return typeof value === "function";
}

async function invokeClipboardRead(
  capability: ValidatedClipboardCapability,
  method: PublicClipboardReadMethod,
  options: ClipboardOperationOptions,
): Promise<ValidatedClipboardResult<ClipboardReadReceipt>> {
  let result: unknown;
  try {
    result = await method.call(capability.owner, options);
  } catch {
    throw clipboardInputFailure(
      "a non-throwing clipboard read capability",
      "clipboard read capability threw",
      "return a typed clipboard read result",
    );
  }
  const validated = validateClipboardResult(result, "read-text", validateClipboardReadReceipt);
  if (validated === null) throw malformedClipboardReceiptFailure("read-text");
  return validated;
}

async function invokeClipboardWrite(
  capability: ValidatedClipboardCapability,
  method: PublicClipboardWriteMethod,
  text: string,
  options: ClipboardOperationOptions,
): Promise<ValidatedClipboardResult<ClipboardWriteReceipt>> {
  let result: unknown;
  try {
    result = await method.call(capability.owner, text, options);
  } catch {
    throw clipboardInputFailure(
      "a non-throwing clipboard write capability",
      "clipboard write capability threw",
      "return a typed clipboard write result",
    );
  }
  const validated = validateClipboardResult(result, "write-text", (receipt) =>
    validateClipboardWriteReceipt(receipt, text),
  );
  if (validated === null) throw malformedClipboardReceiptFailure("write-text");
  return validated;
}

function validateClipboardResult<Value>(
  value: unknown,
  operation: "read-text" | "write-text",
  validateReceipt: (value: unknown) => Value | null,
): ValidatedClipboardResult<Value> | null {
  if (!isObjectLike(value)) return null;
  try {
    const ok = readPublicDataField(value, "ok");
    if (ok === true) {
      const receipt = readPublicDataField(value, "value");
      if (receipt === MISSING_PUBLIC_CLIPBOARD_FIELD) return null;
      const validatedReceipt = validateReceipt(receipt);
      return validatedReceipt === null
        ? null
        : Object.freeze({ ok: true as const, value: validatedReceipt });
    }
    if (ok !== false) return null;
    const error = readPublicDataField(value, "error");
    if (error === MISSING_PUBLIC_CLIPBOARD_FIELD) return null;
    const validatedError = validateClipboardError(error, operation);
    return validatedError === null
      ? null
      : Object.freeze({ ok: false as const, error: validatedError });
  } catch {
    return null;
  }
}

function validateClipboardReadReceipt(value: unknown): ClipboardReadReceipt | null {
  if (!isObjectLike(value)) return null;
  const operation = readPublicDataField(value, "operation");
  const status = readPublicDataField(value, "status");
  const text = readPublicDataField(value, "text");
  const bytes = readPublicDataField(value, "bytes");
  const removedControls = readPublicDataField(value, "removedControls");
  const metrics = isSafeClipboardText(text) ? clipboardTextMetrics(text) : null;
  if (
    operation !== "read-text" ||
    status !== "accepted" ||
    !isSafeClipboardText(text) ||
    metrics === null ||
    !isBoundedClipboardCount(bytes, MAX_CLIPBOARD_BYTES) ||
    bytes !== metrics.bytes ||
    !isBoundedClipboardCount(removedControls, MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH)
  ) {
    return null;
  }
  return Object.freeze({
    operation,
    status,
    text,
    bytes,
    removedControls,
  });
}

function validateClipboardWriteReceipt(value: unknown, text: string): ClipboardWriteReceipt | null {
  if (!isObjectLike(value)) return null;
  const operation = readPublicDataField(value, "operation");
  const status = readPublicDataField(value, "status");
  const bytes = readPublicDataField(value, "bytes");
  const removedControls = readPublicDataField(value, "removedControls");
  const metrics = clipboardTextMetrics(text);
  if (
    operation !== "write-text" ||
    status !== "accepted" ||
    !isBoundedClipboardCount(bytes, MAX_CLIPBOARD_BYTES) ||
    bytes !== metrics.bytes ||
    !isBoundedClipboardCount(removedControls, MAX_PUBLIC_CLIPBOARD_TEXT_LENGTH) ||
    removedControls !== metrics.removedControls
  ) {
    return null;
  }
  return Object.freeze({
    operation,
    status,
    bytes,
    removedControls,
  });
}

function validateClipboardError(
  value: unknown,
  operation: "read-text" | "write-text",
): { readonly code: ClipboardErrorCode; readonly remedy: string } | null {
  if (!isObjectLike(value)) return null;
  const code = readPublicDataField(value, "code");
  const operationName = readPublicDataField(value, "operation");
  const expected = readPublicDataField(value, "expected");
  const received = readPublicDataField(value, "received");
  const remedy = readPublicDataField(value, "remedy");
  const redacted = readPublicDataField(value, "redacted");
  if (
    !isClipboardErrorCode(code) ||
    operationName !== `clipboard.${operation}` ||
    !isSafeClipboardStringArray(expected) ||
    !isSafeClipboardStringArray(received) ||
    !isSafeClipboardBoundaryText(remedy) ||
    redacted !== true
  ) {
    return null;
  }
  return Object.freeze({ code, remedy });
}

function isClipboardErrorCode(value: unknown): value is ClipboardErrorCode {
  return typeof value === "string" && CLIPBOARD_ERROR_CODES.has(value);
}

function isSafeClipboardText(value: unknown): value is string {
  return (
    typeof value === "string" && isBoundedClipboardText(value) && !hasUnsafeClipboardControl(value)
  );
}

function isSafeClipboardBoundaryText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_PUBLIC_CLIPBOARD_ERROR_TEXT_LENGTH &&
    isWellFormedUtf16(value) &&
    !hasUnsafeClipboardControl(value)
  );
}

function isSafeClipboardStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_PUBLIC_CLIPBOARD_ERROR_ITEMS) return false;
  return value.every((entry) => isSafeClipboardBoundaryText(entry));
}

function isBoundedClipboardCount(value: unknown, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

function clipboardTextMetrics(text: string): Readonly<{
  readonly bytes: number;
  readonly removedControls: number;
}> {
  let bytes = 0;
  let removedControls = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    if (isUnsafeClipboardControl(codePoint)) {
      removedControls += 1;
    } else {
      bytes += utf8ByteWidth(codePoint);
    }
    index += width;
  }
  return { bytes, removedControls };
}

function utf8ByteWidth(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

function hasUnsafeClipboardControl(value: string): boolean {
  for (let index = 0; index < value.length;) {
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) return true;
    if (isUnsafeClipboardControl(codePoint)) return true;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return false;
}

function isUnsafeClipboardControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return false;
  return codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

function isObjectLike(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPublicDataField(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    return MISSING_PUBLIC_CLIPBOARD_FIELD;
  }
  return descriptor.value;
}

function normalizePublicClipboardRoute(value: unknown): ClipboardRoute | null {
  if (!isObjectLike(value)) return null;
  const routeId = readPublicDataField(value, "routeId");
  const routeGeneration = readPublicDataField(value, "routeGeneration");
  if (
    typeof routeId !== "string" ||
    !CLIPBOARD_ROUTE_ID_PATTERN.test(routeId) ||
    typeof routeGeneration !== "string" ||
    !/^(?:0|[1-9][0-9]*)$/u.test(routeGeneration) ||
    routeGeneration.length > 20
  ) {
    return null;
  }
  try {
    if (BigInt(routeGeneration) > UINT64_MAX) return null;
  } catch {
    return null;
  }
  return Object.freeze({ routeId, routeGeneration });
}

function malformedClipboardCapabilityFailure(): SytuiAppError {
  return clipboardInputFailure(
    "a structurally valid clipboard capability",
    "malformed clipboard capability",
    "provide callable readText/writeText methods and a valid route",
  );
}

function malformedClipboardReceiptFailure(operation: "read-text" | "write-text"): SytuiAppError {
  return clipboardInputFailure(
    "a validated clipboard receipt",
    `malformed clipboard ${operation} receipt`,
    "return a redacted bounded clipboard result",
  );
}

function clipboardOperationOptions(
  clipboard: SytuiInputClipboard,
  capability: ValidatedClipboardCapability,
  routeGeneration: string,
  pending: PendingClipboardOperation,
): ClipboardOperationOptions | null {
  let defaults: SytuiInputClipboardOperationOptions | undefined;
  try {
    defaults = clipboard.options;
  } catch {
    throw malformedClipboardCapabilityFailure();
  }
  if (defaults !== undefined && defaults !== null && !isObjectLike(defaults)) {
    throw malformedClipboardCapabilityFailure();
  }
  const configuredRouteValue = defaults?.route ?? capability.route ?? undefined;
  const configuredRoute =
    configuredRouteValue === undefined || configuredRouteValue === null
      ? undefined
      : normalizePublicClipboardRoute(configuredRouteValue);
  if (configuredRouteValue !== undefined && configuredRouteValue !== null) {
    if (configuredRoute === undefined || configuredRoute === null) {
      throw malformedClipboardCapabilityFailure();
    }
    if (configuredRoute.routeGeneration !== routeGeneration) return null;
  }
  const externalSignal = defaults?.signal;
  if (externalSignal !== undefined && !isAbortSignal(externalSignal)) {
    throw malformedClipboardCapabilityFailure();
  }
  const signal = compositeClipboardSignal(pending, externalSignal);
  return Object.freeze({
    ...defaults,
    ...(configuredRoute === undefined || configuredRoute === null
      ? {}
      : { route: configuredRoute }),
    signal,
    userGesture: true,
  });
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (!isObjectLike(value)) return false;
  try {
    const candidate = value as {
      readonly aborted?: unknown;
      readonly addEventListener?: unknown;
      readonly removeEventListener?: unknown;
    };
    return (
      typeof candidate.aborted === "boolean" &&
      typeof candidate.addEventListener === "function" &&
      typeof candidate.removeEventListener === "function"
    );
  } catch {
    return false;
  }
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
