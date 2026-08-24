import { validateContractValue, type RouteEvidence } from "@sytui/spec";

const ESC = 0x1b;
const BEL = 0x07;
const ST = [ESC, 0x5c] as const;
const DCS = [ESC, 0x50] as const;
const OSC = [ESC, 0x5d] as const;
const TEXT_ENCODER = new TextEncoder();
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const UINT64_MAX = 18_446_744_073_709_551_615n;

export const DEFAULT_OSC52_MAX_BYTES = 1_048_576;
export const MAX_OSC52_MAX_BYTES = 4_194_304;

export type RouteClipboardOperation = "read-text" | "write-text";
export type RouteClipboardPrivacy = "public" | "private";

export interface RouteClipboardIdentity {
  readonly routeId: string;
  readonly routeGeneration: string;
}

/** Small host context shared by explicit native and OSC 52 hooks. */
export interface RouteClipboardOperationContext {
  readonly operation: RouteClipboardOperation;
  readonly signal: AbortSignal;
  readonly route: RouteClipboardIdentity | null;
  readonly privacy: RouteClipboardPrivacy;
  readonly userGesture: boolean;
}

export type RouteClipboardReader = (
  context: RouteClipboardOperationContext,
) => string | PromiseLike<string>;
export type RouteClipboardWriter = (
  text: string,
  context: RouteClipboardOperationContext,
) => boolean | void | PromiseLike<boolean | void>;

export interface NativeClipboardProvider {
  readonly readText?: RouteClipboardReader;
  readonly writeText?: RouteClipboardWriter;
}

/** Injected output/query seam. It never owns stdio or starts a process. */
export interface Osc52ClipboardTransport {
  readonly write: (
    bytes: Uint8Array,
    context: RouteClipboardOperationContext,
  ) => boolean | void | PromiseLike<boolean | void>;
  readonly read?: (
    query: Uint8Array,
    context: RouteClipboardOperationContext,
  ) => string | PromiseLike<string>;
}

/** OSC 52 is disabled unless the caller opts into the specific operation. */
export interface RouteScopedClipboardPolicy {
  readonly allowNativeRead?: boolean;
  readonly allowNativeWrite?: boolean;
  readonly allowOsc52Read?: boolean;
  readonly allowOsc52Write?: boolean;
  readonly allowPrivateOsc52?: boolean;
}

export interface RouteScopedClipboardProviderOptions {
  readonly route: RouteEvidence;
  readonly native?: NativeClipboardProvider;
  readonly osc52?: Osc52ClipboardTransport;
  readonly policy?: RouteScopedClipboardPolicy;
  readonly maxBytes?: number;
}

export type RouteClipboardProviderKind = "native" | "osc52";

export interface RouteScopedClipboardProvider {
  readonly kind: RouteClipboardProviderKind;
  readonly route: RouteEvidence;
  readonly maxBytes: number;
  readonly readText: RouteClipboardReader;
  readonly writeText: RouteClipboardWriter;
}

export type RouteClipboardErrorCode =
  | "SYTUI_CLIPBOARD_ROUTE_INVALID"
  | "SYTUI_CLIPBOARD_ROUTE_STALE"
  | "SYTUI_CLIPBOARD_CONTEXT_INVALID"
  | "SYTUI_CLIPBOARD_PERMISSION_DENIED"
  | "SYTUI_CLIPBOARD_UNAVAILABLE"
  | "SYTUI_CLIPBOARD_PAYLOAD_INVALID"
  | "SYTUI_CLIPBOARD_PAYLOAD_LIMIT"
  | "SYTUI_CLIPBOARD_TRANSPORT_FAILED"
  | "SYTUI_CLIPBOARD_CANCELLED";

