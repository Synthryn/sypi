import {
  ACCESSIBILITY_BRIDGE_REVISION,
  decodeAccessibilityBridgeMessage,
  type AccessibilityBridgeActionReceipt,
  type AccessibilityBridgeProjection,
} from "@sytui/core";
import {
  contractSuccess,
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
  type JsonObject,
  type JsonValue,
  type BridgeAction,
} from "@sytui/spec";
import {
  AccessibilityNativeHostError,
  createOptionalAccessibilityHost,
  type AccessibilityHostUnavailable,
  type AccessibilityNativeHost,
  type AccessibilityNativeHostContractRevision,
  type AccessibilityNativeHostOptions,
  type AccessibilityNativeHostResult,
  type AccessibilityNativeHostSnapshotMessage,
  type AccessibilityNativeHostTransport,
} from "./accessibility-host.ts";

/** The host-neutral wire envelope used by the optional line transport. */
export const ACCESSIBILITY_LINE_PROTOCOL = "sytui.accessibility" as const;
export const ACCESSIBILITY_LINE_PROTOCOL_REVISION = "0.1" as const;

export type AccessibilityLineProtocolRevision = typeof ACCESSIBILITY_LINE_PROTOCOL_REVISION;

export interface AccessibilityLineTransportLimits {
  /** Maximum UTF-8 bytes in one complete line, excluding its line feed. */
  readonly maxLineBytes: number;
  /** Maximum UTF-8 bytes retained while a caller is assembling a partial line. */
  readonly maxBufferedBytes: number;
  /** Maximum complete lines accepted from one feed call. */
  readonly maxLinesPerFeed: number;
}

export const DEFAULT_ACCESSIBILITY_LINE_TRANSPORT_LIMITS: AccessibilityLineTransportLimits =
  Object.freeze({
    maxLineBytes: 1_048_576,
    maxBufferedBytes: 1_048_576,
    maxLinesPerFeed: 64,
  });

export interface AccessibilityLineTransportOptions {
  /** Receives one canonical JSON line without its trailing line feed. */
  readonly writeLine: (line: string) => void | Promise<void>;
  /** Optional writer teardown hook. It is called at most once. */
  readonly close?: () => void | Promise<void>;
  readonly bridgeRevision?: string;
  /** Defaults to the current accessibility contract; the peer must accept it exactly. */
  readonly accessibilityContractRevision?: AccessibilityNativeHostContractRevision;
  readonly limits?: Partial<AccessibilityLineTransportLimits>;
}

export type AccessibilityLineNegotiationState = "accepted" | "pending" | "rejected";

export interface AccessibilityLineHello {
  readonly kind: "hello";
  readonly protocol: typeof ACCESSIBILITY_LINE_PROTOCOL;
  readonly protocolRevision: AccessibilityLineProtocolRevision;
  readonly bridgeRevisions: readonly string[];
  readonly accessibilityContractRevisions: readonly AccessibilityNativeHostContractRevision[];
}

export interface AccessibilityLineHelloReceipt {
  readonly kind: "hello-accepted";
  readonly protocol: typeof ACCESSIBILITY_LINE_PROTOCOL;
  readonly protocolRevision: AccessibilityLineProtocolRevision;
  readonly bridgeRevision: typeof ACCESSIBILITY_BRIDGE_REVISION;
  readonly accessibilityContractRevision: AccessibilityNativeHostContractRevision;
}

export type AccessibilityLineInput =
  | Readonly<{ readonly kind: "hello"; readonly hello: AccessibilityLineHello }>
  | Readonly<{
      readonly kind: "bridge";
      readonly message: AccessibilityBridgeMessageForLine;
    }>;

/** Bridge messages accepted after the line protocol envelope is removed. */
export type AccessibilityBridgeMessageForLine =
  | AccessibilityBridgeActionMessageForLine
  | AccessibilityBridgeResyncMessageForLine;

