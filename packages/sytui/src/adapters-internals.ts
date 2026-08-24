import { SytuiAppError, isSytuiError, type SytuiError } from "./errors.ts";
import type {
  SytuiAdapterResult,
  SytuiAuthAction,
  SytuiAuthActionDecision,
  SytuiAuthActionHandler,
  SytuiAuthActionReceipt,
  SytuiAuthDispatchOptions,
  SytuiAuthPrincipal,
  SytuiAuthSnapshot,
  SytuiExternalEditorCompletion,
  SytuiExternalEditorHandoffOptions,
  SytuiExternalEditorReceipt,
  SytuiExternalEditorRequest,
  SytuiSettingsCodec,
} from "./adapters.ts";

export const MAX_ADAPTER_ID_LENGTH = 128;
export const MAX_ADAPTER_LABEL_LENGTH = 256;
export const MAX_EDITOR_CONTENT_BYTES = 4 * 1024 * 1024;
export const DEFAULT_EDITOR_CONTENT_BYTES = 1024 * 1024;
export const DEFAULT_EDITOR_TIMEOUT_MS = 120_000;
export const MAX_EDITOR_TIMEOUT_MS = 300_000;
export const MAX_SETTINGS_DEPTH = 32;
export const MAX_SETTINGS_NODES = 8_192;
export type EditorAbortReason = "cancelled" | "disposed" | "timeout";

export interface ActiveEditorHandoff {
  readonly abortReason: { value: EditorAbortReason | null };
  readonly completion: Promise<
    | { readonly ok: true; readonly completion: SytuiExternalEditorCompletion }
    | { readonly ok: false; readonly cause: unknown }
  >;
  readonly controller: AbortController;
}

export interface AuthDispatchRuntime {
  readonly action: unknown;
  readonly dispatchOptions: unknown;
  readonly getSnapshot: () => SytuiAuthSnapshot;
  readonly handler: SytuiAuthActionHandler | undefined;
  readonly isDisposed: () => boolean;
  readonly lifecycleSignal: AbortSignal;
  readonly setSnapshot: (snapshot: SytuiAuthSnapshot) => SytuiAdapterResult<SytuiAuthSnapshot>;
}

export function createAuthLifecycle(signal: AbortSignal | undefined): {
  readonly controller: AbortController;
  readonly detach: () => void;
} {
  const controller = new AbortController();
  if (signal === undefined) return { controller, detach: () => undefined };
  if (!isAbortSignal(signal)) {
    throw new SytuiAppError({
      code: "SYTUI_AUTH_SIGNAL_INVALID",
      message: "sytui auth adapter signal is invalid",
      remedy: "provide a standard AbortSignal or omit the signal",
    });
  }
  if (signal.aborted) {
    controller.abort();
    return { controller, detach: () => undefined };
  }
  const abort = (): void => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  return {
    controller,
    detach: () => signal.removeEventListener("abort", abort),
  };
}

