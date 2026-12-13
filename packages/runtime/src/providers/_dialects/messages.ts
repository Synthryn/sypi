import { createParser } from "eventsource-parser";
import { encodeRpcNotification, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";

import { FILES_BETA, referencesFile } from "../anthropic/image-files.ts";

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_EVENTS = 4096;
const MAX_BLOCKS = 256;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_TOOL_INPUT_BYTES = 1_048_576;
const KNOWN_EVENTS = new Set([
  "message_start",
  "content_block_start",
  "content_block_delta",
  "content_block_stop",
  "message_delta",
  "message_stop",
  "ping",
  "error",
]);

// As Claude Code sends it; per OMP anthropic-wire.ts (not in published Anthropic docs).
const COMPACTION_BETA = "compact-2026-09-04";

export interface MessagesSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

/** Messages API fields other than the explicitly selected model and stream flag. */
interface MessagesRequest {
  readonly selection: MessagesSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
  /** Gets the whole thinking text of the block being streamed; never shown to the person. */
  readonly onReasoning?: (text: string) => void;
  /** Fed each piece of tool-call input as it streams in; never shown to the person. */
  readonly onToolInput?: (text: string) => void;
}

interface MessagesRawEvent {
  readonly type: string;
  readonly sseEvent: string | null;
  readonly id: string | null;
  /** Exact SSE data payload after the protocol's multi-line joining rule. */
  readonly data: string;
  /** Parsed native provider event, including opaque fields. */
  readonly payload: ControlObject | null;
}

interface MessagesToolCall {
  readonly index: number;
  readonly id: string;
  readonly name: string;
  readonly input: ControlObject;
}

type MessagesError =
  | { readonly kind: "provider"; readonly type: string; readonly message?: string }
  | {
      readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
      readonly status: number;
    }
  | {
      readonly kind: "transport" | "protocol" | "cancelled";
      readonly phase?: "request" | "stream";
      readonly reason?: string;
      readonly status?: number;
    }
  | { readonly kind: "cancelled-before-send" };

interface ResultBase {
  readonly provider: "anthropic-messages";
  readonly accountId: string;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: readonly MessagesToolCall[];
  readonly message: ControlObject | null;
  readonly usage: ControlObject | null;
  readonly events: readonly MessagesRawEvent[];
}

export type MessagesResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: Extract<MessagesError, { kind: "provider" }>;
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: Extract<
        MessagesError,
        { kind: "unauthorized" | "rate-limited" | "http" | "redirect" }
      >;
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: Extract<MessagesError, { kind: "transport" | "protocol" | "cancelled" }>;
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: { readonly kind: "cancelled-before-send" };
    });

interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

interface MutableBlock {
  readonly index: number;
  readonly type: string;
  readonly native: Record<string, ControlValue>;
  id?: string;
  name?: string;
  partialJson: string;
  partialJsonSeen: boolean;
  signatureDeltaSeen: boolean;
  stopped: boolean;
}

interface StreamState {
  readonly selection: PinnedSelection;
  readonly projectProgress: (text: string, complete?: boolean) => boolean;
  readonly onReasoning: ((text: string) => void) | undefined;
  readonly onToolInput: ((text: string) => void) | undefined;
  readonly events: MessagesRawEvent[];
  readonly blocks: Map<number, MutableBlock>;
  messageStart?: ControlObject;
  messageDelta?: ControlObject;
  usage?: Record<string, ControlValue>;
  textBytes: number;
  messageStopped: boolean;
}

class MessagesProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function protocolError(reason: string): never {
  throw new MessagesProtocolError(reason);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown, label: string, max = 256): string {
  let hasControl = false;
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
  }
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    hasControl
  ) {
    throw new TypeError(`${label} must be a non-empty bounded string`);
  }
  return value;
}

function pinSelection(selection: MessagesSelection): PinnedSelection {
  if (selection === null || typeof selection !== "object") {
    throw new TypeError("provider selection is required");
  }
  const fields = selection as unknown as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null) ||
    keys.length !== 3 ||
    !["accountId", "apiKey", "model"].every((key) => keys.includes(key))
  ) {
    throw new TypeError("provider selection must explicitly identify account, API key, and model");
  }
  const selected = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(fields, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("provider selection must contain data values");
    }
    return descriptor.value;
  };
  const accountId = text(selected("accountId"), "account identity");
  const apiKey = text(selected("apiKey"), "API key", 8192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) {
    throw new TypeError("API key must be a visible ASCII header value");
  }
  const model = text(selected("model"), "model");
  if (reflectsSelectedCredential(accountId, apiKey) || reflectsSelectedCredential(model, apiKey)) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({ accountId, apiKey, model });
}