export interface AccessibilityBridgeActionMessageForLine {
  readonly bridgeRevision: typeof ACCESSIBILITY_BRIDGE_REVISION;
  readonly kind: "action";
  readonly action: BridgeAction;
  readonly projectionEpoch: string;
  readonly projectionIdentity: string;
}

export interface AccessibilityBridgeResyncMessageForLine {
  readonly bridgeRevision: typeof ACCESSIBILITY_BRIDGE_REVISION;
  readonly kind: "resync";
  readonly sessionGeneration?: string;
}

export interface AccessibilityLineTransport extends AccessibilityNativeHostTransport {
  readonly accessibilityContractRevision: AccessibilityNativeHostContractRevision;
  readonly protocol: typeof ACCESSIBILITY_LINE_PROTOCOL;
  readonly protocolRevision: AccessibilityLineProtocolRevision;
  readonly limits: AccessibilityLineTransportLimits;
  readonly negotiation: AccessibilityLineNegotiationState;
  /** Send the transport capabilities before accepting peer messages. */
  announce(): Promise<void>;
  /** Parse one complete line without retaining caller-owned data. */
  receiveLine(line: string | Uint8Array): AccessibilityNativeHostResult<AccessibilityLineInput>;
  /** Feed arbitrary UTF-8 chunks; complete lines are dispatched in order. */
  feed(
    chunk: string | Uint8Array,
  ): Promise<readonly AccessibilityNativeHostResult<AccessibilityLineInput>[]>;
}

export interface AccessibilityLineHost {
  readonly host: AccessibilityNativeHost;
  readonly transport: AccessibilityLineTransport;
  receiveLine(
    line: string | Uint8Array,
  ): Promise<
    AccessibilityNativeHostResult<
      | AccessibilityBridgeProjection
      | AccessibilityBridgeActionReceipt
      | AccessibilityLineHelloReceipt
    >
  >;
  feed(
    chunk: string | Uint8Array,
  ): Promise<
    readonly AccessibilityNativeHostResult<
      | AccessibilityBridgeProjection
      | AccessibilityBridgeActionReceipt
      | AccessibilityLineHelloReceipt
    >[]
  >;
  close(): Promise<void>;
}

export interface AccessibilityLineHostAvailable {
  readonly outcome: "available";
  readonly host: AccessibilityLineHost;
}

export type OptionalAccessibilityLineHostResult =
  | AccessibilityLineHostAvailable
  | AccessibilityHostUnavailable;

interface LineTransportState {
  closed: boolean;
  announced: boolean;
  negotiation: AccessibilityLineNegotiationState;
  buffered: string;
  bufferedBytes: number;
  byteDecoderActive: boolean;
  closePromise: Promise<void> | null;
}

type NormalizedLineTransportOptions = ReturnType<typeof normalizeLineTransportOptions>;

/**
 * Create the host-neutral newline-delimited accessibility transport.
 *
 * The adapter deliberately owns no OS accessibility API. writeLine is an
 * injected boundary for a cooperating host process, pipe, or test harness.
 * Call announce and complete the peer hello before publishing a snapshot.
 */
export function createLineAccessibilityTransport(
  options: AccessibilityLineTransportOptions,
): AccessibilityLineTransport {
  const normalized = normalizeLineTransportOptions(options);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const state: LineTransportState = {
    closed: false,
    announced: false,
    negotiation: "pending",
    buffered: "",
    bufferedBytes: 0,
    byteDecoderActive: false,
    closePromise: null,
  };
  const receiveLine = (
    line: string | Uint8Array,
  ): AccessibilityNativeHostResult<AccessibilityLineInput> =>
    receiveLineTransport(line, state, normalized, decoder, encoder);
  const transport: AccessibilityLineTransport = Object.freeze({
    bridgeRevision: normalized.bridgeRevision,
    accessibilityContractRevision: normalized.accessibilityContractRevision,
    protocol: ACCESSIBILITY_LINE_PROTOCOL,
    protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
    limits: normalized.limits,
    get negotiation(): AccessibilityLineNegotiationState {
      return state.negotiation;
    },
    announce: () => announceLineTransport(state, normalized, encoder),
    send: (message: AccessibilityNativeHostSnapshotMessage) =>
      sendLineTransport(message, state, normalized, encoder),
    receiveLine,
    feed: (chunk: string | Uint8Array) =>
      feedLineTransport(chunk, state, normalized, decoder, encoder, receiveLine),
    close: () => closeLineTransport(state, normalized),
  });
  return transport;
}

