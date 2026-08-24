/** Default upper bound for one text clipboard operation. */
export const DEFAULT_CLIPBOARD_MAX_BYTES = 1_048_576;

/** Hard upper bound for one text clipboard operation. */
export const MAX_CLIPBOARD_BYTES = 4_194_304;

/** Default deadline for one injected clipboard operation. */
export const DEFAULT_CLIPBOARD_TIMEOUT_MS = 5_000;

/** Hard deadline ceiling for one injected clipboard operation. */
export const MAX_CLIPBOARD_TIMEOUT_MS = 30_000;

const UINT64_MAX = 18_446_744_073_709_551_615n;
const ROUTE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/u;

export type ClipboardErrorCode =
  | "clipboard-unavailable"
  | "clipboard-invalid-input"
  | "clipboard-limit-exceeded"
  | "clipboard-adapter-failed"
  | "clipboard-rejected"
  | "clipboard-permission-denied"
  | "clipboard-cancelled"
  | "clipboard-timeout"
  | "clipboard-route-stale";

export interface ClipboardError {
  readonly code: ClipboardErrorCode;
  readonly operation: "clipboard.read-text" | "clipboard.write-text";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type ClipboardResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ClipboardError }>;

export type ClipboardPermission = "allow" | "deny";
export type ClipboardPrivacy = "public" | "private";

/** Route identity carried into host adapters so stale terminal owners fail closed. */
export interface ClipboardRoute {
  readonly routeId: string;
  readonly routeGeneration: string;
}

export interface ClipboardOperationContext {
  readonly operation: "read-text" | "write-text";
  readonly signal: AbortSignal;
  readonly route: ClipboardRoute | null;
  readonly privacy: ClipboardPrivacy;
  readonly userGesture: boolean;
}

export interface ClipboardOperationOptions {
  /** Cancels the host operation and prevents a late result from being applied. */
  readonly signal?: AbortSignal;
  /** Per-operation deadline. The capability always clamps this to its hard ceiling. */
  readonly timeoutMs?: number;
  /** Route identity expected by a route-scoped host adapter. */
  readonly route?: ClipboardRoute;
  /** Whether the payload may leave the local terminal route. */
  readonly privacy?: ClipboardPrivacy;
  /** Set only for a user-initiated copy/cut/paste gesture. */
  readonly userGesture?: boolean;
}

export interface ClipboardPrivacyPolicy {
  /** Permission for reading the host clipboard. Defaults to `allow` with a gesture required. */
  readonly read?: ClipboardPermission;
  /** Permission for writing the host clipboard. Defaults to `allow`. */
  readonly write?: ClipboardPermission;
  /** Default classification for operations without an explicit privacy option. */
  readonly privacy?: ClipboardPrivacy;
  /** Require callers to prove a direct user gesture before any operation. */
  readonly requireUserGesture?: boolean;
  /** Allow reads without a direct gesture. Defaults to `false`. */
  readonly requireReadGesture?: boolean;
}

export type ClipboardTextReader = (
  context: ClipboardOperationContext,
) => string | PromiseLike<string>;

export type ClipboardTextWriter = (
  text: string,
  context: ClipboardOperationContext,
) => boolean | void | PromiseLike<boolean | void>;

export interface ClipboardTextAdapter {
  /** Read text from the host-owned clipboard. */
  readonly readText?: ClipboardTextReader;
  /** Write text to the host-owned clipboard. `false` rejects the write. */
  readonly writeText?: ClipboardTextWriter;
  /** Short aliases for adapters that already expose read/write names. */
  readonly read?: ClipboardTextReader;
  readonly write?: ClipboardTextWriter;
}

export interface ClipboardCapabilityOptions extends ClipboardTextAdapter {
  /** Maximum sanitized UTF-8 bytes accepted by either operation. */
  readonly maxBytes?: number;
  /** Default privacy and permission policy. No ambient permission is inferred. */
  readonly policy?: ClipboardPrivacyPolicy;
  /** Default deadline for asynchronous host operations. */
  readonly timeoutMs?: number;
  /** Default route identity passed to route-scoped adapters. */
  readonly route?: ClipboardRoute;
  /** Explicit adapter escape hatch for legacy synchronous callbacks. */
  readonly adapter?: ClipboardTextAdapter;
}