export function serializeMessagesRequestBody(
  body: ControlObject,
  model: string,
  apiKey: string,
): string {
  const original = parseRpcEnvelope(encodeRpcNotification("provider.messages.snapshot", body));
  if (original.kind !== "notification" || !object(original.params)) {
    throw new TypeError("Messages request body must be a bounded JSON object");
  }
  const fields = original.params as ControlObject;
  if (!Array.isArray(fields["messages"]) || fields["messages"].length === 0) {
    throw new TypeError("Messages request requires canonical messages");
  }
  const maxTokens = fields["max_tokens"];
  if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 1) {
    throw new TypeError("Messages request requires a positive max_tokens value");
  }
  if (
    [
      "model",
      "stream",
      "apiKey",
      "api_key",
      "accountId",
      "account_id",
      "authorization",
      "x-api-key",
    ].some((key) => Object.hasOwn(fields, key))
  ) {
    throw new TypeError(
      "model, stream, and credential identity are selected outside the request body",
    );
  }
  if (payloadReflectsCredential(fields, apiKey)) {
    throw new TypeError("Messages request must not contain the selected credential");
  }
  const payload = Object.assign(Object.create(null), fields, {
    model,
    stream: true,
  }) as ControlObject;
  const encoded = parseRpcEnvelope(encodeRpcNotification("provider.messages.snapshot", payload));
  if (encoded.kind !== "notification" || !object(encoded.params)) {
    throw new TypeError("Messages request body must be a bounded JSON object");
  }
  const result = JSON.stringify(encoded.params);
  if (result === undefined) throw new TypeError("Messages request body must be JSON data");
  return result;
}

function payloadReflectsCredential(value: ControlValue, apiKey: string): boolean {
  if (typeof value === "string") return reflectsSelectedCredential(value, apiKey);
  if (Array.isArray(value)) return value.some((entry) => payloadReflectsCredential(entry, apiKey));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(
      ([key, entry]) =>
        reflectsSelectedCredential(key, apiKey) ||
        (entry !== undefined && payloadReflectsCredential(entry, apiKey)),
    );
  }
  return false;
}

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asText(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requiredText(value: ControlValue | undefined, reason = "malformed-event"): string {
  let hasControl = false;
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
  }
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || hasControl) {
    protocolError(reason);
  }
  return value;
}

function boundedIndex(value: ControlValue | undefined): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= MAX_BLOCKS
  ) {
    protocolError("invalid-content-block-index");
  }
  return value;
}

function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function oneLineJson(value: string): string {
  let quoted = false;
  let escaped = false;
  let result = "";
  for (const character of value) {
    if (quoted) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') {
      quoted = true;
      result += character;
    } else {
      result += character === "\n" || character === "\r" ? " " : character;
    }
  }
  return result;
}

function addTextBytes(state: StreamState, value: string): void {
  state.textBytes += bytes(value);
  if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
}

function parsedObject(data: string): ControlObject {
  let parsed: ControlValue;
  try {
    parsed = parseControlFrame(new TextEncoder().encode(`${data}\n`)).value;
  } catch {
    protocolError("malformed-event-data");
  }
  if (!isObject(parsed)) protocolError("event-payload-not-object");
  return parsed;
}

function contentBlocks(state: StreamState): readonly ControlObject[] {
  return [...state.blocks.values()]
    .toSorted((left, right) => left.index - right.index)
    .map((block) => block.native as ControlObject);
}

function messageValue(state: StreamState): ControlObject | null {
  const initial = state.messageStart;
  if (!initial) return null;
  const message = Object.assign(Object.create(null), initial, {
    content: contentBlocks(state),
    ...(state.messageDelta === undefined ? {} : state.messageDelta),
    ...(state.usage === undefined ? {} : { usage: state.usage }),
  }) as ControlObject;
  return freezeTree(message);
}

function partialText(state: StreamState): string {
  return [...state.blocks.values()]
    .toSorted((left, right) => left.index - right.index)
    .filter((block) => block.type === "text")
    .map((block) => asText(block.native["text"]) ?? "")
    .join("");
}