function announceLineTransport(
  state: LineTransportState,
  normalized: NormalizedLineTransportOptions,
  encoder: TextEncoder,
): Promise<void> {
  if (state.closed)
    return Promise.reject(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"));
  if (state.announced) return Promise.resolve();
  state.announced = true;
  const hello: AccessibilityLineHello = Object.freeze({
    kind: "hello",
    protocol: ACCESSIBILITY_LINE_PROTOCOL,
    protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
    bridgeRevisions: Object.freeze([normalized.bridgeRevision]),
    accessibilityContractRevisions: Object.freeze([normalized.accessibilityContractRevision]),
  });
  return writeLine(hello, normalized.writeLine, encoder, normalized.limits).catch(
    (cause: unknown) => {
      state.negotiation = "rejected";
      throw cause instanceof AccessibilityNativeHostError
        ? cause
        : new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause);
    },
  );
}

function sendLineTransport(
  message: AccessibilityNativeHostSnapshotMessage,
  state: LineTransportState,
  normalized: NormalizedLineTransportOptions,
  encoder: TextEncoder,
): Promise<void> {
  if (state.closed)
    return Promise.reject(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"));
  if (state.negotiation !== "accepted") {
    return Promise.reject(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED"),
    );
  }
  const envelope = Object.freeze({
    protocol: ACCESSIBILITY_LINE_PROTOCOL,
    protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
    ...message,
  });
  return writeLine(envelope, normalized.writeLine, encoder, normalized.limits).catch(
    (cause: unknown) => {
      throw cause instanceof AccessibilityNativeHostError
        ? cause
        : new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause);
    },
  );
}

function receiveLineTransport(
  line: string | Uint8Array,
  state: LineTransportState,
  normalized: NormalizedLineTransportOptions,
  decoder: TextDecoder,
  encoder: TextEncoder,
): AccessibilityNativeHostResult<AccessibilityLineInput> {
  if (state.closed)
    return hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"));
  const text = decodeCompleteLine(line, decoder, encoder, normalized.limits);
  if (!text.ok) return text;
  return decodeAccessibilityLine(
    text.value,
    normalized,
    () => {
      state.negotiation = "accepted";
    },
    (nextState) => {
      state.negotiation = nextState;
    },
    state.negotiation,
  );
}

function feedLineTransport(
  chunk: string | Uint8Array,
  state: LineTransportState,
  normalized: NormalizedLineTransportOptions,
  decoder: TextDecoder,
  encoder: TextEncoder,
  receiveLine: (line: string | Uint8Array) => AccessibilityNativeHostResult<AccessibilityLineInput>,
): Promise<readonly AccessibilityNativeHostResult<AccessibilityLineInput>[]> {
  if (state.closed) {
    return Promise.resolve(
      Object.freeze([
        hostFailure<AccessibilityLineInput>(
          new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CLOSED"),
        ),
      ]),
    );
  }
  const decodedChunk = decodeChunk(
    chunk,
    decoder,
    encoder,
    () => {
      state.byteDecoderActive = true;
    },
    () => {
      state.byteDecoderActive = false;
    },
    state.byteDecoderActive,
    normalized.limits,
  );
  if (!decodedChunk.ok) return Promise.resolve(Object.freeze([decodedChunk]));
  const chunkBytes = encoder.encode(decodedChunk.value).byteLength;
  if (state.bufferedBytes + chunkBytes > normalized.limits.maxBufferedBytes) {
    state.buffered = "";
    state.bufferedBytes = 0;
    return Promise.resolve(
      Object.freeze([
        hostFailure<AccessibilityLineInput>(
          new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"),
        ),
      ]),
    );
  }
  state.buffered += decodedChunk.value;
  state.bufferedBytes += chunkBytes;
  const results: AccessibilityNativeHostResult<AccessibilityLineInput>[] = [];
  let lines = 0;
  while (lines < normalized.limits.maxLinesPerFeed) {
    const newline = state.buffered.indexOf("\n");
    if (newline < 0) break;
    const line = state.buffered.slice(0, newline);
    state.buffered = state.buffered.slice(newline + 1);
    state.bufferedBytes = encoder.encode(state.buffered).byteLength;
    lines += 1;
    results.push(receiveLine(line));
  }
  return Promise.resolve(Object.freeze(results));
}