const ROUTE_ERROR_SUMMARIES = Object.freeze({
  SYTUI_CLIPBOARD_ROUTE_INVALID: Object.freeze({
    expected: "a validated terminal route",
    received: "invalid terminal route",
    remedy: "construct the provider from current route evidence",
  }),
  SYTUI_CLIPBOARD_ROUTE_STALE: Object.freeze({
    expected: "the current terminal route identity",
    received: "stale or missing terminal route identity",
    remedy: "discard the operation and recreate the provider after the route changes",
  }),
  SYTUI_CLIPBOARD_CONTEXT_INVALID: Object.freeze({
    expected: "a valid context for the invoked clipboard operation",
    received: "malformed clipboard operation context",
    remedy: "invoke the provider with the context it supplied for this operation",
  }),
  SYTUI_CLIPBOARD_PERMISSION_DENIED: Object.freeze({
    expected: "an operation allowed by the clipboard route policy",
    received: "clipboard route policy denied the operation",
    remedy: "request explicit permission or use a trusted native provider",
  }),
  SYTUI_CLIPBOARD_UNAVAILABLE: Object.freeze({
    expected: "an available clipboard transport",
    received: "clipboard transport unavailable",
    remedy: "configure a native or explicitly enabled OSC 52 transport",
  }),
  SYTUI_CLIPBOARD_PAYLOAD_INVALID: Object.freeze({
    expected: "well-formed UTF-16 clipboard text",
    received: "malformed clipboard text",
    remedy: "retry with well-formed Unicode text",
  }),
  SYTUI_CLIPBOARD_PAYLOAD_LIMIT: Object.freeze({
    expected: "a bounded clipboard payload",
    received: "clipboard payload exceeds the route limit",
    remedy: "retry with a smaller clipboard payload",
  }),
  SYTUI_CLIPBOARD_TRANSPORT_FAILED: Object.freeze({
    expected: "a transport that accepts the clipboard operation",
    received: "clipboard transport failed",
    remedy: "repair the injected clipboard transport before retrying",
  }),
  SYTUI_CLIPBOARD_CANCELLED: Object.freeze({
    expected: "an active clipboard operation",
    received: "clipboard operation cancelled",
    remedy: "retry the clipboard operation after cancellation has settled",
  }),
}) satisfies Readonly<Record<RouteClipboardErrorCode, RouteClipboardErrorSummary>>;

interface RouteClipboardErrorSummary {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

export class RouteClipboardError extends Error {
  readonly code: RouteClipboardErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly redacted = true as const;

  constructor(code: RouteClipboardErrorCode, received?: string) {
    const summary = ROUTE_ERROR_SUMMARIES[code];
    super(`${code}: ${summary.received}`);
    this.name = "RouteClipboardError";
    this.code = code;
    this.expected = summary.expected;
    this.received = received === undefined ? summary.received : boundedReason(received);
    this.remedy = summary.remedy;
  }
}

export function createRouteScopedClipboardProvider(
  options: RouteScopedClipboardProviderOptions,
): RouteScopedClipboardProvider {
  const route = validateRoute(options.route);
  const maxBytes = validateMaxBytes(options.maxBytes ?? DEFAULT_OSC52_MAX_BYTES);
  const policy = normalizePolicy(options.policy);
  const kind: RouteClipboardProviderKind = options.native === undefined ? "osc52" : "native";
  if (options.native === undefined && options.osc52 === undefined) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_UNAVAILABLE");
  }
  const provider: RouteScopedClipboardProvider = Object.freeze({
    kind,
    route,
    maxBytes,
    readText: (context: RouteClipboardOperationContext) =>
      readClipboard(route, options, policy, maxBytes, context),
    writeText: (text: string, context: RouteClipboardOperationContext) =>
      writeClipboard(route, options, policy, maxBytes, text, context),
  });
  return provider;
}

export function createOsc52ClipboardProvider(
  route: RouteEvidence,
  transport: Osc52ClipboardTransport,
  options: Omit<RouteScopedClipboardProviderOptions, "route" | "osc52"> = {},
): RouteScopedClipboardProvider {
  return createRouteScopedClipboardProvider({ ...options, route, osc52: transport });
}

export function createNativeClipboardProvider(
  route: RouteEvidence,
  native: NativeClipboardProvider,
  options: Omit<RouteScopedClipboardProviderOptions, "route" | "native"> = {},
): RouteScopedClipboardProvider {
  return createRouteScopedClipboardProvider({ ...options, route, native });
}

/** Encodes one bounded OSC 52 write; no transport is invoked by this pure helper. */
export function encodeOsc52ClipboardWrite(
  route: RouteEvidence,
  text: string,
  maxBytes = DEFAULT_OSC52_MAX_BYTES,
): Uint8Array {
  const currentRoute = validateRoute(route);
  const bytes = boundedUtf8(text, validateMaxBytes(maxBytes));
  const payload = base64(bytes);
  const direct = [...OSC, ...TEXT_ENCODER.encode(`52;c;${payload}`), BEL];
  return encodeRoutePayload(currentRoute, direct);
}

/** Encodes an opt-in OSC 52 query; the caller separately authorizes reads. */
export function encodeOsc52ClipboardQuery(route: RouteEvidence): Uint8Array {
  return encodeRoutePayload(validateRoute(route), [...OSC, ...TEXT_ENCODER.encode("52;c;?"), BEL]);
}