function resultBase(
  state: StreamState,
  textValue: string,
  toolCalls: readonly MessagesToolCall[] = [],
): ResultBase {
  return {
    provider: "anthropic-messages",
    accountId: reflectsSelectedCredential(state.selection.accountId, state.selection.apiKey)
      ? ""
      : state.selection.accountId,
    model: reflectsSelectedCredential(state.selection.model, state.selection.apiKey)
      ? ""
      : state.selection.model,
    text: textValue,
    toolCalls: Object.freeze([...toolCalls]),
    message: messageValue(state),
    usage: state.usage === undefined ? null : freezeTree(state.usage as ControlObject),
    events: Object.freeze([...state.events]),
  };
}

function failure(
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "cancelled",
  error: MessagesError,
): MessagesResult {
  const apiKey = state.selection.apiKey;
  const safeBlocks: ControlObject[] = [];
  for (const block of [...state.blocks.values()].toSorted(
    (left, right) => left.index - right.index,
  )) {
    if (payloadReflectsCredential(block.native, apiKey)) continue;
    if (block.type === "tool_use" && !block.stopped) continue;
    const native = { ...block.native };
    const field =
      block.type === "text" ? "text" : block.type === "thinking" ? "thinking" : undefined;
    if (field !== undefined) {
      let safe = "";
      createSafeProgress(apiKey, (value) => {
        safe = value;
      })(asText(native[field]) ?? "", block.type === "thinking" && block.stopped);
      if (block.type === "thinking" && safe !== native[field]) continue;
      native[field] = safe;
    } else if (!block.stopped) {
      continue;
    }
    safeBlocks.push(native);
  }
  const usage: Record<string, ControlValue> = Object.create(null) as Record<string, ControlValue>;
  for (const field of [
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
  ]) {
    const count = state.usage?.[field];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
      usage[field] = count;
  }
  const initial = state.messageStart;
  const message =
    initial === undefined
      ? null
      : { ...initial, ...state.messageDelta, content: safeBlocks, usage };
  const joinedText = safeBlocks
    .filter((block) => block["type"] === "text")
    .map((block) => asText(block["text"]) ?? "")
    .join("");
  let safeText = "";
  createSafeProgress(apiKey, (value) => {
    safeText = value;
  })(joinedText);
  return freezeTree({
    provider: "anthropic-messages",
    accountId: reflectsSelectedCredential(state.selection.accountId, state.selection.apiKey)
      ? ""
      : state.selection.accountId,
    model: reflectsSelectedCredential(state.selection.model, state.selection.apiKey)
      ? ""
      : state.selection.model,
    text: safeText,
    toolCalls: [],
    message: message !== null && payloadReflectsCredential(message, apiKey) ? null : message,
    usage: state.usage === undefined ? null : usage,
    // Raw content events can reconstruct unfinished or refused assembled values.
    events: state.events.filter((event) => !event.type.startsWith("content_block_")),
    status,
    error,
  }) as MessagesResult;
}

function validateBlock(
  raw: ControlValue | undefined,
  index: number,
  state: StreamState,
): MutableBlock {
  if (!isObject(raw)) protocolError("malformed-content-block");
  const type = requiredText(raw["type"], "malformed-content-block-type");
  const native = Object.assign(Object.create(null), raw) as Record<string, ControlValue>;
  const block: MutableBlock = {
    index,
    type,
    native,
    partialJson: "",
    partialJsonSeen: false,
    signatureDeltaSeen: false,
    stopped: false,
  };
  if (type === "text") {
    if (typeof native["text"] !== "string") protocolError("malformed-text-block");
    addTextBytes(state, native["text"]);
  } else if (type === "thinking") {
    if (typeof native["thinking"] !== "string") protocolError("malformed-thinking-block");
    addTextBytes(state, native["thinking"]);
  } else if (type === "tool_use") {
    block.id = requiredText(native["id"], "malformed-tool-use-id");
    block.name = requiredText(native["name"], "malformed-tool-use-name");
    if (!isObject(native["input"])) protocolError("malformed-tool-use-input");
  }
  return block;
}

function setUsage(state: StreamState, usage: ControlValue | undefined): void {
  if (usage === undefined) return;
  if (!isObject(usage)) protocolError("malformed-usage");
  // message_delta usage is cumulative: latest fields replace earlier values, never add.
  state.usage = Object.assign(Object.create(null), state.usage, usage) as Record<
    string,
    ControlValue
  >;
}