function closeLineTransport(
  state: LineTransportState,
  normalized: NormalizedLineTransportOptions,
): Promise<void> {
  if (state.closePromise !== null) return state.closePromise;
  state.closed = true;
  state.negotiation = "rejected";
  state.buffered = "";
  state.bufferedBytes = 0;
  state.closePromise = (async () => {
    if (normalized.close === undefined) return;
    try {
      await normalized.close();
    } catch (cause: unknown) {
      throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause);
    }
  })();
  return state.closePromise;
}

export const createAccessibilityLineTransport = createLineAccessibilityTransport;

/** Bind a line transport to the validated bridge and action sink. */
export function createOptionalLineAccessibilityHost(
  options: Omit<AccessibilityNativeHostOptions, "transport"> &
    Readonly<{ readonly line: AccessibilityLineTransportOptions }>,
): OptionalAccessibilityLineHostResult {
  let transport: AccessibilityLineTransport;
  try {
    transport = createLineAccessibilityTransport(options.line);
  } catch (cause: unknown) {
    return Object.freeze({
      outcome: "unavailable" as const,
      reason: "transport-invalid" as const,
      error: new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE", cause),
    });
  }
  const available = createOptionalAccessibilityHost({
    sessionGeneration: options.sessionGeneration,
    transport,
    ...(options.actionSink === undefined ? {} : { actionSink: options.actionSink }),
  });
  if (available.outcome === "unavailable") {
    return available;
  }
  const host = available.host;
  const lineHost: AccessibilityLineHost = Object.freeze({
    host,
    transport,
    receiveLine: async (line: string | Uint8Array) => {
      const decoded = transport.receiveLine(line);
      return dispatchLineInput(decoded, host, transport.accessibilityContractRevision);
    },
    feed: async (chunk: string | Uint8Array) => {
      const decoded = await transport.feed(chunk);
      const results: AccessibilityNativeHostResult<
        | AccessibilityBridgeProjection
        | AccessibilityBridgeActionReceipt
        | AccessibilityLineHelloReceipt
      >[] = [];
      for (const input of decoded) {
        results.push(await dispatchLineInput(input, host, transport.accessibilityContractRevision));
      }
      return Object.freeze(results);
    },
    close: () => host.close(),
  });
  return Object.freeze({ outcome: "available" as const, host: lineHost });
}

export function createLineAccessibilityHost(
  options: Omit<AccessibilityNativeHostOptions, "transport"> &
    Readonly<{ readonly line: AccessibilityLineTransportOptions }>,
): AccessibilityLineHost {
  const result = createOptionalLineAccessibilityHost(options);
  if (result.outcome === "available") return result.host;
  throw result.error;
}

export const createAccessibilityLineHost = createLineAccessibilityHost;

