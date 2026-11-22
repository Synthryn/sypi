import { Buffer } from "node:buffer";
import { crc32 } from "node:zlib";
import { encodeRpcNotification, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";

const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_HEADER_BYTES = 64 * 1_024;
const MAX_PAYLOAD_BYTES = MAX_CONTROL_FRAME_BYTES - 1;
const MAX_FRAME_BYTES = MAX_HEADER_BYTES + MAX_PAYLOAD_BYTES + 16;
const MAX_EVENTS = 4_096;
const MAX_CONTENT_BLOCKS = 256;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_TOOL_INPUT_BYTES = MAX_CONTROL_FRAME_BYTES - 1;
const MAX_REGION_LENGTH = 64;
const MAX_MODEL_LENGTH = 512;

export interface BedrockConverseSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly region: string;
  readonly model: string;
}

/** Native Converse request fields; model and bearer identity are selected separately. */
export interface BedrockConverseRequest {
  readonly selection: BedrockConverseSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
}

export interface BedrockConverseRawEvent {
  readonly type: string;
  readonly messageType: string;
  /** All decoded EventStream headers, with typed opaque values preserved. */
  readonly headers: ControlObject;
  /** Exact encoded header bytes, base64 encoded. */
  readonly headerBytes: string;
  /** Exact UTF-8 JSON payload from the EventStream frame. */
  readonly data: string;
  /** Parsed native Converse event, including provider-specific fields. */
  readonly payload: ControlObject;
}

export interface BedrockConverseToolCall {
  readonly index: number;
  readonly id: string;
  readonly name: string;
  readonly input: ControlObject;
}

type BedrockConverseError =
  | { readonly kind: "provider"; readonly code?: string; readonly message?: string }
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
  readonly provider: "amazon-bedrock-converse";
  readonly accountId: string;
  readonly region: string;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: readonly BedrockConverseToolCall[];
  /** Complete assistant message suitable for native Converse history, only on success. */
  readonly message: ControlObject | null;
  readonly stopReason: string | null;
  readonly additionalModelResponseFields: ControlValue | null;
  readonly usage: ControlObject | null;
  /** Full metadata event, including metrics and any provider additions. */
  readonly metadata: ControlObject | null;
  readonly events: readonly BedrockConverseRawEvent[];
}

export type BedrockConverseResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: Extract<BedrockConverseError, { kind: "provider" }>;
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: Extract<
        BedrockConverseError,
        { kind: "unauthorized" | "rate-limited" | "http" | "redirect" }
      >;
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: Extract<
        BedrockConverseError,
        { kind: "transport" | "protocol" | "cancelled" }
      >;
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: Extract<BedrockConverseError, { kind: "cancelled-before-send" }>;
    });

interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly region: string;
  readonly model: string;
}

interface MutableBlock {
  readonly index: number;
  readonly start: ControlObject;
  readonly toolId?: string;
  readonly toolName?: string;
  text: string;
  toolInput: string;
  toolInputBytes: number;
  stopped: boolean;
}

interface StreamState {
  readonly selection: PinnedSelection;
  readonly projectProgress: (text: string, complete?: boolean) => boolean;
  readonly events: BedrockConverseRawEvent[];
  readonly blocks: Map<number, MutableBlock>;
  readonly toolIds: Set<string>;
  textBytes: number;
  messageStart?: ControlObject;
  messageStop?: ControlObject;
  metadata?: ControlObject;
  secretObserved: boolean;
}

class BedrockProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function protocolError(reason: string): never {
  throw new BedrockProtocolError(reason);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function text(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    hasControl(value)
  ) {
    throw new TypeError(`${label} must be a non-empty bounded string`);
  }
  return value;
}

function ownData(selection: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(selection, key);
  if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
    throw new TypeError("provider selection must contain data values");
  }
  return descriptor.value;
}