function finalizeToolInput(block: MutableBlock, apiKey: string): ControlObject {
  const initial = block.native["input"];
  if (!isObject(initial)) protocolError("malformed-tool-use-input");
  if (!block.partialJsonSeen) return initial;
  if (Object.keys(initial).length !== 0) protocolError("conflicting-tool-use-input");
  let parsed: ControlValue;
  try {
    // JSON whitespace may span lines; the bounded control parser accepts one LF-delimited value.
    parsed = parseControlFrame(
      new TextEncoder().encode(`${oneLineJson(block.partialJson)}\n`),
    ).value;
  } catch {
    protocolError("malformed-tool-input-json");
  }
  if (!isObject(parsed)) protocolError("tool-input-not-object");
  if (payloadReflectsCredential(parsed, apiKey)) protocolError("credential-reflected-in-response");
  block.native["input"] = parsed;
  return parsed;
}

function completedToolCalls(state: StreamState): readonly MessagesToolCall[] {
  const calls: MessagesToolCall[] = [];
  for (const block of [...state.blocks.values()].toSorted(
    (left, right) => left.index - right.index,
  )) {
    if (block.type !== "tool_use") continue;
    if (!block.stopped || !block.id || !block.name || !isObject(block.native["input"])) {
      protocolError("incomplete-tool-use");
    }
    calls.push(
      Object.freeze({
        index: block.index,
        id: block.id,
        name: block.name,
        input: block.native["input"],
      }),
    );
  }
  return Object.freeze(calls);
}