export async function runAuthDispatch(
  runtime: AuthDispatchRuntime,
): Promise<SytuiAdapterResult<SytuiAuthActionReceipt>> {
  const checkedAction = readAuthAction(runtime.action);
  if (!checkedAction.ok) return checkedAction;
  const checkedOptions = readAuthDispatchOptions(runtime.dispatchOptions);
  if (!checkedOptions.ok) return checkedOptions;
  if (runtime.isDisposed()) return authAdapterClosed();
  if (runtime.handler === undefined) {
    return adapterFailure(
      "SYTUI_AUTH_HANDLER_UNAVAILABLE",
      "sytui auth action has no application handler",
      "provide onAction or handle the action outside the adapter",
    );
  }
  const snapshot = runtime.getSnapshot();
  const expectedRevision = checkedOptions.value.expectedRevision;
  if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
    return adapterFailure(
      "SYTUI_AUTH_REVISION_CONFLICT",
      "sytui auth action revision is stale",
      "read the current auth snapshot and retry with its revision",
    );
  }
  const actionController = new AbortController();
  const detachSignals: Array<() => void> = [];
  const linkedSignals = [
    runtime.lifecycleSignal,
    ...(checkedOptions.value.signal === undefined ? [] : [checkedOptions.value.signal]),
  ];
  for (const signal of linkedSignals) {
    if (signal.aborted) actionController.abort();
    else {
      const abort = (): void => actionController.abort();
      signal.addEventListener("abort", abort, { once: true });
      detachSignals.push(() => signal.removeEventListener("abort", abort));
    }
  }
  const startedRevision = snapshot.revision;
  try {
    if (actionController.signal.aborted) {
      return runtime.isDisposed()
        ? authAdapterClosed()
        : authCancelled(checkedAction.value, runtime.getSnapshot().revision);
    }
    let decision: SytuiAuthActionDecision;
    try {
      decision = await runtime.handler(checkedAction.value, snapshot, {
        signal: actionController.signal,
      });
    } catch (cause: unknown) {
      if (actionController.signal.aborted && !runtime.isDisposed()) {
        return authCancelled(checkedAction.value, runtime.getSnapshot().revision);
      }
      return adapterFailure(
        "SYTUI_AUTH_ACTION_FAILED",
        "sytui auth action failed",
        "repair the application auth handler and retry",
        cause,
      );
    }
    if (runtime.isDisposed()) return authAdapterClosed();
    const current = runtime.getSnapshot();
    if (actionController.signal.aborted) {
      return authCancelled(checkedAction.value, current.revision);
    }
    if (current.revision !== startedRevision) {
      return adapterFailure(
        "SYTUI_AUTH_REVISION_CONFLICT",
        "sytui auth state changed during the action",
        "retry the action against the latest auth snapshot",
      );
    }
    const checkedDecision = readAuthDecision(decision);
    if (!checkedDecision.ok) return checkedDecision;
    if (checkedDecision.value.snapshot !== undefined) {
      const updated = runtime.setSnapshot(checkedDecision.value.snapshot);
      if (!updated.ok) return updated;
    }
    return success(
      Object.freeze({
        action: checkedAction.value,
        error:
          checkedDecision.value.error === undefined && checkedDecision.value.outcome !== "rejected"
            ? null
            : toPublicError(
                "SYTUI_AUTH_ACTION_REJECTED",
                "sytui auth action was rejected",
                "inspect the application auth state before retrying",
                checkedDecision.value.error,
              ),
        outcome: checkedDecision.value.outcome,
        revision: runtime.getSnapshot().revision,
      }),
    );
  } finally {
    for (const detach of detachSignals) detach();
  }
}

export function readAuthDispatchOptions(
  value: unknown,
): SytuiAdapterResult<SytuiAuthDispatchOptions> {
  if (!isRecord(value)) return malformed("auth dispatch options");
  const signal = value.signal;
  if (signal !== undefined && !isAbortSignal(signal)) return malformed("auth dispatch signal");
  const expectedRevision = value.expectedRevision;
  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== "number" ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0)
  ) {
    return malformed("auth expected revision");
  }
  return success(
    Object.freeze({
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
      ...(signal === undefined ? {} : { signal }),
    }),
  );
}

export function authAdapterClosed<Value = never>(): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_AUTH_ADAPTER_CLOSED",
    "sytui auth adapter is closed",
    "create a fresh auth adapter before dispatching another action",
  );
}

export function authCancelled(
  action: SytuiAuthAction,
  revision: number,
): SytuiAdapterResult<SytuiAuthActionReceipt> {
  return success(
    Object.freeze({
      action,
      error: null,
      outcome: "cancelled" as const,
      revision,
    }),
  );
}

export function sameAuthSnapshot(left: SytuiAuthSnapshot, right: SytuiAuthSnapshot): boolean {
  return (
    left.status === right.status &&
    left.revision === right.revision &&
    sameAuthPrincipal(left.principal, right.principal) &&
    samePublicError(left.error, right.error)
  );
}

export function sameAuthPrincipal(
  left: SytuiAuthPrincipal | null,
  right: SytuiAuthPrincipal | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.id === right.id &&
      left.label === right.label &&
      left.provider === right.provider)
  );
}

export function samePublicError(left: SytuiError | null, right: SytuiError | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.code === right.code &&
      left.message === right.message &&
      left.remedy === right.remedy &&
      left.cause === right.cause &&
      left.redacted === right.redacted)
  );
}