function pinSelection(selection: BedrockConverseSelection): PinnedSelection {
  if (selection === null || typeof selection !== "object") {
    throw new TypeError("provider selection is required");
  }
  const fields = selection as unknown as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null) ||
    keys.length !== 4 ||
    !["accountId", "apiKey", "region", "model"].every((key) => keys.includes(key))
  ) {
    throw new TypeError(
      "provider selection must explicitly identify account, key, region, and model",
    );
  }

  const accountId = text(ownData(fields, "accountId"), "account identity");
  const apiKey = text(ownData(fields, "apiKey"), "API key", 8_192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) {
    throw new TypeError("API key must be a visible ASCII bearer value");
  }
  const region = text(ownData(fields, "region"), "region", MAX_REGION_LENGTH);
  if (
    !/^[a-z]{2,4}(?:-[a-z0-9]+)+-\d{1,2}$/u.test(region) ||
    /^(?:cn-|us-gov-|us-iso-|us-isob-|us-isof-|eu-isoe-)/u.test(region)
  ) {
    throw new TypeError("region must identify a commercial AWS region");
  }
  const model = text(ownData(fields, "model"), "model", MAX_MODEL_LENGTH);
  if (model === "." || model === ".." || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/u.test(model)) {
    throw new TypeError("model must be a single safe Bedrock model identifier");
  }
  if ([accountId, region, model].some((value) => reflectsSelectedCredential(value, apiKey))) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({ accountId, apiKey, region, model });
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

export function serializeBedrockConverseRequestBody(
  body: ControlObject,
  selection: Pick<BedrockConverseSelection, "apiKey">,
): string {
  const original = parseRpcEnvelope(
    encodeRpcNotification("provider.bedrock-converse.snapshot", body),
  );
  if (original.kind !== "notification" || !object(original.params)) {
    throw new TypeError("Converse request body must be a bounded JSON object");
  }
  const fields = original.params as ControlObject;
  const messages = fields["messages"];
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError("Converse request requires native messages");
  }
  const reserved = new Set([
    "accountid",
    "account_id",
    "apikey",
    "api_key",
    "authorization",
    "bearertoken",
    "model",
    "modelid",
    "model_id",
    "region",
    "stream",
    "x-api-key",
  ]);
  if (Object.keys(fields).some((key) => reserved.has(key.toLowerCase()))) {
    throw new TypeError(
      "model, region, and credential identity are selected outside the request body",
    );
  }
  if (payloadReflectsCredential(fields, selection.apiKey)) {
    throw new TypeError("Converse request must not contain the selected credential");
  }
  const result = JSON.stringify(fields);
  if (result === undefined) throw new TypeError("Converse request body must be JSON data");
  return result;
}

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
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

function parseJsonObject(source: string, reason: string): ControlObject {
  let parsed: ControlValue;
  try {
    parsed = parseControlFrame(new TextEncoder().encode(`${oneLineJson(source)}\n`)).value;
  } catch {
    protocolError(reason);
  }
  if (!isObject(parsed)) protocolError(reason);
  return parsed;
}

function requiredText(value: ControlValue | undefined, reason: string, max = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || hasControl(value)) {
    protocolError(reason);
  }
  return value;
}

function payloadObject(value: ControlValue | undefined, reason: string): ControlObject {
  if (!isObject(value)) protocolError(reason);
  return value;
}

function boundedIndex(value: ControlValue | undefined): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= MAX_CONTENT_BLOCKS
  ) {
    protocolError("invalid-content-block-index");
  }
  return value;
}

function partialText(state: StreamState): string {
  return [...state.blocks.values()]
    .toSorted((left, right) => left.index - right.index)
    .map((block) => block.text)
    .join("");
}

function resultBase(
  state: StreamState,
  values: {
    readonly text: string;
    readonly toolCalls?: readonly BedrockConverseToolCall[];
    readonly message?: ControlObject | null;
    readonly events?: readonly BedrockConverseRawEvent[];
  },
): ResultBase {
  const stop = state.messageStop;
  const metadata = state.metadata;
  const usage = isObject(metadata) && isObject(metadata["usage"]) ? metadata["usage"] : null;
  const additional = isObject(stop) ? (stop["additionalModelResponseFields"] ?? null) : null;
  const stopReason = isObject(stop) ? (asString(stop["stopReason"]) ?? null) : null;
  return {
    provider: "amazon-bedrock-converse",
    accountId: state.selection.accountId,
    region: state.selection.region,
    model: state.selection.model,
    text: state.secretObserved ? "" : values.text,
    toolCalls: Object.freeze([...(values.toolCalls ?? [])]),
    message: state.secretObserved ? null : (values.message ?? null),
    stopReason: state.secretObserved ? null : stopReason,
    additionalModelResponseFields: state.secretObserved ? null : additional,
    usage,
    metadata: metadata ?? null,
    events: Object.freeze(state.secretObserved ? [] : [...(values.events ?? state.events)]),
  };
}