export interface ClipboardTextSanitization {
  readonly text: string;
  readonly bytes: number;
  readonly removedControls: number;
}

export interface ClipboardReadReceipt extends ClipboardTextSanitization {
  readonly operation: "read-text";
  readonly status: "accepted";
}

export interface ClipboardWriteReceipt {
  readonly operation: "write-text";
  readonly status: "accepted";
  readonly bytes: number;
  readonly removedControls: number;
}

/** Explicitly adapts legacy synchronous clipboard callbacks to the async boundary. */
export interface SynchronousClipboardAdapter {
  readonly readText?: () => string;
  readonly writeText?: (text: string) => boolean | void;
}

export function createSynchronousClipboardAdapter(
  adapter: SynchronousClipboardAdapter,
): ClipboardTextAdapter {
  return Object.freeze({
    ...(adapter.readText === undefined ? {} : { readText: () => adapter.readText?.() ?? "" }),
    ...(adapter.writeText === undefined
      ? {}
      : { writeText: (text: string) => adapter.writeText?.(text) }),
  });
}

/**
 * Framework-neutral text clipboard boundary.
 *
 * The host owns the actual clipboard implementation. This boundary keeps
 * terminal control bytes, malformed UTF-16, and unbounded payloads out of
 * editor state while returning deterministic, redacted operation receipts.
 */
export class ClipboardCapability {
  readonly #reader: ClipboardTextReader | undefined;
  readonly #writer: ClipboardTextWriter | undefined;
  readonly #maxBytes: number;
  readonly #policy: Required<ClipboardPrivacyPolicy>;
  readonly #timeoutMs: number;
  readonly #route: ClipboardRoute | null;