export function cloneAndFreezeSettings<Value>(value: Value): SytuiAdapterResult<Value> {
  try {
    const clone = structuredClone(value);
    freezeSettingsValue(clone, { active: new WeakSet<object>(), nodes: 0 }, 0);
    return success(clone);
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_VALUE_INVALID",
      "sytui settings value cannot be isolated safely",
      "return bounded plain data from the settings codec",
      cause,
    );
  }
}

interface SettingsCloneState {
  readonly active: WeakSet<object>;
  nodes: number;
}

export function freezeSettingsValue(
  value: unknown,
  state: SettingsCloneState,
  depth: number,
): void {
  if (value === null || typeof value !== "object") return;
  if (depth > MAX_SETTINGS_DEPTH)
    throw new Error("settings value exceeds the supported data shape");
  state.nodes += 1;
  if (state.nodes > MAX_SETTINGS_NODES) throw new Error("settings value is too large");
  if (state.active.has(value)) throw new Error("settings value contains a cycle");
  state.active.add(value);
  try {
    if (
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new Error("settings value must use plain data containers");
    }
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new Error("settings value contains an accessor");
      }
      freezeSettingsValue(descriptor.value, state, depth + 1);
    }
    Object.freeze(value);
  } finally {
    state.active.delete(value);
  }
}

export function sameSettingsValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  } else if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) {
    return false;
  }
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!rightKeys.includes(key)) return false;
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
    if (
      leftDescriptor === undefined ||
      rightDescriptor === undefined ||
      !("value" in leftDescriptor) ||
      !("value" in rightDescriptor) ||
      !sameSettingsValue(leftDescriptor.value, rightDescriptor.value)
    ) {
      return false;
    }
  }
  return true;
}

export function readEditorTimeout(value: unknown): SytuiAdapterResult<number> {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_EDITOR_TIMEOUT_MS
  ) {
    return adapterFailure(
      "SYTUI_EDITOR_TIMEOUT_INVALID",
      "sytui external editor timeout is invalid",
      `use a whole number of milliseconds between 1 and ${MAX_EDITOR_TIMEOUT_MS}`,
    );
  }
  return success(value);
}

export function readEditorHandoffOptions(
  value: unknown,
  defaultTimeoutMs: number,
): SytuiAdapterResult<SytuiExternalEditorHandoffOptions & { readonly timeoutMs: number }> {
  if (!isRecord(value)) return malformed("editor handoff options");
  const signal = value.signal;
  if (signal !== undefined && !isAbortSignal(signal)) return malformed("editor handoff signal");
  const timeout = readEditorTimeout(
    value.timeoutMs === undefined ? defaultTimeoutMs : value.timeoutMs,
  );
  if (!timeout.ok) return timeout;
  return success(Object.freeze({ signal, timeoutMs: timeout.value }));
}

export function editorAdapterClosed<Value = never>(): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_EDITOR_ADAPTER_CLOSED",
    "sytui external editor adapter is closed",
    "create a fresh editor adapter before starting another handoff",
  );
}

export function editorCancelled(
  request: SytuiExternalEditorRequest,
): SytuiAdapterResult<SytuiExternalEditorReceipt> {
  return success(
    Object.freeze({
      bytes: 0,
      content: null,
      error: null,
      filePath: request.filePath,
      outcome: "cancelled" as const,
      requestId: request.requestId,
    }),
  );
}

export function editorReceipt(
  request: SytuiExternalEditorRequest,
  completion: SytuiExternalEditorCompletion,
): SytuiAdapterResult<SytuiExternalEditorReceipt> {
  const checkedCompletion = readEditorCompletion(
    completion,
    request.maxBytes ?? DEFAULT_EDITOR_CONTENT_BYTES,
  );
  if (!checkedCompletion.ok) return checkedCompletion;
  const content = checkedCompletion.value.content ?? null;
  return success(
    Object.freeze({
      bytes: content === null ? 0 : utf8Bytes(content),
      content,
      error:
        checkedCompletion.value.error === undefined
          ? null
          : toPublicError(
              "SYTUI_EDITOR_HANDOFF_FAILED",
              "sytui external editor handoff failed",
              "repair the caller-owned editor bridge and retry",
              checkedCompletion.value.error,
            ),
      filePath: request.filePath,
      outcome: checkedCompletion.value.outcome,
      requestId: request.requestId,
    }),
  );
}