function normalizeLineTransportOptions(options: AccessibilityLineTransportOptions): Readonly<{
  readonly writeLine: (line: string) => void | Promise<void>;
  readonly close: (() => void | Promise<void>) | undefined;
  readonly bridgeRevision: string;
  readonly accessibilityContractRevision: AccessibilityNativeHostContractRevision;
  readonly limits: AccessibilityLineTransportLimits;
}> {
  if (options === null || typeof options !== "object") {
    throw new Error("line accessibility transport options must be an object");
  }
  if (typeof options.writeLine !== "function") {
    throw new Error("line accessibility transport requires a writeLine function");
  }
  if (options.close !== undefined && typeof options.close !== "function") {
    throw new Error("line accessibility transport close hook is invalid");
  }
  const bridgeRevision = options.bridgeRevision ?? ACCESSIBILITY_BRIDGE_REVISION;
  if (typeof bridgeRevision !== "string" || bridgeRevision.length === 0) {
    throw new Error("line accessibility transport bridge revision is invalid");
  }
  const accessibilityContractRevision = options.accessibilityContractRevision ?? "0.4";
  if (!isAccessibilityContractRevision(accessibilityContractRevision)) {
    throw new Error("line accessibility transport contract revision is invalid");
  }
  const limits = normalizeAccessibilityLineLimits(options.limits);
  return Object.freeze({
    writeLine: options.writeLine,
    close: options.close,
    bridgeRevision,
    accessibilityContractRevision,
    limits,
  });
}

function normalizeAccessibilityLineLimits(
  value: Partial<AccessibilityLineTransportLimits> | undefined,
): AccessibilityLineTransportLimits {
  const candidate = value ?? {};
  const maxLineBytes =
    candidate.maxLineBytes ?? DEFAULT_ACCESSIBILITY_LINE_TRANSPORT_LIMITS.maxLineBytes;
  const maxBufferedBytes =
    candidate.maxBufferedBytes ?? DEFAULT_ACCESSIBILITY_LINE_TRANSPORT_LIMITS.maxBufferedBytes;
  const maxLinesPerFeed =
    candidate.maxLinesPerFeed ?? DEFAULT_ACCESSIBILITY_LINE_TRANSPORT_LIMITS.maxLinesPerFeed;
  if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 256 || maxLineBytes > 16_777_216) {
    throw new Error("line accessibility maxLineBytes must be between 256 and 16777216");
  }
  if (
    !Number.isSafeInteger(maxBufferedBytes) ||
    maxBufferedBytes < maxLineBytes ||
    maxBufferedBytes > 16_777_216
  ) {
    throw new Error("line accessibility maxBufferedBytes must contain maxLineBytes");
  }
  if (!Number.isSafeInteger(maxLinesPerFeed) || maxLinesPerFeed < 1 || maxLinesPerFeed > 256) {
    throw new Error("line accessibility maxLinesPerFeed must be between 1 and 256");
  }
  return Object.freeze({ maxLineBytes, maxBufferedBytes, maxLinesPerFeed });
}