function processEvent(
  state: StreamState,
  event: {
    readonly data: string;
    readonly event?: string | undefined;
    readonly id?: string | undefined;
  },
): MessagesResult | undefined {
  if (
    bytes(event.data) +
      (event.event === undefined ? 0 : bytes(event.event)) +
      (event.id === undefined ? 0 : bytes(event.id)) >
    MAX_EVENT_BYTES
  ) {
    protocolError("event-limit-exceeded");
  }
  if (
    reflectsSelectedCredential(event.data, state.selection.apiKey) ||
    reflectsSelectedCredential(event.event, state.selection.apiKey) ||
    reflectsSelectedCredential(event.id, state.selection.apiKey)
  ) {
    protocolError("credential-reflected-in-response");
  }
  if (state.messageStopped) protocolError("event-after-message-stop");
  if (state.events.length >= MAX_EVENTS) protocolError("event-count-limit-exceeded");
  let payload: ControlObject;
  try {
    payload = parsedObject(event.data);
  } catch (error) {
    const sseEvent = event.event;
    if (sseEvent === undefined || KNOWN_EVENTS.has(sseEvent)) throw error;
    state.events.push(
      freezeTree({
        type: sseEvent,
        sseEvent,
        id: event.id ?? null,
        data: event.data,
        payload: null,
      }),
    );
    return undefined;
  }
  if (payloadReflectsCredential(payload, state.selection.apiKey)) {
    protocolError("credential-reflected-in-response");
  }
  const type = requiredText(payload["type"], "malformed-event-type");
  if (
    event.event !== undefined &&
    event.event !== type &&
    (KNOWN_EVENTS.has(event.event) || KNOWN_EVENTS.has(type))
  ) {
    protocolError("sse-event-type-mismatch");
  }
  const raw = freezeTree({
    type,
    sseEvent: event.event ?? null,
    id: event.id ?? null,
    data: event.data,
    payload,
  });
  state.events.push(raw);

  if (type === "message_start") {
    const message = payload["message"];
    if (state.messageStart !== undefined || !isObject(message))
      protocolError("invalid-message-start");
    if (
      message["type"] !== "message" ||
      message["role"] !== "assistant" ||
      !Array.isArray(message["content"]) ||
      message["content"].length !== 0
    ) {
      protocolError("invalid-message-start");
    }
    requiredText(message["id"], "malformed-message-id");
    requiredText(message["model"], "malformed-message-model");
    state.messageStart = message;
    setUsage(state, message["usage"]);
    return undefined;
  }

  if (type === "error") {
    const error = payload["error"];
    if (!isObject(error)) protocolError("malformed-provider-error");
    const providerType = requiredText(error["type"], "malformed-provider-error");
    const message = asText(error["message"]);
    return failure(state, "failed", {
      kind: "provider",
      type: providerType,
      ...(message === undefined ? {} : { message }),
    });
  }

  if (!state.messageStart) {
    if (
      ![
        "content_block_start",
        "content_block_delta",
        "content_block_stop",
        "message_delta",
        "message_stop",
      ].includes(type)
    ) {
      return undefined;
    }
    protocolError("event-before-message-start");
  }

  if (type === "content_block_start") {
    if (state.messageDelta !== undefined) protocolError("content-block-after-message-delta");
    const index = boundedIndex(payload["index"]);
    if (index !== state.blocks.size || state.blocks.has(index)) {
      protocolError("content-block-index-mismatch");
    }
    const block = validateBlock(payload["content_block"], index, state);
    state.blocks.set(index, block);
  } else if (type === "content_block_delta") {
    const index = boundedIndex(payload["index"]);
    const block = state.blocks.get(index);
    const delta = payload["delta"];
    if (!block || block.stopped || !isObject(delta))
      protocolError("content-delta-identity-mismatch");
    const deltaType = requiredText(delta["type"], "malformed-content-delta-type");
    if (deltaType === "text_delta") {
      if (block.type !== "text" || typeof delta["text"] !== "string") {
        protocolError("content-delta-identity-mismatch");
      }
      const currentText = block.native["text"];
      if (typeof currentText !== "string") protocolError("malformed-text-block");
      addTextBytes(state, delta["text"]);
      block.native["text"] = currentText + delta["text"];
    } else if (deltaType === "thinking_delta") {
      if (block.type !== "thinking" || typeof delta["thinking"] !== "string") {
        protocolError("content-delta-identity-mismatch");
      }
      const currentThinking = block.native["thinking"];
      if (typeof currentThinking !== "string") protocolError("malformed-thinking-block");
      addTextBytes(state, delta["thinking"]);
      block.native["thinking"] = currentThinking + delta["thinking"];
      state.onReasoning?.(block.native["thinking"]);
    } else if (deltaType === "signature_delta") {
      if (block.type !== "thinking" || typeof delta["signature"] !== "string") {
        protocolError("content-delta-identity-mismatch");
      }
      const initialSignature = block.native["signature"];
      if (block.signatureDeltaSeen || (initialSignature !== undefined && initialSignature !== "")) {
        protocolError("duplicate-thinking-signature");
      }
      block.signatureDeltaSeen = true;
      block.native["signature"] = delta["signature"];
    } else if (deltaType === "input_json_delta") {
      if (block.type !== "tool_use" || typeof delta["partial_json"] !== "string") {
        protocolError("content-delta-identity-mismatch");
      }
      block.partialJsonSeen = true;
      block.partialJson += delta["partial_json"];
      state.onToolInput?.(delta["partial_json"]);
      if (bytes(block.partialJson) > MAX_TOOL_INPUT_BYTES) {
        protocolError("tool-input-limit-exceeded");
      }
    }
  } else if (type === "content_block_stop") {
    const index = boundedIndex(payload["index"]);
    const block = state.blocks.get(index);
    if (!block || block.stopped) protocolError("content-block-stop-mismatch");
    if (block.type === "tool_use") finalizeToolInput(block, state.selection.apiKey);
    block.stopped = true;
  } else if (type === "message_delta") {
    if ([...state.blocks.values()].some((block) => !block.stopped)) {
      protocolError("message-delta-before-content-stop");
    }
    const delta = payload["delta"];
    if (!isObject(delta)) protocolError("malformed-message-delta");
    state.messageDelta = Object.assign(
      Object.create(null),
      state.messageDelta,
      delta,
    ) as ControlObject;
    setUsage(state, payload["usage"]);
  } else if (type === "message_stop") {
    const stopReason = state.messageDelta?.["stop_reason"];
    const stopSequence = state.messageDelta?.["stop_sequence"];
    if (
      state.messageDelta === undefined ||
      typeof stopReason !== "string" ||
      stopReason.length === 0 ||
      (stopSequence !== null && stopSequence !== undefined && typeof stopSequence !== "string")
    ) {
      protocolError("message-stop-without-final-delta");
    }
    if ([...state.blocks.values()].some((block) => !block.stopped)) {
      protocolError("message-stop-before-content-stop");
    }
    state.messageStopped = true;
    const calls = completedToolCalls(state);
    const finalText = partialText(state);
    if (!state.projectProgress(finalText, true)) {
      protocolError("credential-reflected-in-response");
    }
    const result = resultBase(state, finalText, calls);
    if (payloadReflectsCredential(result.message, state.selection.apiKey)) {
      protocolError("credential-reflected-in-response");
    }
    return Object.freeze({ ...result, status: "completed" });
  }
  if (type === "content_block_start" || type === "content_block_delta") {
    const block = state.blocks.get(boundedIndex(payload["index"]));
    if (
      block &&
      (payloadReflectsCredential(block.native, state.selection.apiKey) ||
        reflectsSelectedCredential(block.partialJson, state.selection.apiKey))
    ) {
      protocolError("credential-reflected-in-response");
    }
    if (!state.projectProgress(partialText(state))) {
      protocolError("credential-reflected-in-response");
    }
  }
  return undefined;
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** Beta flags a request needs: Files for file references, compaction for an on-demand summary. */
function betaHeader(body: string, fields: ControlObject): { "anthropic-beta"?: string } {
  const betas = [
    ...(referencesFile(body) ? [FILES_BETA] : []),
    ...(fields["compaction"] === undefined ? [] : [COMPACTION_BETA]),
  ];
  return betas.length === 0 ? {} : { "anthropic-beta": betas.join(",") };
}

/** Internal Messages API boundary. It performs no tool execution, persistence, retry, or fallback. */
export async function requestMessages(
  request: MessagesRequest,
  fetcher: typeof fetch = fetch,
): Promise<MessagesResult> {
  const selection = pinSelection(request.selection);
  const body = serializeMessagesRequestBody(request.body, selection.model, selection.apiKey);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    onReasoning: request.onReasoning,
    onToolInput: request.onToolInput,
    events: [],
    blocks: new Map(),
    textBytes: 0,
    messageStopped: false,
  };
  if (signal?.aborted) {
    return failure(state, "cancelled", { kind: "cancelled-before-send" });
  }

  let response: Response;
  try {
    response = await fetcher(ENDPOINT, {
      method: "POST",
      headers: {
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-api-key": selection.apiKey,
        ...betaHeader(body, request.body),
      },
      body,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return failure(state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "request",
    });
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await cancelBody(response);
    return failure(state, "rejected", { kind: "redirect", status: response.status });
  }
  if (!response.ok) {
    await cancelBody(response);
    if (response.status === 401 || response.status === 403) {
      return failure(state, "rejected", { kind: "unauthorized", status: response.status });
    }
    if (response.status === 429) {
      return failure(state, "rejected", { kind: "rate-limited", status: response.status });
    }
    if (response.status === 408 || response.status >= 500) {
      return failure(state, "unknown", { kind: "http", status: response.status });
    }
    return failure(state, "rejected", { kind: "http", status: response.status });
  }
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "text/event-stream"
  ) {
    await cancelBody(response);
    return failure(state, "unknown", { kind: "protocol", reason: "unexpected-content-type" });
  }
  if (!response.body) {
    return failure(state, "unknown", { kind: "protocol", reason: "missing-stream-body" });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let terminal: MessagesResult | undefined;
  let parserError: string | undefined;
  let receivedBytes = 0;
  let ended = false;
  const parser = createParser({
    maxBufferSize: MAX_EVENT_BYTES,
    onEvent: (event) => {
      if (terminal) protocolError("event-after-terminal-event");
      terminal = processEvent(state, event);
    },
    onError: (error) => {
      if (error.type === "max-buffer-size-exceeded") parserError = "event-limit-exceeded";
    },
  });

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        try {
          decoder.decode();
        } catch {
          protocolError("invalid-utf8");
        }
        if (parserError) protocolError(parserError);
        return (
          terminal ??
          failure(state, "unknown", {
            kind: "transport",
            phase: "stream",
            reason: "message-stop-missing",
          })
        );
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      let decoded: string;
      try {
        decoded = decoder.decode(next.value, { stream: true });
      } catch {
        protocolError("invalid-utf8");
      }
      parser.feed(decoded);
      if (parserError) protocolError(parserError);
      if (terminal) return terminal;
    }
  } catch (error) {
    if (error instanceof MessagesProtocolError) {
      return failure(state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failure(state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