  constructor(options: ClipboardCapabilityOptions = {}) {
    const maxBytes = options.maxBytes ?? DEFAULT_CLIPBOARD_MAX_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_CLIPBOARD_BYTES) {
      throw new TypeError(`maxBytes must be between 1 and ${MAX_CLIPBOARD_BYTES}`);
    }
    const adapter = options.adapter;
    if (adapter !== undefined && (options.readText !== undefined || options.read !== undefined)) {
      throw new TypeError("adapter cannot be combined with readText or read");
    }
    if (adapter !== undefined && (options.writeText !== undefined || options.write !== undefined)) {
      throw new TypeError("adapter cannot be combined with writeText or write");
    }
    this.#reader = adapter?.readText ?? adapter?.read ?? options.readText ?? options.read;
    this.#writer = adapter?.writeText ?? adapter?.write ?? options.writeText ?? options.write;
    this.#maxBytes = maxBytes;
    this.#policy = normalizePolicy(options.policy);
    this.#timeoutMs = validateTimeout(options.timeoutMs ?? DEFAULT_CLIPBOARD_TIMEOUT_MS);
    this.#route = normalizeRoute(options.route);
  }

  get maxBytes(): number {
    return this.#maxBytes;
  }

  get timeoutMs(): number {
    return this.#timeoutMs;
  }

  get policy(): ClipboardPrivacyPolicy {
    return this.#policy;
  }

  get route(): ClipboardRoute | null {
    return this.#route;
  }

  readText(
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return this.#readText(options);
  }

  read(options: ClipboardOperationOptions = {}): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return this.#readText(options);
  }

  writeText(
    text: string,
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return this.#writeText(text, options);
  }

  write(
    text: string,
    options: ClipboardOperationOptions = {},
  ): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return this.#writeText(text, options);
  }

  async #readText(
    options: ClipboardOperationOptions,
  ): Promise<ClipboardResult<ClipboardReadReceipt>> {
    const operation = "clipboard.read-text" as const;
    const normalized = normalizeOperationOptions(options, operation);
    if (!normalized.ok) return normalized;
    const operationOptions = normalized.value;
    const permission = this.#permission("read-text", operationOptions);
    if (!permission.ok) return permission;
    if (this.#reader === undefined) {
      return clipboardFailure(
        "clipboard-unavailable",
        operation,
        ["a configured clipboard reader"],
        ["unconfigured"],
        "provide a host clipboard reader before requesting paste",
      );
    }
    const reader = this.#reader;
    const valueResult = await this.#invoke("read-text", operationOptions, (context) =>
      reader(context),
    );
    if (!valueResult.ok) return valueResult;
    const value = valueResult.value;
    if (typeof value !== "string") {
      return clipboardFailure(
        "clipboard-adapter-failed",
        operation,
        ["a string clipboard value"],
        [typeof value],
        "return text from the injected clipboard reader",
      );
    }
    const sanitized = sanitize(value, this.#maxBytes, operation);
    if (!sanitized.ok) return sanitized;
    return success(
      Object.freeze({
        operation: "read-text" as const,
        status: "accepted" as const,
        ...sanitized.value,
      }),
    );
  }

  async #writeText(
    text: string,
    options: ClipboardOperationOptions,
  ): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    const operation = "clipboard.write-text" as const;
    const normalized = normalizeOperationOptions(options, operation);
    if (!normalized.ok) return normalized;
    const operationOptions = normalized.value;
    const permission = this.#permission("write-text", operationOptions);
    if (!permission.ok) return permission;
    const writer = this.#writer;
    if (writer === undefined) {
      return clipboardFailure(
        "clipboard-unavailable",
        operation,
        ["a configured clipboard writer"],
        ["unconfigured"],
        "provide a host clipboard writer before requesting copy",
      );
    }
    if (typeof text !== "string") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["a string clipboard value"],
        [typeof text],
        "send a string to the clipboard writer",
      );
    }
    const sanitized = sanitize(text, this.#maxBytes, operation);
    if (!sanitized.ok) return sanitized;
    const acceptedResult = await this.#invoke("write-text", operationOptions, (context) =>
      writer(sanitized.value.text, context),
    );
    if (!acceptedResult.ok) return acceptedResult;
    const accepted = acceptedResult.value;
    if (accepted !== undefined && typeof accepted !== "boolean") {
      return clipboardFailure(
        "clipboard-adapter-failed",
        operation,
        ["a boolean or undefined writer result"],
        [typeof accepted],
        "return true or undefined after accepting clipboard text",
      );
    }
    if (accepted === false) {
      return clipboardFailure(
        "clipboard-rejected",
        operation,
        ["a host writer that accepts the text"],
        ["rejected"],
        "retry after making the host clipboard available",
      );
    }
    return success(
      Object.freeze({
        operation: "write-text" as const,
        status: "accepted" as const,
        bytes: sanitized.value.bytes,
        removedControls: sanitized.value.removedControls,
      }),
    );
  }

  #permission(
    operation: ClipboardOperationContext["operation"],
    options: ClipboardOperationOptions,
  ): ClipboardResult<undefined> {
    const permission = operation === "read-text" ? this.#policy.read : this.#policy.write;
    const operationName =
      operation === "read-text" ? "clipboard.read-text" : "clipboard.write-text";
    if (permission === "deny") {
      return clipboardFailure(
        "clipboard-permission-denied",
        operationName,
        ["an operation allowed by the clipboard policy"],
        ["permission denied"],
        `enable clipboard ${operation === "read-text" ? "read" : "write"} permission before retrying`,
      );
    }
    const requiresGesture =
      operation === "read-text" ? this.#policy.requireReadGesture : this.#policy.requireUserGesture;
    if (requiresGesture && options.userGesture !== true) {
      return clipboardFailure(
        "clipboard-permission-denied",
        operationName,
        ["a direct user gesture"],
        ["missing user gesture"],
        "retry from a direct user-initiated clipboard action",
      );
    }
    return success(undefined);
  }

  async #invoke<Value>(
    operation: ClipboardOperationContext["operation"],
    options: ClipboardOperationOptions,
    invoke: (context: ClipboardOperationContext) => Value | PromiseLike<Value>,
  ): Promise<ClipboardResult<Awaited<Value>>> {
    const operationName =
      operation === "read-text" ? "clipboard.read-text" : "clipboard.write-text";
    const route = options.route === undefined ? this.#route : normalizeRoute(options.route);
    if (options.route !== undefined && route === null) {
      return clipboardFailure(
        "clipboard-route-stale",
        operationName,
        ["a valid current clipboard route"],
        ["invalid route identity"],
        "retry with the current route ID and generation",
      );
    }
    const timeoutMs = options.timeoutMs ?? this.#timeoutMs;
    let deadline: number;
    try {
      deadline = validateTimeout(timeoutMs);
    } catch {
      return clipboardFailure(
        "clipboard-invalid-input",
        operationName,
        [`a timeout from 0 through ${MAX_CLIPBOARD_TIMEOUT_MS} milliseconds`],
        ["invalid timeout"],
        "retry with a bounded clipboard timeout",
      );
    }
    const signal = options.signal;
    const callerAborted = readSignalState(signal, operationName);
    if (!callerAborted.ok) return callerAborted;
    if (callerAborted.value) {
      return clipboardFailure(
        "clipboard-cancelled",
        operationName,
        ["an active clipboard operation"],
        ["caller cancelled"],
        "retry the clipboard operation after cancellation has settled",
      );
    }
    const controller = new AbortController();
    const state: ClipboardOperationState = { settled: false };
    const cancellation = createSafeCancellation<Awaited<Value>>(
      signal,
      deadline,
      operationName,
      controller,
      state,
    );
    if (!cancellation.ok) return cancellation;
    const context: ClipboardOperationContext = Object.freeze({
      operation,
      signal: controller.signal,
      route,
      privacy: options.privacy ?? this.#policy.privacy,
      userGesture: options.userGesture === true,
    });
    let operationResult: Promise<ClipboardResult<Awaited<Value>> | null>;
    try {
      operationResult = Promise.resolve(invoke(context)).then(
        (value) => {
          if (state.settled) return null;
          state.settled = true;
          return success<Awaited<Value>>(value);
        },
        (cause: unknown) => {
          if (state.settled) return null;
          state.settled = true;
          return adapterFailure<Awaited<Value>>(
            operationName,
            cause,
            operation === "read-text" ? "read clipboard text" : "write clipboard text",
          );
        },
      );
    } catch (cause: unknown) {
      operationResult = Promise.resolve(
        adapterFailure<Awaited<Value>>(
          operationName,
          cause,
          operation === "read-text" ? "read clipboard text" : "write clipboard text",
        ),
      );
    }
    try {
      const result = await Promise.race([operationResult, cancellation.value.promise]);
      if (result === null) {
        return clipboardFailure<Awaited<Value>>(
          "clipboard-cancelled",
          operationName,
          ["an active clipboard operation"],
          ["operation superseded"],
          "retry the clipboard operation after cancellation has settled",
        );
      }
      return result;
    } finally {
      cancellation.value.cleanup();
    }
  }
}