function asString(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function failureEvents(state: StreamState): readonly BedrockConverseRawEvent[] {
  const inputs = new Map<number, string>();
  const malformed = new Set<BedrockConverseRawEvent>();
  for (const event of state.events) {
    if (event.type !== "contentBlockDelta") continue;
    const delta = event.payload["delta"];
    if (!isObject(delta)) {
      malformed.add(event);
      continue;
    }
    if (!Object.hasOwn(delta, "toolUse")) continue;
    const toolUse = delta["toolUse"];
    if (!isObject(toolUse) || typeof toolUse["input"] !== "string") {
      malformed.add(event);
      continue;
    }
    let index: number;
    try {
      index = boundedIndex(event.payload["contentBlockIndex"]);
    } catch {
      malformed.add(event);
      continue;
    }
    inputs.set(index, (inputs.get(index) ?? "") + toolUse["input"]);
  }
  const unsafe = new Set<number>();
  for (const [index, input] of inputs) {
    // Incomplete JSON cannot establish that encoded credential fragments are safe.
    try {
      if (
        payloadReflectsCredential(
          parseJsonObject(input, "malformed-tool-input-json"),
          state.selection.apiKey,
        )
      ) {
        unsafe.add(index);
      }
    } catch {
      unsafe.add(index);
    }
  }
  return state.events.filter((event) => {
    if (malformed.has(event)) return false;
    const delta = event.payload["delta"];
    return !(
      event.type === "contentBlockDelta" &&
      isObject(delta) &&
      Object.hasOwn(delta, "toolUse") &&
      unsafe.has(event.payload["contentBlockIndex"] as number)
    );
  });
}

function failure(
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "cancelled",
  error: BedrockConverseError,
): BedrockConverseResult {
  const result = {
    ...resultBase(state, { text: partialText(state), events: failureEvents(state) }),
    status,
    error,
  };
  return Object.freeze(result) as BedrockConverseResult;
}

function success(state: StreamState): BedrockConverseResult {
  if (!state.messageStart || !state.messageStop) {
    return failure(state, "unknown", {
      kind: "protocol",
      reason: "message-stop-missing",
    });
  }
  const calls: BedrockConverseToolCall[] = [];
  const content: ControlValue[] = [];
  for (const block of [...state.blocks.values()].toSorted(
    (left, right) => left.index - right.index,
  )) {
    if (!block.stopped) {
      return failure(state, "unknown", { kind: "protocol", reason: "content-block-stop-missing" });
    }
    const native = Object.assign(Object.create(null), block.start) as Record<string, ControlValue>;
    if (block.toolId !== undefined && block.toolName !== undefined) {
      const toolUse = payloadObject(block.start["toolUse"], "malformed-tool-use-start");
      const initial = toolUse["input"];
      let input: ControlObject;
      if (block.toolInput.length > 0) {
        if (isObject(initial) && Object.keys(initial).length > 0) {
          return failure(state, "unknown", {
            kind: "protocol",
            reason: "conflicting-tool-use-input",
          });
        }
        try {
          input = parseJsonObject(block.toolInput, "malformed-tool-input-json");
        } catch (error) {
          if (error instanceof BedrockProtocolError) {
            return failure(state, "unknown", { kind: "protocol", reason: error.reason });
          }
          throw error;
        }
      } else if (isObject(initial)) {
        input = initial;
      } else {
        return failure(state, "unknown", { kind: "protocol", reason: "tool-input-missing" });
      }
      if (payloadReflectsCredential(input, state.selection.apiKey)) {
        return failure(state, "unknown", {
          kind: "protocol",
          reason: "credential-reflected-in-response",
        });
      }
      native["toolUse"] = Object.assign(Object.create(null), toolUse, { input }) as ControlObject;
      calls.push(
        Object.freeze({ index: block.index, id: block.toolId, name: block.toolName, input }),
      );
    } else if (block.text.length > 0 || Object.hasOwn(native, "text")) {
      native["text"] = block.text;
    }
    content.push(native as ControlObject);
  }

  const textValue = partialText(state);
  if (reflectsSelectedCredential(textValue, state.selection.apiKey)) {
    state.secretObserved = true;
    return failure(state, "unknown", {
      kind: "protocol",
      reason: "credential-reflected-in-response",
    });
  }
  if (!state.projectProgress(textValue, true)) {
    state.secretObserved = true;
    return failure(state, "unknown", {
      kind: "protocol",
      reason: "credential-reflected-in-response",
    });
  }
  const message = freezeTree(
    Object.assign(Object.create(null), state.messageStart, { content }),
  ) as ControlObject;
  return Object.freeze({
    ...resultBase(state, { text: textValue, toolCalls: calls, message }),
    status: "completed",
  });
}

function failOnCredential(state: StreamState, value: ControlValue | undefined): void {
  if (value !== undefined && payloadReflectsCredential(value, state.selection.apiKey)) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
}

function applyEvent(
  state: StreamState,
  event: BedrockConverseRawEvent,
): BedrockConverseResult | undefined {
  if (event.messageType === "error" || event.messageType === "exception") {
    const message = asString(event.payload["message"]);
    return failure(state, "failed", {
      kind: "provider",
      code: asString(event.headers[":exception-type"]) ?? event.type,
      ...(message === undefined ? {} : { message }),
    });
  }
  if (
    state.metadata !== undefined ||
    (state.messageStop !== undefined && event.type !== "metadata")
  ) {
    protocolError("event-after-message-stop");
  }
  if (state.events.length === 1 && event.type !== "messageStart") {
    protocolError("message-start-must-be-first");
  }

  const value = isObject(event.payload) ? event.payload : undefined;
  const knownEvent = [
    "messageStart",
    "contentBlockStart",
    "contentBlockDelta",
    "contentBlockStop",
    "messageStop",
    "metadata",
  ].includes(event.type);
  if (knownEvent && value === undefined) protocolError("malformed-event-payload");

  switch (event.type) {
    case "messageStart": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStart !== undefined || state.events.length !== 1) {
        protocolError("duplicate-message-start");
      }
      if (value["role"] !== "assistant") protocolError("invalid-message-role");
      state.messageStart = value;
      return undefined;
    }
    case "contentBlockStart": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStart === undefined) protocolError("message-start-missing");
      const index = boundedIndex(value["contentBlockIndex"]);
      if (state.blocks.has(index) || state.blocks.size >= MAX_CONTENT_BLOCKS) {
        protocolError("duplicate-or-excess-content-block");
      }
      const start = payloadObject(value["start"], "malformed-content-block-start");
      if (Object.keys(start).length === 0) protocolError("malformed-content-block-start");
      if (
        ["image", "toolResult", "toolUse"].filter((key) => Object.hasOwn(start, key)).length > 1
      ) {
        protocolError("malformed-content-block-start-union");
      }
      let toolId: string | undefined;
      let toolName: string | undefined;
      if (Object.hasOwn(start, "toolUse")) {
        const toolUse = payloadObject(start["toolUse"], "malformed-tool-use-start");
        toolId = requiredText(toolUse["toolUseId"], "malformed-tool-use-id");
        toolName = requiredText(toolUse["name"], "malformed-tool-use-name");
        if (state.toolIds.has(toolId)) protocolError("duplicate-tool-use-id");
        state.toolIds.add(toolId);
      }
      state.blocks.set(index, {
        index,
        start,
        ...(toolId === undefined ? {} : { toolId }),
        ...(toolName === undefined ? {} : { toolName }),
        text: "",
        toolInput: "",
        toolInputBytes: 0,
        stopped: false,
      });
      return undefined;
    }
    case "contentBlockDelta": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStart === undefined) protocolError("message-start-missing");
      const index = boundedIndex(value["contentBlockIndex"]);
      const delta = payloadObject(value["delta"], "malformed-content-block-delta");
      const hasText = Object.hasOwn(delta, "text");
      const hasToolUse = Object.hasOwn(delta, "toolUse");
      if (hasText === hasToolUse) protocolError("unsupported-content-block-delta");
      let block = state.blocks.get(index);
      if (!block) {
        if (!hasText || state.blocks.size >= MAX_CONTENT_BLOCKS) {
          protocolError("content-block-start-missing");
        }
        block = {
          index,
          start: Object.create(null) as ControlObject,
          text: "",
          toolInput: "",
          toolInputBytes: 0,
          stopped: false,
        };
        state.blocks.set(index, block);
      }
      if (block.stopped) protocolError("delta-for-inactive-content-block");
      if (hasText) {
        if (block.toolId !== undefined || Object.keys(block.start).length > 0) {
          protocolError("text-delta-for-non-text-block");
        }
        const textDelta = delta["text"];
        if (typeof textDelta !== "string") protocolError("malformed-text-delta");
        block.text += textDelta;
        state.textBytes += bytes(textDelta);
        if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
        if (!state.projectProgress(partialText(state))) {
          state.secretObserved = true;
          protocolError("credential-reflected-in-response");
        }
      }
      if (hasToolUse) {
        if (block.toolId === undefined) protocolError("tool-delta-for-non-tool-block");
        const toolUse = payloadObject(delta["toolUse"], "malformed-tool-use-delta");
        if (Object.hasOwn(toolUse, "input")) {
          if (typeof toolUse["input"] !== "string") protocolError("malformed-tool-input-delta");
          block.toolInputBytes += bytes(toolUse["input"]);
          if (block.toolInputBytes > MAX_TOOL_INPUT_BYTES) {
            protocolError("tool-input-limit-exceeded");
          }
          block.toolInput += toolUse["input"];
        }
      }
      return undefined;
    }
    case "contentBlockStop": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStart === undefined) protocolError("message-start-missing");
      const index = boundedIndex(value["contentBlockIndex"]);
      const block = state.blocks.get(index);
      if (!block || block.stopped) protocolError("duplicate-or-unknown-content-block-stop");
      block.stopped = true;
      return undefined;
    }
    case "messageStop": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStart === undefined) protocolError("message-start-missing");
      if ([...state.blocks.values()].some((block) => !block.stopped)) {
        protocolError("content-block-stop-missing");
      }
      requiredText(value["stopReason"], "malformed-stop-reason");
      state.messageStop = value;
      return undefined;
    }
    case "metadata": {
      if (!value) protocolError("malformed-event-payload");
      if (state.messageStop === undefined || state.metadata !== undefined) {
        protocolError("metadata-out-of-order");
      }
      const usage = value["usage"];
      if (usage !== undefined && !isObject(usage)) protocolError("malformed-usage");
      if (isObject(usage)) {
        for (const field of [
          "inputTokens",
          "outputTokens",
          "totalTokens",
          "cacheReadInputTokens",
          "cacheWriteInputTokens",
        ]) {
          const count = usage[field];
          if (
            count !== undefined &&
            (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
          ) {
            protocolError("malformed-usage-count");
          }
        }
      }
      state.metadata = value;
      return undefined;
    }
    default:
      if (state.messageStart === undefined) protocolError("message-start-missing");
      return undefined;
  }
}