export function isAbortSignal(value: unknown): value is AbortSignal {
  try {
    return (
      isRecord(value) &&
      typeof value.aborted === "boolean" &&
      typeof value.addEventListener === "function" &&
      typeof value.removeEventListener === "function"
    );
  } catch {
    return false;
  }
}

export function parseSettings<Value>(
  codec: SytuiSettingsCodec<Value>,
  value: unknown,
): SytuiAdapterResult<Value> {
  try {
    const parsed = codec.parse(value);
    if (
      !isRecord(parsed) ||
      typeof parsed.ok !== "boolean" ||
      (!parsed.ok && !isSytuiError(parsed.error))
    ) {
      return adapterFailure(
        "SYTUI_SETTINGS_CODEC_INVALID",
        "sytui settings codec returned an invalid result",
        "return a discriminated adapter result from the settings codec",
      );
    }
    if (!parsed.ok) {
      const error = readPublicError(parsed.error);
      return error.ok
        ? Object.freeze({ ok: false as const, error: error.value })
        : adapterFailure(
            "SYTUI_SETTINGS_CODEC_INVALID",
            "sytui settings codec returned an invalid error",
            "return a complete redacted error from the settings codec",
          );
    }
    const isolated = cloneAndFreezeSettings(parsed.value);
    if (!isolated.ok) return isolated;
    return success(isolated.value);
  } catch (cause: unknown) {
    return adapterFailure(
      "SYTUI_SETTINGS_CODEC_FAILED",
      "sytui settings codec failed",
      "repair the settings codec and retry",
      cause,
    );
  }
}

export function readAuthSnapshot(value: unknown): SytuiAdapterResult<SytuiAuthSnapshot> {
  if (!isRecord(value)) return malformed("auth snapshot");
  const status = value.status;
  const revision = value.revision;
  if (
    status !== "authenticating" &&
    status !== "error" &&
    status !== "signed-in" &&
    status !== "signed-out"
  ) {
    return malformed("auth status");
  }
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
    return malformed("auth revision");
  const principal =
    value.principal === null
      ? success<SytuiAuthPrincipal | null>(null)
      : readPrincipal(value.principal);
  if (!principal.ok) return principal;
  const error =
    value.error === null ? success<SytuiError | null>(null) : readPublicError(value.error);
  if (!error.ok) return error;
  if (status === "signed-in" && principal.value === null) return malformed("signed-in principal");
  if (status !== "signed-in" && principal.value !== null) return malformed("signed-out principal");
  if (status === "error" && error.value === null) return malformed("auth error");
  if (status !== "error" && error.value !== null) return malformed("unexpected auth error");
  return success(
    Object.freeze({ error: error.value, principal: principal.value, revision, status }),
  );
}

export function readPrincipal(value: unknown): SytuiAdapterResult<SytuiAuthPrincipal> {
  if (!isRecord(value)) return malformed("auth principal");
  if (!isSafeIdentifier(value.id) || !isBoundedText(value.label, MAX_ADAPTER_LABEL_LENGTH, true))
    return malformed("auth principal");
  const provider = value.provider;
  if (provider !== undefined && !isSafeIdentifier(provider)) return malformed("auth provider");
  return success(
    Object.freeze({
      id: value.id,
      label: value.label,
      ...(provider === undefined ? {} : { provider }),
    }),
  );
}

export function readAuthAction(value: unknown): SytuiAdapterResult<SytuiAuthAction> {
  if (!isRecord(value)) return malformed("auth action");
  if (value.type !== "cancel-login" && value.type !== "login" && value.type !== "logout") {
    return malformed("auth action type");
  }
  const requestId = value.requestId;
  if (requestId !== undefined && !isSafeIdentifier(requestId)) return malformed("auth request id");
  return success(
    Object.freeze({ type: value.type, ...(requestId === undefined ? {} : { requestId }) }),
  );
}