interface ClipboardOperationState {
  settled: boolean;
}

interface ClipboardCancellation<Value> {
  readonly promise: Promise<ClipboardResult<Value>>;
  cleanup(): void;
}

function readSignalState(
  signal: AbortSignal | undefined,
  operation: ClipboardError["operation"],
): ClipboardResult<boolean> {
  try {
    return success(signal?.aborted === true);
  } catch {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a readable AbortSignal"],
      ["malformed cancellation signal"],
      "retry with an AbortSignal from the current clipboard operation",
    );
  }
}

function createSafeCancellation<Value>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  operation: ClipboardError["operation"],
  controller: AbortController,
  state: ClipboardOperationState,
): ClipboardResult<ClipboardCancellation<Value>> {
  try {
    return success(createCancellation(signal, timeoutMs, operation, controller, state));
  } catch {
    controller.abort();
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a subscribable AbortSignal"],
      ["malformed cancellation signal"],
      "retry with an AbortSignal from the current clipboard operation",
    );
  }
}

function createCancellation<Value>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  operation: ClipboardError["operation"],
  controller: AbortController,
  state: ClipboardOperationState,
): ClipboardCancellation<Value> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let removeAbortListener: (() => void) | undefined;
  const promise = new Promise<ClipboardResult<Value>>((resolve) => {
    const cancel = (): void => {
      if (state.settled) return;
      state.settled = true;
      controller.abort();
      resolve(
        clipboardFailure(
          "clipboard-cancelled",
          operation,
          ["an active clipboard operation"],
          ["caller cancelled"],
          "retry the clipboard operation after cancellation has settled",
        ),
      );
    };
    if (signal !== undefined) {
      signal.addEventListener("abort", cancel, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", cancel);
    }
    timeoutHandle = setTimeout(() => {
      if (state.settled) return;
      state.settled = true;
      controller.abort();
      resolve(
        clipboardFailure(
          "clipboard-timeout",
          operation,
          [`completion within ${timeoutMs} milliseconds`],
          ["deadline elapsed"],
          "retry with an available clipboard provider or a larger bounded timeout",
        ),
      );
    }, timeoutMs);
  });
  return {
    promise,
    cleanup: () => {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      removeAbortListener?.();
    },
  };
}