function readInt64(view: DataView, offset: number, unsigned: boolean): ControlValue {
  const value = unsigned ? view.getBigUint64(offset, false) : view.getBigInt64(offset, false);
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : value.toString();
}

function parseHeaders(input: Uint8Array): { readonly values: ControlObject; readonly raw: string } {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const values: Record<string, ControlValue> = Object.create(null) as Record<string, ControlValue>;
  const names = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0;
  try {
    while (offset < input.byteLength) {
      const nameLength = input[offset++];
      if (nameLength === undefined || nameLength === 0 || offset + nameLength + 1 > input.length) {
        protocolError("malformed-eventstream-header");
      }
      const name = decoder.decode(input.subarray(offset, offset + nameLength));
      if (hasControl(name)) protocolError("malformed-eventstream-header");
      offset += nameLength;
      if (names.has(name)) protocolError("duplicate-eventstream-header");
      names.add(name);
      const type = input[offset++];
      if (type === undefined) protocolError("malformed-eventstream-header");
      let value: ControlValue;
      switch (type) {
        case 0:
          value = true;
          break;
        case 1:
          value = false;
          break;
        case 2:
          if (offset + 1 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt8(offset++);
          break;
        case 3:
          if (offset + 2 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt16(offset, false);
          offset += 2;
          break;
        case 4:
          if (offset + 4 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt32(offset, false);
          offset += 4;
          break;
        case 5:
        case 8:
          if (offset + 8 > input.length) protocolError("malformed-eventstream-header");
          value = readInt64(view, offset, type === 8);
          offset += 8;
          break;
        case 6:
        case 7: {
          if (offset + 2 > input.length) protocolError("malformed-eventstream-header");
          const length = view.getUint16(offset, false);
          offset += 2;
          if (length === 0 || offset + length > input.length) {
            protocolError("malformed-eventstream-header");
          }
          const headerValueBytes = input.subarray(offset, offset + length);
          offset += length;
          value =
            type === 7
              ? decoder.decode(headerValueBytes)
              : {
                  eventStreamType: "byte_array",
                  base64: Buffer.from(headerValueBytes).toString("base64"),
                };
          break;
        }
        case 9: {
          if (offset + 16 > input.length) protocolError("malformed-eventstream-header");
          value = {
            eventStreamType: "uuid",
            hex: Buffer.from(input.subarray(offset, offset + 16)).toString("hex"),
          };
          offset += 16;
          break;
        }
        default:
          protocolError("unsupported-eventstream-header-type");
      }
      values[name] = value;
    }
  } catch (error) {
    if (error instanceof BedrockProtocolError) throw error;
    protocolError("malformed-eventstream-header");
  }
  return { values, raw: Buffer.from(input).toString("base64") };
}

function decodeFrame(state: StreamState, frame: Uint8Array): BedrockConverseResult | undefined {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const totalLength = view.getUint32(0, false);
  const headerLength = view.getUint32(4, false);
  const preludeCrc = view.getUint32(8, false);
  if (crc32(frame.subarray(0, 8)) >>> 0 !== preludeCrc) protocolError("invalid-prelude-crc");
  if (
    totalLength !== frame.byteLength ||
    totalLength < 16 ||
    totalLength > MAX_FRAME_BYTES ||
    headerLength > MAX_HEADER_BYTES ||
    headerLength > totalLength - 16
  ) {
    protocolError("invalid-eventstream-length");
  }
  const messageCrc = view.getUint32(totalLength - 4, false);
  if (crc32(frame.subarray(0, totalLength - 4)) >>> 0 !== messageCrc) {
    protocolError("invalid-message-crc");
  }
  const headerStart = 12;
  const payloadStart = headerStart + headerLength;
  const payloadBytes = frame.subarray(payloadStart, totalLength - 4);
  if (payloadBytes.byteLength > MAX_PAYLOAD_BYTES) protocolError("payload-limit-exceeded");
  const parsedHeaders = parseHeaders(frame.subarray(headerStart, payloadStart));
  const messageType = asString(parsedHeaders.values[":message-type"]);
  const eventType = asString(parsedHeaders.values[":event-type"]);
  const contentType = asString(parsedHeaders.values[":content-type"]);
  if (messageType !== "event" && messageType !== "error" && messageType !== "exception") {
    protocolError("invalid-eventstream-message-type");
  }
  if (messageType === "event" && (!eventType || contentType !== "application/json")) {
    protocolError("invalid-eventstream-event-headers");
  }
  const rawType = eventType ?? asString(parsedHeaders.values[":exception-type"]);
  if (!rawType) protocolError("missing-eventstream-event-type");
  const type = requiredText(rawType, "invalid-eventstream-event-type");

  let data: string;
  let payload: ControlObject;
  try {
    data = new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes);
    payload = parseJsonObject(data, "malformed-event-payload");
  } catch (error) {
    if (error instanceof BedrockProtocolError) throw error;
    protocolError("invalid-event-payload-utf8");
  }
  const headers = parsedHeaders.values;
  if (
    Buffer.from(frame.subarray(headerStart, payloadStart)).includes(
      Buffer.from(state.selection.apiKey),
    )
  ) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
  failOnCredential(state, headers);
  if (reflectsSelectedCredential(data, state.selection.apiKey)) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
  failOnCredential(state, payload);
  if (state.events.length >= MAX_EVENTS) protocolError("event-count-limit-exceeded");
  const event = freezeTree({
    type,
    messageType,
    headers,
    headerBytes: parsedHeaders.raw,
    data,
    payload,
  });
  state.events.push(event);
  return applyEvent(state, event);
}

function frameLength(prefix: Uint8Array): number {
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  const totalLength = view.getUint32(0, false);
  const headerLength = view.getUint32(4, false);
  if (crc32(prefix.subarray(0, 8)) >>> 0 !== view.getUint32(8, false)) {
    protocolError("invalid-prelude-crc");
  }
  if (
    totalLength < 16 ||
    totalLength > MAX_FRAME_BYTES ||
    headerLength > MAX_HEADER_BYTES ||
    headerLength > totalLength - 16
  ) {
    protocolError("invalid-eventstream-length");
  }
  return totalLength;
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function readStream(
  response: Response,
  state: StreamState,
  signal: AbortSignal | undefined,
): Promise<BedrockConverseResult> {
  const body = response.body;
  if (!body) return failure(state, "unknown", { kind: "protocol", reason: "missing-stream-body" });
  const reader = body.getReader();
  const prefix = new Uint8Array(12);
  let prefixBytes = 0;
  let frame: Uint8Array | undefined;
  let frameBytes = 0;
  let receivedBytes = 0;
  let ended = false;
  let terminal: BedrockConverseResult | undefined;
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        if (signal?.aborted) {
          return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
        }
        if (frame !== undefined || prefixBytes > 0) {
          return failure(state, "unknown", {
            kind: "protocol",
            reason: "truncated-eventstream-frame",
          });
        }
        return terminal ?? success(state);
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      let offset = 0;
      while (offset < next.value.byteLength) {
        if (terminal !== undefined) protocolError("data-after-terminal-event");
        if (frame === undefined) {
          const copied = Math.min(12 - prefixBytes, next.value.byteLength - offset);
          prefix.set(next.value.subarray(offset, offset + copied), prefixBytes);
          prefixBytes += copied;
          offset += copied;
          if (prefixBytes < 12) continue;
          const length = frameLength(prefix);
          frame = new Uint8Array(length);
          frame.set(prefix);
          frameBytes = prefix.byteLength;
        }
        const copied = Math.min(frame.byteLength - frameBytes, next.value.byteLength - offset);
        frame.set(next.value.subarray(offset, offset + copied), frameBytes);
        frameBytes += copied;
        offset += copied;
        if (frameBytes === frame.byteLength) {
          terminal = decodeFrame(state, frame);
          frame = undefined;
          frameBytes = 0;
          prefixBytes = 0;
        }
      }
      if (signal?.aborted) {
        return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
      }
      if (terminal !== undefined) return terminal;
    }
  } catch (error) {
    if (error instanceof BedrockProtocolError) {
      return failure(state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failure(state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Internal native ConverseStream boundary; it never signs, retries, executes, persists, or falls back. */
export async function requestBedrockConverse(
  request: BedrockConverseRequest,
  fetcher: typeof fetch = fetch,
): Promise<BedrockConverseResult> {
  const selection = pinSelection(request.selection);
  const body = serializeBedrockConverseRequestBody(request.body, selection);
  const state: StreamState = {
    selection,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    events: [],
    blocks: new Map(),
    toolIds: new Set(),
    textBytes: 0,
    secretObserved: false,
  };
  const signal = request.signal;
  if (signal?.aborted) {
    return failure(state, "cancelled", { kind: "cancelled-before-send" });
  }

  const endpoint = `https://bedrock-runtime.${selection.region}.amazonaws.com/model/${encodeURIComponent(selection.model)}/converse-stream`;
  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        accept: "application/vnd.amazon.eventstream",
        authorization: `Bearer ${selection.apiKey}`,
        "content-type": "application/json",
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
    "application/vnd.amazon.eventstream"
  ) {
    await cancelBody(response);
    return failure(state, "unknown", { kind: "protocol", reason: "unexpected-content-type" });
  }
  if (signal?.aborted) {
    await cancelBody(response);
    return failure(state, "unknown", { kind: "cancelled", phase: "stream" });
  }
  return readStream(response, state, signal);
}