export function readAuthDecision(value: unknown): SytuiAdapterResult<SytuiAuthActionDecision> {
  if (!isRecord(value)) return malformed("auth decision");
  const outcome = value.outcome;
  if (
    outcome !== "accepted" &&
    outcome !== "cancelled" &&
    outcome !== "completed" &&
    outcome !== "rejected"
  ) {
    return malformed("auth action outcome");
  }
  const snapshot = value.snapshot === undefined ? undefined : readAuthSnapshot(value.snapshot);
  if (snapshot !== undefined && !snapshot.ok) return snapshot;
  const error = value.error;
  return success(
    Object.freeze({
      outcome,
      ...(snapshot === undefined ? {} : { snapshot: snapshot.value }),
      ...(error === undefined ? {} : { error }),
    }),
  );
}

export function readEditorRequest(value: unknown): SytuiAdapterResult<SytuiExternalEditorRequest> {
  if (!isRecord(value)) return malformed("editor request");
  const maxBytes = value.maxBytes === undefined ? DEFAULT_EDITOR_CONTENT_BYTES : value.maxBytes;
  if (
    !isSafeIdentifier(value.requestId) ||
    !isBoundedText(value.filePath, MAX_ADAPTER_LABEL_LENGTH, false) ||
    (value.mode !== "open" && value.mode !== "save") ||
    typeof maxBytes !== "number" ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0 ||
    maxBytes > MAX_EDITOR_CONTENT_BYTES
  ) {
    return invalidEditorRequest();
  }
  if (!isSafeContent(value.content, maxBytes)) return invalidEditorRequest();
  return success(
    Object.freeze({
      content: value.content,
      filePath: value.filePath,
      maxBytes,
      mode: value.mode,
      requestId: value.requestId,
    }),
  );
}

export function invalidEditorRequest(): SytuiAdapterResult<never> {
  return adapterFailure(
    "SYTUI_EDITOR_REQUEST_INVALID",
    "sytui external editor request is invalid",
    "use a bounded path, UTF-16-safe content, and a supported editor mode",
  );
}

export function readEditorCompletion(
  value: unknown,
  maxBytes: number,
): SytuiAdapterResult<SytuiExternalEditorCompletion> {
  if (!isRecord(value)) return malformed("editor completion");
  const outcome = value.outcome;
  if (outcome !== "cancelled" && outcome !== "completed" && outcome !== "failed") {
    return malformed("editor outcome");
  }
  const content = value.content;
  if (outcome === "completed") {
    if (!isSafeContent(content, maxBytes)) return malformed("editor content");
  } else if (content !== undefined) {
    return malformed("editor content");
  }
  const completion: SytuiExternalEditorCompletion = Object.freeze({
    ...(content === undefined ? {} : { content }),
    ...(value.error === undefined ? {} : { error: value.error }),
    outcome,
  });
  return success(completion);
}

export function readPublicError(value: unknown): SytuiAdapterResult<SytuiError> {
  if (!isSytuiError(value)) return malformed("public error");
  return success(
    Object.freeze({
      code: value.code,
      message: value.message,
      remedy: value.remedy,
      ...(value.cause === undefined ? {} : { cause: value.cause }),
      redacted: true as const,
    }),
  );
}

export function toPublicError(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiError {
  return new SytuiAppError({
    code,
    message,
    remedy,
    ...(cause === undefined ? {} : { cause }),
  }).toJSON();
}

export function adapterFailure<Value = never>(
  code: string,
  message: string,
  remedy: string,
  cause?: unknown,
): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: false as const, error: toPublicError(code, message, remedy, cause) });
}

export function malformed<Value>(subject: string): SytuiAdapterResult<Value> {
  return adapterFailure(
    "SYTUI_ADAPTER_INPUT_INVALID",
    `sytui ${subject} is malformed`,
    `provide a complete bounded ${subject}`,
  );
}

export function success<Value>(value: Value): SytuiAdapterResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isSafeIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ADAPTER_ID_LENGTH &&
    isSafeText(value, false)
  );
}

export function isBoundedText(
  value: unknown,
  maxLength: number,
  allowWhitespace: boolean,
): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    isSafeText(value, allowWhitespace)
  );
}

export function isSafeContent(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && isSafeText(value, true) && utf8Bytes(value) <= maxBytes;
}

export function isSafeText(value: string, allowWhitespace: boolean): boolean {
  if (!isWellFormedText(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
    if (!allowWhitespace && code <= 0x1f) return false;
    if (allowWhitespace && code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      return false;
  }
  return true;
}

export function isWellFormedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;