function readClipboard(
  route: RouteEvidence,
  options: RouteScopedClipboardProviderOptions,
  policy: Required<RouteScopedClipboardPolicy>,
  maxBytes: number,
  context: RouteClipboardOperationContext,
): string | PromiseLike<string> {
  const admittedContext = admitContext(route, "read-text", context);
  if (admittedContext.signal.aborted) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_CANCELLED");
  }
  if (!admittedContext.userGesture) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PERMISSION_DENIED");
  }
  if (options.native?.readText !== undefined && policy.allowNativeRead) {
    return checkedRead(
      () => options.native?.readText?.(admittedContext),
      admittedContext,
      maxBytes,
    );
  }
  if (!policy.allowOsc52Read || options.osc52?.read === undefined) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PERMISSION_DENIED");
  }
  return checkedRead(
    () => options.osc52?.read?.(encodeOsc52ClipboardQuery(route), admittedContext),
    admittedContext,
    maxBytes,
  );
}

function writeClipboard(
  route: RouteEvidence,
  options: RouteScopedClipboardProviderOptions,
  policy: Required<RouteScopedClipboardPolicy>,
  maxBytes: number,
  text: string,
  context: RouteClipboardOperationContext,
): boolean | void | PromiseLike<boolean | void> {
  const admittedContext = admitContext(route, "write-text", context);
  if (admittedContext.signal.aborted) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_CANCELLED");
  }
  if (typeof text !== "string") {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PAYLOAD_INVALID");
  }
  boundedUtf8(text, maxBytes);
  if (options.native?.writeText !== undefined && policy.allowNativeWrite) {
    return checkedWrite(() => options.native?.writeText?.(text, admittedContext), admittedContext);
  }
  if (!policy.allowOsc52Write || options.osc52 === undefined) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PERMISSION_DENIED");
  }
  if (!context.userGesture || (context.privacy === "private" && !policy.allowPrivateOsc52)) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PERMISSION_DENIED");
  }
  return checkedWrite(
    () => options.osc52?.write?.(encodeOsc52ClipboardWrite(route, text, maxBytes), admittedContext),
    admittedContext,
  );
}

function checkedRead(
  invoke: () => string | PromiseLike<string> | undefined,
  context: RouteClipboardOperationContext,
  maxBytes: number,
): string | PromiseLike<string> {
  const validate = (value: string): string => {
    if (context.signal.aborted) throw new RouteClipboardError("SYTUI_CLIPBOARD_CANCELLED");
    if (typeof value !== "string") {
      throw new RouteClipboardError("SYTUI_CLIPBOARD_TRANSPORT_FAILED", typeof value);
    }
    boundedUtf8(value, maxBytes);
    return value;
  };
  try {
    const result = invoke();
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(validate, (cause: unknown) => {
        throw transportFailure(cause);
      });
    }
    if (result === undefined) {
      throw new RouteClipboardError("SYTUI_CLIPBOARD_TRANSPORT_FAILED", "undefined");
    }
    return validate(result);
  } catch (cause: unknown) {
    if (cause instanceof RouteClipboardError) throw cause;
    throw transportFailure(cause);
  }
}

function checkedWrite(
  invoke: () => boolean | void | PromiseLike<boolean | void> | undefined,
  context: RouteClipboardOperationContext,
): boolean | void | PromiseLike<boolean | void> {
  const validate = (value: boolean | void): boolean | void => {
    if (context.signal.aborted) throw new RouteClipboardError("SYTUI_CLIPBOARD_CANCELLED");
    if (value !== undefined && typeof value !== "boolean") {
      throw new RouteClipboardError("SYTUI_CLIPBOARD_TRANSPORT_FAILED", typeof value);
    }
    return value;
  };
  try {
    const result = invoke();
    if (isPromiseLike(result)) {
      return Promise.resolve(result).then(validate, (cause: unknown) => {
        throw transportFailure(cause);
      });
    }
    return validate(result);
  } catch (cause: unknown) {
    if (cause instanceof RouteClipboardError) throw cause;
    throw transportFailure(cause);
  }
}