function writeLine(
  value: AccessibilityLineHello | AccessibilityNativeHostSnapshotMessage,
  write: (line: string) => void | Promise<void>,
  encoder: TextEncoder,
  limits: AccessibilityLineTransportLimits,
): Promise<void> {
  const envelope: unknown = isHello(value)
    ? { ...value }
    : Object.freeze({
        protocol: ACCESSIBILITY_LINE_PROTOCOL,
        protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
        ...value,
      });
  const normalized = normalizeJsonValue(envelope);
  if (!normalized.ok) {
    return Promise.reject(
      new AccessibilityNativeHostError(
        "SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED",
        normalized.error,
      ),
    );
  }
  let line: string;
  try {
    line = serializeCanonicalJson(normalized.value);
  } catch (cause: unknown) {
    return Promise.reject(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED", cause),
    );
  }
  if (encoder.encode(line).byteLength > limits.maxLineBytes) {
    return Promise.reject(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"));
  }
  return Promise.resolve()
    .then(() => write(line))
    .then(() => undefined)
    .catch((cause: unknown) => {
      if (cause instanceof AccessibilityNativeHostError) throw cause;
      throw new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE", cause);
    });
}

function decodeCompleteLine(
  line: string | Uint8Array,
  decoder: TextDecoder,
  encoder: TextEncoder,
  limits: AccessibilityLineTransportLimits,
): AccessibilityNativeHostResult<string> {
  let text: string;
  try {
    text = typeof line === "string" ? line : decoder.decode(line, { stream: false });
  } catch (cause: unknown) {
    return hostFailure(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED", cause),
    );
  }
  if (text.endsWith("\r")) text = text.slice(0, -1);
  if (text.length === 0 || text.includes("\n") || text.includes("\r")) {
    return hostFailure(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED"),
    );
  }
  if (encoder.encode(text).byteLength > limits.maxLineBytes) {
    return hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"));
  }
  return contractSuccess(text);
}

function decodeChunk(
  chunk: string | Uint8Array,
  decoder: TextDecoder,
  encoder: TextEncoder,
  markByteMode: () => void,
  clearByteMode: () => void,
  byteMode: boolean,
  limits: AccessibilityLineTransportLimits,
): AccessibilityNativeHostResult<string> {
  const rawBytes = typeof chunk === "string" ? encoder.encode(chunk).byteLength : chunk.byteLength;
  if (rawBytes > limits.maxBufferedBytes) {
    return hostFailure(new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT"));
  }
  try {
    if (typeof chunk === "string") {
      if (byteMode) {
        decoder.decode();
        clearByteMode();
      }
      return contractSuccess(chunk);
    }
    markByteMode();
    return contractSuccess(decoder.decode(chunk, { stream: true }));
  } catch (cause: unknown) {
    return hostFailure(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED", cause),
    );
  }
}

function decodeAccessibilityLine(
  text: string,
  normalized: Readonly<{
    readonly bridgeRevision: string;
    readonly accessibilityContractRevision: AccessibilityNativeHostContractRevision;
  }>,
  acceptNegotiation: () => void,
  rejectNegotiation: (state: AccessibilityLineNegotiationState) => void,
  negotiation: AccessibilityLineNegotiationState,
): AccessibilityNativeHostResult<AccessibilityLineInput> {
  const parsed = parseJsonStrict(text);
  if (!parsed.ok) return lineProtocolFailure(parsed.error);
  const object = jsonObject(parsed.value);
  if (object === null) return lineProtocolFailure();
  if (object.kind === "hello") {
    const hello = parseAccessibilityLineHello(object);
    if (!hello.ok) {
      rejectNegotiation("rejected");
      return hello;
    }
    if (
      !hello.value.bridgeRevisions.includes(normalized.bridgeRevision) ||
      !hello.value.accessibilityContractRevisions.includes(normalized.accessibilityContractRevision)
    ) {
      rejectNegotiation("rejected");
      return hostFailure(
        new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED"),
      );
    }
    acceptNegotiation();
    return contractSuccess(Object.freeze({ kind: "hello" as const, hello: hello.value }));
  }
  if (negotiation !== "accepted") {
    return hostFailure(
      new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED"),
    );
  }
  if (object.protocol !== ACCESSIBILITY_LINE_PROTOCOL) return lineProtocolFailure();
  if (object.protocolRevision !== ACCESSIBILITY_LINE_PROTOCOL_REVISION) {
    return lineProtocolFailure();
  }
  if (object.kind !== "action" && object.kind !== "resync") return lineProtocolFailure();
  const allowedKeys =
    object.kind === "action"
      ? [
          "action",
          "bridgeRevision",
          "kind",
          "projectionEpoch",
          "projectionIdentity",
          "protocol",
          "protocolRevision",
        ]
      : ["bridgeRevision", "kind", "protocol", "protocolRevision", "sessionGeneration"];
  if (!hasOnlyLineKeys(object, allowedKeys)) return lineProtocolFailure();
  const bridgeValue: JsonObject =
    object.kind === "action"
      ? {
          bridgeRevision: object.bridgeRevision,
          kind: "action",
          action: object.action,
          projectionEpoch: object.projectionEpoch,
          projectionIdentity: object.projectionIdentity,
        }
      : {
          bridgeRevision: object.bridgeRevision,
          kind: "resync",
          ...(object.sessionGeneration === undefined
            ? {}
            : { sessionGeneration: object.sessionGeneration }),
        };
  const decoded = decodeAccessibilityBridgeMessage(bridgeValue);
  if (!decoded.ok || decoded.value.kind === "snapshot") {
    return lineProtocolFailure(decoded.ok ? undefined : decoded.error);
  }
  return contractSuccess(Object.freeze({ kind: "bridge" as const, message: decoded.value }));
}

function parseAccessibilityLineHello(
  object: JsonObject,
): AccessibilityNativeHostResult<AccessibilityLineHello> {
  if (
    !hasOnlyLineKeys(object, [
      "accessibilityContractRevisions",
      "bridgeRevisions",
      "kind",
      "protocol",
      "protocolRevision",
    ]) ||
    object.protocol !== ACCESSIBILITY_LINE_PROTOCOL ||
    object.protocolRevision !== ACCESSIBILITY_LINE_PROTOCOL_REVISION
  ) {
    return lineProtocolFailure();
  }
  const bridgeRevisions = stringArray(object.bridgeRevisions, 1, 8);
  const accessibilityContractRevisions = stringArray(object.accessibilityContractRevisions, 1, 4);
  if (bridgeRevisions === null || accessibilityContractRevisions === null) {
    return lineProtocolFailure();
  }
  const supportedContracts = accessibilityContractRevisions.filter(isAccessibilityContractRevision);
  if (supportedContracts.length !== accessibilityContractRevisions.length) {
    return lineProtocolFailure();
  }
  return contractSuccess(
    Object.freeze({
      kind: "hello" as const,
      protocol: ACCESSIBILITY_LINE_PROTOCOL,
      protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
      bridgeRevisions: Object.freeze([...bridgeRevisions]),
      accessibilityContractRevisions: Object.freeze([...supportedContracts]),
    }),
  );
}

function dispatchLineInput(
  input: AccessibilityNativeHostResult<AccessibilityLineInput>,
  host: AccessibilityNativeHost,
  accessibilityContractRevision: AccessibilityNativeHostContractRevision,
): Promise<
  AccessibilityNativeHostResult<
    AccessibilityBridgeProjection | AccessibilityBridgeActionReceipt | AccessibilityLineHelloReceipt
  >
> {
  if (!input.ok) return Promise.resolve(input);
  if (input.value.kind === "hello") {
    return Promise.resolve(
      contractSuccess<AccessibilityLineHelloReceipt>(
        Object.freeze({
          kind: "hello-accepted",
          protocol: ACCESSIBILITY_LINE_PROTOCOL,
          protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision,
        }),
      ),
    );
  }
  return host.receive(input.value.message);
}

function lineProtocolFailure(cause?: unknown): AccessibilityNativeHostResult<never> {
  return hostFailure(
    new AccessibilityNativeHostError("SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED", cause),
  );
}

function jsonObject(value: JsonValue): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyLineKeys(object: JsonObject, keys: readonly string[]): boolean {
  const allowed = new Set<string>(keys);
  return Object.keys(object).every((key) => allowed.has(key));
}

function stringArray(
  value: JsonValue | undefined,
  minimum: number,
  maximum: number,
): string[] | null {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) return null;
  const values: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) return null;
    seen.add(entry);
    values.push(entry);
  }
  return values;
}

function isHello(
  value: AccessibilityLineHello | AccessibilityNativeHostSnapshotMessage,
): value is AccessibilityLineHello {
  return value.kind === "hello";
}

function hostFailure<Value>(
  error: AccessibilityNativeHostError,
): AccessibilityNativeHostResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function isAccessibilityContractRevision(
  value: unknown,
): value is AccessibilityNativeHostContractRevision {
  return value === "0.2" || value === "0.3" || value === "0.4";
}