export function createClipboardCapability(
  options: ClipboardCapabilityOptions = {},
): ClipboardCapability {
  return new ClipboardCapability(options);
}

function normalizePolicy(
  policy: ClipboardPrivacyPolicy | undefined,
): Required<ClipboardPrivacyPolicy> {
  const read = policy?.read ?? "allow";
  const write = policy?.write ?? "allow";
  const privacy = policy?.privacy ?? "public";
  const requireUserGesture = policy?.requireUserGesture ?? false;
  const requireReadGesture = policy?.requireReadGesture ?? true;
  if (read !== "allow" && read !== "deny") throw new TypeError("policy.read must be allow or deny");
  if (write !== "allow" && write !== "deny") {
    throw new TypeError("policy.write must be allow or deny");
  }
  if (privacy !== "public" && privacy !== "private") {
    throw new TypeError("policy.privacy must be public or private");
  }
  if (typeof requireUserGesture !== "boolean") {
    throw new TypeError("policy.requireUserGesture must be boolean");
  }
  if (typeof requireReadGesture !== "boolean") {
    throw new TypeError("policy.requireReadGesture must be boolean");
  }
  return Object.freeze({ read, write, privacy, requireUserGesture, requireReadGesture });
}

function validateTimeout(timeoutMs: number): number {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_CLIPBOARD_TIMEOUT_MS) {
    throw new TypeError(`timeoutMs must be between 0 and ${MAX_CLIPBOARD_TIMEOUT_MS}`);
  }
  return timeoutMs;
}

function normalizeRoute(route: unknown): ClipboardRoute | null {
  if (route === undefined) return null;
  try {
    if (!isRecord(route)) return null;
    const routeId = route.routeId;
    const routeGeneration = route.routeGeneration;
    if (
      typeof routeId !== "string" ||
      !ROUTE_ID_PATTERN.test(routeId) ||
      typeof routeGeneration !== "string" ||
      !/^(?:0|[1-9][0-9]*)$/u.test(routeGeneration) ||
      routeGeneration.length > 20
    ) {
      return null;
    }
    if (BigInt(routeGeneration) > UINT64_MAX) return null;
    return Object.freeze({ routeId, routeGeneration });
  } catch {
    return null;
  }
}