function admitContext(
  route: RouteEvidence,
  operation: RouteClipboardOperation,
  context: unknown,
): RouteClipboardOperationContext {
  if (!isValidContext(context, operation)) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_CONTEXT_INVALID");
  }
  try {
    const candidate = context;
    const contextRoute = candidate.route;
    if (
      contextRoute === null ||
      contextRoute.routeId !== route.routeId ||
      contextRoute.routeGeneration !== route.routeGeneration
    ) {
      throw new RouteClipboardError("SYTUI_CLIPBOARD_ROUTE_STALE");
    }
    return Object.freeze({
      operation,
      signal: candidate.signal,
      route: Object.freeze({
        routeId: contextRoute.routeId,
        routeGeneration: contextRoute.routeGeneration,
      }),
      privacy: candidate.privacy,
      userGesture: candidate.userGesture,
    });
  } catch (cause: unknown) {
    if (cause instanceof RouteClipboardError) throw cause;
    throw new RouteClipboardError("SYTUI_CLIPBOARD_CONTEXT_INVALID");
  }
}

function validateRoute(route: RouteEvidence): RouteEvidence {
  const result = validateContractValue("RouteEvidence", route);
  if (!result.ok) throw new RouteClipboardError("SYTUI_CLIPBOARD_ROUTE_INVALID");
  return Object.freeze({
    routeId: route.routeId,
    routeGeneration: route.routeGeneration,
    observedAt: route.observedAt,
    topology: Object.freeze(
      route.topology.map((hop) =>
        Object.freeze({
          kind: hop.kind,
          name: hop.name,
          version: hop.version,
          configurationHash: hop.configurationHash,
        }),
      ),
    ),
  });
}

function validateMaxBytes(maxBytes: number): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_OSC52_MAX_BYTES) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PAYLOAD_LIMIT");
  }
  return maxBytes;
}

function normalizePolicy(
  policy: RouteScopedClipboardPolicy | undefined,
): Required<RouteScopedClipboardPolicy> {
  return Object.freeze({
    allowNativeRead: policy?.allowNativeRead ?? true,
    allowNativeWrite: policy?.allowNativeWrite ?? true,
    allowOsc52Read: policy?.allowOsc52Read ?? false,
    allowOsc52Write: policy?.allowOsc52Write ?? false,
    allowPrivateOsc52: policy?.allowPrivateOsc52 ?? false,
  });
}

function encodeRoutePayload(route: RouteEvidence, payload: readonly number[]): Uint8Array {
  if (!route.topology.some((hop) => hop.kind === "tmux")) return Uint8Array.from(payload);
  return Uint8Array.from([...DCS, ...TEXT_ENCODER.encode("tmux;"), ESC, ...payload, ...ST]);
}

function boundedUtf8(text: string, maxBytes: number): Uint8Array {
  if (!isWellFormedUtf16(text)) {
    throw new RouteClipboardError("SYTUI_CLIPBOARD_PAYLOAD_INVALID");
  }
  const bytes = TEXT_ENCODER.encode(text);
  if (bytes.length > maxBytes) throw new RouteClipboardError("SYTUI_CLIPBOARD_PAYLOAD_LIMIT");
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const value = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    output += BASE64[(value >>> 18) & 0x3f];
    output += BASE64[(value >>> 12) & 0x3f];
    output += second === undefined ? "=" : BASE64[(value >>> 6) & 0x3f];
    output += third === undefined ? "=" : BASE64[value & 0x3f];
  }
  return output;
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

function isPromiseLike<Value>(value: unknown): value is PromiseLike<Value> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function isValidContext(
  value: unknown,
  operation: RouteClipboardOperation,
): value is RouteClipboardOperationContext {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    const context = value as {
      readonly operation?: unknown;
      readonly signal?: unknown;
      readonly route?: unknown;
      readonly privacy?: unknown;
      readonly userGesture?: unknown;
    };
    if (context.operation !== operation || !isAbortSignal(context.signal)) return false;
    if (context.privacy !== "public" && context.privacy !== "private") return false;
    if (typeof context.userGesture !== "boolean") return false;
    return context.route === null || isRouteIdentity(context.route);
  } catch {
    return false;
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

function isRouteIdentity(value: unknown): value is RouteClipboardIdentity {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  try {
    const route = value as { readonly routeId?: unknown; readonly routeGeneration?: unknown };
    return (
      typeof route.routeId === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,127}$/u.test(route.routeId) &&
      typeof route.routeGeneration === "string" &&
      /^(?:0|[1-9][0-9]*)$/u.test(route.routeGeneration) &&
      route.routeGeneration.length <= 20 &&
      BigInt(route.routeGeneration) <= UINT64_MAX
    );
  } catch {
    return false;
  }
}

function transportFailure(cause: unknown): RouteClipboardError {
  if (cause instanceof RouteClipboardError) return cause;
  return new RouteClipboardError("SYTUI_CLIPBOARD_TRANSPORT_FAILED");
}

function boundedReason(reason: string): string {
  return `<redacted:length=${reason.length}>`;
}