function normalizeOperationOptions(
  options: unknown,
  operation: ClipboardError["operation"],
): ClipboardResult<ClipboardOperationOptions> {
  if (options === undefined) return success(Object.freeze({}));
  if (!isRecord(options)) {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a clipboard operation options object"],
      ["malformed operation options"],
      "retry with a plain clipboard operation options object",
    );
  }
  try {
    const signal = options.signal;
    if (signal !== undefined && !isAbortSignal(signal)) {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["an AbortSignal or undefined"],
        ["malformed cancellation signal"],
        "retry with an AbortSignal from the current clipboard operation",
      );
    }
    const timeoutMs = options.timeoutMs;
    if (
      timeoutMs !== undefined &&
      (typeof timeoutMs !== "number" ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 0 ||
        timeoutMs > MAX_CLIPBOARD_TIMEOUT_MS)
    ) {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        [`a timeout from 0 through ${MAX_CLIPBOARD_TIMEOUT_MS} milliseconds`],
        ["invalid timeout"],
        "retry with a bounded clipboard timeout",
      );
    }
    const route = options.route;
    const normalizedRoute = route === undefined ? undefined : normalizeRoute(route);
    if (normalizedRoute === null) {
      return clipboardFailure(
        "clipboard-route-stale",
        operation,
        ["a valid current clipboard route"],
        ["invalid route identity"],
        "retry with the current route ID and generation",
      );
    }
    const privacy = options.privacy;
    if (privacy !== undefined && privacy !== "public" && privacy !== "private") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["public or private clipboard privacy"],
        ["invalid privacy classification"],
        "retry with public or private clipboard privacy",
      );
    }
    const userGesture = options.userGesture;
    if (userGesture !== undefined && typeof userGesture !== "boolean") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["a boolean user gesture marker"],
        ["invalid user gesture marker"],
        "retry with a boolean user gesture marker",
      );
    }
    return success(
      Object.freeze({
        ...(signal === undefined ? {} : { signal }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(normalizedRoute === undefined ? {} : { route: normalizedRoute }),
        ...(privacy === undefined ? {} : { privacy }),
        ...(userGesture === undefined ? {} : { userGesture }),
      }),
    );
  } catch {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["a readable clipboard operation options object"],
      ["malformed operation options"],
      "retry with a plain clipboard operation options object",
    );
  }
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (typeof value !== "object" || value === null) return false;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    return (
      Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null
    );
  } catch {
    return false;
  }
}

function sanitize(
  text: string,
  maxBytes: number,
  operation: ClipboardError["operation"],
): ClipboardResult<ClipboardTextSanitization> {
  if (!isWellFormedUtf16(text)) {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["well-formed UTF-16 text"],
      ["malformed UTF-16 text"],
      "retry with well-formed Unicode clipboard text",
    );
  }
  const inputBytes = boundedUtf8Bytes(text, maxBytes);
  if (inputBytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  const output: string[] = [];
  let removedControls = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    if (isUnsafeControl(codePoint)) removedControls += 1;
    else output.push(text.slice(index, index + width));
    index += width;
  }
  const sanitized = output.join("");
  const bytes = boundedUtf8Bytes(sanitized, maxBytes);
  if (bytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes after sanitization`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  return success(
    Object.freeze({
      text: sanitized,
      bytes,
      removedControls,
    }),
  );
}

function boundedUtf8Bytes(text: string, limit: number): number | undefined {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index);
    let codePoint = first;
    if (first >= 0xd800 && first <= 0xdbff) {
      const second = text.charCodeAt(index + 1);
      if (!Number.isFinite(second) || second < 0xdc00 || second > 0xdfff) return undefined;
      codePoint = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
      index += 1;
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      return undefined;
    }
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limit) return undefined;
  }
  return bytes;
}

function isWellFormedUtf16(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!Number.isFinite(next) || next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function isUnsafeControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return false;
  return codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

function success<Value>(value: Value): ClipboardResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function clipboardFailure<Value>(
  code: ClipboardErrorCode,
  operation: ClipboardError["operation"],
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ClipboardResult<Value> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      operation,
      expected: Object.freeze([...expected]),
      received: Object.freeze([...received]),
      remedy,
      redacted: true as const,
    }),
  });
}

function adapterFailure<Value>(
  operation: ClipboardError["operation"],
  cause: unknown,
  action: string,
): ClipboardResult<Value> {
  const description =
    cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
  return clipboardFailure(
    "clipboard-adapter-failed",
    operation,
    ["a non-throwing clipboard adapter"],
    [description],
    `repair the injected adapter before retrying ${action}`,
  );
}
