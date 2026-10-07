import {
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { createSafeProgress } from "./safe-progress.ts";

const OPENAI_ENDPOINT = "https://api.openai.com/v1/responses";
const XAI_ENDPOINT = "https://api.x.ai/v1/responses";
const XAI_ENCRYPTED_REASONING = "reasoning.encrypted_content";
const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_EVENTS = 4096;
const MAX_OUTPUT_ITEMS = 256;
const MAX_TEXT_BYTES = 1_048_576;
const MAX_ARGUMENT_BYTES = 1_048_576;

export interface ResponsesSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
  /** Omission preserves OpenAI Responses; xAI must be selected explicitly. */
  readonly service?: "openai" | "xai";
}

/** Exact Responses API body fields except the separately pinned model and stream flag. */
export interface ResponsesRequest {
  readonly selection: ResponsesSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
}

export interface ResponsesRawEvent {
  readonly type: string;
  readonly sseEvent: string | null;
  readonly id: string | null;
  /** Exact SSE data payload after the protocol's multi-line joining rule. */
  readonly data: string;
  /** Original SSE frame text, including its original line endings. */
  readonly raw: string;
  /** Parsed provider payload, retaining opaque fields alongside raw/data. */
  readonly payload: ControlObject;
}

export interface ResponsesToolCall {
  readonly itemId: string;
  readonly callId: string;
  readonly name: string;
  /** Final JSON object string, validated but never executed by this adapter. */
  readonly arguments: string;
}

type ResponsesError =
  | { readonly kind: "provider"; readonly code?: string; readonly message?: string }
  | { readonly kind: "provider-incomplete" }
  | {
      readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
      readonly status: number;
    }
  | {
      readonly kind: "transport" | "protocol" | "cancelled" | "http";
      readonly phase?: "request" | "stream";
      readonly reason?: string;
      readonly status?: number;
    }
  | { readonly kind: "cancelled-before-send" };

interface ResultBase {
  readonly provider: "openai-responses" | "xai-responses";
  readonly accountId: string;
  readonly model: string;
  readonly text: string;
  readonly toolCalls: readonly ResponsesToolCall[];
  readonly usage: ControlObject | null;
  readonly events: readonly ResponsesRawEvent[];
}

export type ResponsesResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: {
        readonly kind: "provider";
        readonly code?: string;
        readonly message?: string;
      };
    })
  | (ResultBase & {
      readonly status: "incomplete";
      readonly error: { readonly kind: "provider-incomplete" };
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: {
        readonly kind: "unauthorized" | "rate-limited" | "http" | "redirect";
        readonly status: number;
      };
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: {
        readonly kind: "transport" | "protocol" | "cancelled" | "http";
        readonly phase?: "request" | "stream";
        readonly reason?: string;
        readonly status?: number;
      };
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: { readonly kind: "cancelled-before-send" };
    });

interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
  readonly service: "openai" | "xai";
}

interface ItemIdentity {
  readonly id: string;
  readonly type: string;
  readonly callId?: string;
  readonly name?: string;
  readonly initialArguments?: string;
}

interface MutableToolCall {
  readonly identity: ItemIdentity;
  arguments: string;
  finalArguments?: string;
  done: boolean;
}

class ResponsesProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function protocolError(reason: string): never {
  throw new ResponsesProtocolError(reason);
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

interface JsonSnapshotBudget {
  bytes: number;
}

function reserveJson(budget: JsonSnapshotBudget, size: number): void {
  if (budget.bytes + size > MAX_CONTROL_FRAME_BYTES - 1) {
    throw new TypeError("request exceeds the JSON size limit");
  }
  budget.bytes += size;
}

function jsonStringBytes(value: string): number {
  let serializedBytes = 2;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c) serializedBytes += 2;
    else if (code < 0x20) {
      serializedBytes +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new TypeError("request strings must be valid Unicode");
      serializedBytes += 4;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("request strings must be valid Unicode");
    } else serializedBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (serializedBytes > MAX_CONTROL_FRAME_BYTES - 1)
      throw new TypeError("request exceeds the JSON size limit");
  }
  return serializedBytes;
}

function snapshotJson(
  value: unknown,
  depth = 0,
  active = new Set<object>(),
  budget: JsonSnapshotBudget = { bytes: 0 },
): ControlValue {
  if (value === null) {
    reserveJson(budget, 4);
    return value;
  }
  if (typeof value === "boolean") {
    reserveJson(budget, value ? 4 : 5);
    return value;
  }
  if (typeof value === "string") {
    reserveJson(budget, jsonStringBytes(value));
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("request must contain only finite safe JSON numbers");
    }
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError("request must contain only JSON numbers");
    reserveJson(budget, encoded.length);
    return value;
  }
  if (typeof value !== "object" || depth >= MAX_CONTROL_NESTING || active.has(value)) {
    throw new TypeError("request must be bounded JSON data");
  }

  active.add(value);
  try {
    if (Array.isArray(value)) {
      if (
        Object.getPrototypeOf(value) !== Array.prototype ||
        value.length > MAX_CONTROL_FRAME_BYTES ||
        Reflect.ownKeys(value).length !== value.length + 1
      ) {
        throw new TypeError("request arrays must be dense JSON arrays");
      }
      reserveJson(budget, 2 + Math.max(0, value.length - 1));
      const result: ControlValue[] = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
          throw new TypeError("request arrays must be dense JSON arrays");
        }
        result.push(snapshotJson(descriptor.value, depth + 1, active, budget));
      }
      return result;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("request objects must be plain JSON objects");
    }
    const result: Record<string, ControlValue> = Object.create(null);
    const keys = Reflect.ownKeys(value);
    if (keys.length > MAX_CONTROL_FRAME_BYTES) {
      throw new TypeError("request exceeds the JSON size limit");
    }
    reserveJson(budget, 2 + Math.max(0, keys.length - 1));
    for (const key of keys) {
      if (typeof key !== "string")
        throw new TypeError("request object keys must be bounded strings");
      reserveJson(budget, jsonStringBytes(key) + 1);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("request objects must contain enumerable JSON data only");
      }
      result[key] = snapshotJson(descriptor.value, depth + 1, active, budget);
    }
    return result;
  } finally {
    active.delete(value);
  }
}

function boundedFrame(value: ControlValue): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("request must be JSON compatible");
  const frame = new TextEncoder().encode(`${json}\n`);
  parseControlFrame(frame);
  return json;
}

function pinSelection(selection: ResponsesSelection): PinnedSelection {
  if (selection === null || typeof selection !== "object")
    throw new TypeError("provider selection is required");
  const fields = selection as unknown as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(selection) !== Object.prototype &&
      Object.getPrototypeOf(selection) !== null) ||
    (keys.length !== 3 && keys.length !== 4) ||
    !["accountId", "apiKey", "model"].every((key) => keys.includes(key)) ||
    keys.some(
      (key) => key !== "accountId" && key !== "apiKey" && key !== "model" && key !== "service",
    )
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
  const apiKey = text(selected("apiKey"), "API key", 8192);
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) throw new TypeError("API key must be an ASCII bearer token");
  const service = keys.includes("service") ? selected("service") : "openai";
  if (service !== "openai" && service !== "xai") {
    throw new TypeError("Responses service is unsupported");
  }
  return Object.freeze({
    accountId: text(selected("accountId"), "account identity"),
    apiKey,
    model: text(selected("model"), "model"),
    service,
  });
}

function validateXaiInput(input: unknown): void {
  if (typeof input === "string") return;
  if (!Array.isArray(input)) throw new TypeError("xAI Responses supports text input only");
  for (const item of input) {
    const record = object(item);
    if (!record)
      throw new TypeError("xAI Responses input must contain text or native response items");
    const type = record["type"];
    if (type !== undefined) {
      if (type === "message") {
        const role = record["role"];
        const content = record["content"];
        if (role === "user" && typeof content === "string") continue;
        const textPartType =
          role === "user"
            ? "input_text"
            : role === "assistant" || role === "tool"
              ? "output_text"
              : undefined;
        if (
          textPartType === undefined ||
          !Array.isArray(content) ||
          content.some((part) => {
            const textPart = object(part);
            return textPart?.["type"] !== textPartType || typeof textPart["text"] !== "string";
          })
        ) {
          throw new TypeError("xAI Responses message content must be text-only");
        }
        continue;
      }
      if (type !== "function_call" && type !== "function_call_output" && type !== "reasoning") {
        throw new TypeError("xAI Responses does not support this native item or modality");
      }
      continue;
    }
    if (record["role"] !== "user" && record["role"] !== "assistant") {
      throw new TypeError("xAI Responses supports user and assistant text input only");
    }
    const content = record["content"];
    if (typeof content === "string") continue;
    if (
      !Array.isArray(content) ||
      content.some((part) => {
        const textPart = object(part);
        return textPart?.["type"] !== "input_text" || typeof textPart["text"] !== "string";
      })
    ) {
      throw new TypeError("xAI Responses supports text input only");
    }
  }
}

function validateXaiTools(tools: unknown): void {
  if (tools === undefined) return;
  if (!Array.isArray(tools))
    throw new TypeError("xAI Responses accepts client function tools only");
  for (const tool of tools) {
    const definition = object(tool);
    if (
      !definition ||
      definition["type"] !== "function" ||
      (definition["description"] !== undefined && typeof definition["description"] !== "string") ||
      typeof definition["name"] !== "string" ||
      !object(definition["parameters"]) ||
      Object.keys(definition).some(
        (key) => !["type", "name", "description", "parameters"].includes(key),
      )
    ) {
      throw new TypeError("xAI Responses accepts documented client function tools only");
    }
    const parameters = object(definition["parameters"]);
    if (parameters?.["type"] !== "object") {
      throw new TypeError("xAI function parameters must use an object schema");
    }
  }
}

function requestBody(body: ControlObject, selection: PinnedSelection): string {
  const snapshot = snapshotJson(body);
  const fields = object(snapshot);
  if (!fields || !Object.hasOwn(fields, "input")) {
    throw new TypeError("Responses request requires canonical input");
  }
  if (
    ["model", "stream", "apiKey", "api_key", "accountId", "account_id"].some((key) =>
      Object.hasOwn(fields, key),
    )
  ) {
    throw new TypeError(
      "model, stream, and credential identity are selected outside the request body",
    );
  }
  if (selection.service === "xai") {
    const allowed = new Set(["input", "instructions", "tools", "store", "include"]);
    if (Object.keys(fields).some((key) => !allowed.has(key))) {
      throw new TypeError("xAI Responses request contains an unsupported control");
    }
    validateXaiInput(fields["input"]);
    validateXaiTools(fields["tools"]);
    if (fields["instructions"] !== undefined && typeof fields["instructions"] !== "string") {
      throw new TypeError("xAI Responses instructions must be text");
    }
    if (fields["store"] !== undefined && fields["store"] !== false) {
      throw new TypeError("private xAI Responses requests require store:false");
    }
    const include = fields["include"];
    if (
      include !== undefined &&
      (!Array.isArray(include) || include.some((value) => value !== XAI_ENCRYPTED_REASONING))
    ) {
      throw new TypeError("xAI Responses include values are unsupported in this private path");
    }
    const selectedInclude = Array.isArray(include) ? include : [];
    const payload = Object.assign(Object.create(null), fields, {
      model: selection.model,
      stream: true,
      store: false,
      include: [...new Set([...selectedInclude, XAI_ENCRYPTED_REASONING])],
    }) as ControlObject;
    return boundedFrame(payload);
  }
  const payload = Object.assign(Object.create(null), fields, {
    model: selection.model,
    stream: true,
  }) as ControlObject;
  // accountId stays as internal provenance; do not guess provider project-header semantics.
  return boundedFrame(payload);
}

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

function resultBase(
  selection: PinnedSelection,
  events: readonly ResponsesRawEvent[],
  textValue: string,
  usage: ControlObject | null = null,
): ResultBase {
  return {
    provider: selection.service === "xai" ? "xai-responses" : "openai-responses",
    accountId: selection.accountId,
    model: selection.model,
    text: textValue,
    toolCalls: Object.freeze([]),
    usage,
    events: Object.freeze([...events]),
  };
}

function responseResult(
  selection: PinnedSelection,
  events: readonly ResponsesRawEvent[],
  textValue: string,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ResponsesError,
  usage: ControlObject | null = null,
): ResponsesResult {
  return Object.freeze({
    ...resultBase(selection, events, textValue, usage),
    status,
    error,
  }) as ResponsesResult;
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asText(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function requiredText(value: ControlValue | undefined, reason = "malformed-identity"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) protocolError(reason);
  return value;
}

function boundedIndex(value: ControlValue | undefined): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= MAX_OUTPUT_ITEMS
  ) {
    protocolError("invalid-output-index");
  }
  return value;
}

function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function providerError(value: ControlValue | undefined): {
  readonly kind: "provider";
  readonly code?: string;
  readonly message?: string;
} {
  const error = isObject(value) ? value : undefined;
  const code = asText(error?.["code"]);
  const message = asText(error?.["message"]);
  return {
    kind: "provider",
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
  };
}

function identity(value: ControlValue | undefined): ItemIdentity {
  if (!isObject(value)) protocolError("malformed-output-item");
  const id = requiredText(value["id"]);
  const type = requiredText(value["type"]);
  if (type !== "function_call") return Object.freeze({ id, type });
  return Object.freeze({
    id,
    type,
    callId: requiredText(value["call_id"]),
    name: requiredText(value["name"]),
    initialArguments:
      typeof value["arguments"] === "string"
        ? value["arguments"]
        : protocolError("malformed-tool-arguments"),
  });
}

function sameIdentity(left: ItemIdentity, right: ItemIdentity): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.callId === right.callId &&
    left.name === right.name
  );
}

interface StreamState {
  readonly selection: PinnedSelection;
  readonly projectProgress: (text: string, complete?: boolean) => boolean;
  readonly events: ResponsesRawEvent[];
  readonly items: Map<number, ItemIdentity>;
  readonly doneItems: Set<number>;
  readonly calls: Map<number, MutableToolCall>;
  readonly textDeltas: Map<string, string>;
  readonly textDone: Map<string, string>;
  responseId?: string;
  textBytes: number;
}

function eventValue(event: ResponsesRawEvent): ControlObject {
  return event.payload;
}

function responseIdentifier(state: StreamState, value: ControlObject): void {
  const id = asText(value["response_id"]);
  if (id === undefined) return;
  if (state.responseId !== undefined && state.responseId !== id)
    protocolError("response-identity-mismatch");
  state.responseId = id;
}

function contentKey(outputIndex: number, contentIndex: number): string {
  return `${outputIndex}:${contentIndex}`;
}

function appendText(state: StreamState, key: string, delta: string): void {
  const next = (state.textDeltas.get(key) ?? "") + delta;
  state.textBytes += bytes(delta);
  if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
  state.textDeltas.set(key, next);
}

function partialText(state: StreamState): string {
  return [...state.textDeltas.entries()]
    .toSorted(([left], [right]) => {
      const [leftOutput = "0", leftContent = "0"] = left.split(":");
      const [rightOutput = "0", rightContent = "0"] = right.split(":");
      return Number(leftOutput) - Number(rightOutput) || Number(leftContent) - Number(rightContent);
    })
    .map(([, value]) => value)
    .join("");
}

function finalText(output: readonly ControlValue[], state: StreamState): string {
  let result = "";
  let textBytes = 0;
  const seen = new Set<string>();
  for (const [outputIndex, rawItem] of output.entries()) {
    if (!isObject(rawItem) || rawItem["type"] !== "message") continue;
    if (!Array.isArray(rawItem["content"])) protocolError("malformed-message-content");
    for (const [contentIndex, rawPart] of rawItem["content"].entries()) {
      if (!isObject(rawPart) || rawPart["type"] !== "output_text") continue;
      const textValue = rawPart["text"];
      if (typeof textValue !== "string") protocolError("malformed-output-text");
      const key = contentKey(outputIndex, contentIndex);
      seen.add(key);
      const delta = state.textDeltas.get(key);
      const done = state.textDone.get(key);
      if (
        (delta !== undefined && delta !== textValue) ||
        (done !== undefined && done !== textValue)
      ) {
        protocolError("output-text-mismatch");
      }
      result += textValue;
      textBytes += bytes(textValue);
      if (textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
    }
  }
  if ([...state.textDeltas.keys(), ...state.textDone.keys()].some((key) => !seen.has(key))) {
    protocolError("output-text-identity-mismatch");
  }
  return result;
}

function validateCompletion(
  state: StreamState,
  event: ControlObject,
): {
  readonly text: string;
  readonly calls: readonly ResponsesToolCall[];
  readonly usage: ControlObject | null;
} {
  const response = event["response"];
  if (!isObject(response) || response["status"] !== "completed")
    protocolError("malformed-completion");
  const responseId = requiredText(response["id"]);
  if (state.responseId !== undefined && state.responseId !== responseId)
    protocolError("response-identity-mismatch");
  if (!Array.isArray(response["output"]) || response["output"].length > MAX_OUTPUT_ITEMS) {
    protocolError("malformed-completion-output");
  }
  const output = response["output"];
  if (state.items.size !== output.length || state.doneItems.size !== output.length) {
    protocolError("output-item-count-mismatch");
  }
  const calls: ResponsesToolCall[] = [];
  for (const [index, rawItem] of output.entries()) {
    const actual = identity(rawItem);
    const added = state.items.get(index);
    if (!added || !sameIdentity(added, actual)) protocolError("output-item-identity-mismatch");
    if (actual.type !== "function_call") continue;
    const call = state.calls.get(index);
    const args = actual.initialArguments;
    if (
      !call ||
      !call.done ||
      call.arguments !== args ||
      (call.finalArguments !== undefined && call.finalArguments !== args)
    ) {
      protocolError("incomplete-tool-call");
    }
    const parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
    if (!isObject(parsed)) protocolError("tool-arguments-not-object");
    calls.push(
      Object.freeze({
        itemId: actual.id,
        callId: actual.callId as string,
        name: actual.name as string,
        arguments: args,
      }),
    );
  }
  const usageValue = response["usage"];
  const usage =
    usageValue === undefined || usageValue === null
      ? null
      : isObject(usageValue)
        ? freezeTree(usageValue)
        : protocolError("malformed-usage");
  return {
    text: finalText(output, state),
    calls: Object.freeze(calls),
    usage,
  };
}

function processEvent(state: StreamState, raw: ResponsesRawEvent): ResponsesResult | undefined {
  state.events.push(freezeTree(raw));
  const value = eventValue(raw);
  const type = requiredText(value["type"], "malformed-event-type");
  if (raw.sseEvent !== null && raw.sseEvent !== type) protocolError("sse-event-type-mismatch");
  responseIdentifier(state, value);

  if (type === "response.output_item.added") {
    const index = boundedIndex(value["output_index"]);
    const item = identity(value["item"]);
    if (state.items.has(index)) protocolError("duplicate-output-item");
    state.items.set(index, item);
    if (item.type === "function_call") {
      state.calls.set(index, {
        identity: item,
        arguments: item.initialArguments ?? "",
        done: false,
      });
    }
  } else if (type === "response.function_call_arguments.delta") {
    const index = boundedIndex(value["output_index"]);
    const item = state.items.get(index);
    const call = state.calls.get(index);
    const itemId = requiredText(value["item_id"]);
    const delta = value["delta"];
    if (
      !item ||
      !call ||
      item.type !== "function_call" ||
      item.id !== itemId ||
      state.doneItems.has(index) ||
      typeof delta !== "string"
    ) {
      protocolError("tool-delta-identity-mismatch");
    }
    const next = call.arguments + delta;
    if (bytes(next) > MAX_ARGUMENT_BYTES) protocolError("tool-arguments-limit-exceeded");
    call.arguments = next;
  } else if (type === "response.function_call_arguments.done") {
    const index = boundedIndex(value["output_index"]);
    const call = state.calls.get(index);
    if (!call || call.identity.id !== requiredText(value["item_id"]))
      protocolError("tool-final-identity-mismatch");
    const args = value["arguments"];
    if (typeof args !== "string" || args !== call.arguments)
      protocolError("tool-final-arguments-mismatch");
    call.finalArguments = args;
  } else if (type === "response.output_item.done") {
    const index = boundedIndex(value["output_index"]);
    const added = state.items.get(index);
    const finished = identity(value["item"]);
    if (!added || !sameIdentity(added, finished)) protocolError("output-item-identity-mismatch");
    if (state.doneItems.has(index)) protocolError("duplicate-output-item-done");
    state.doneItems.add(index);
    if (finished.type === "function_call") {
      const call = state.calls.get(index);
      const args = finished.initialArguments;
      if (
        !call ||
        args === undefined ||
        args !== call.arguments ||
        (call.finalArguments !== undefined && args !== call.finalArguments)
      ) {
        protocolError("tool-final-arguments-mismatch");
      }
      call.done = true;
    }
  } else if (type === "response.output_text.delta") {
    const index = boundedIndex(value["output_index"]);
    const contentIndex = boundedIndex(value["content_index"]);
    const item = state.items.get(index);
    const itemId = requiredText(value["item_id"]);
    const delta = value["delta"];
    if (
      !item ||
      item.type !== "message" ||
      item.id !== itemId ||
      state.doneItems.has(index) ||
      typeof delta !== "string"
    ) {
      protocolError("output-text-identity-mismatch");
    }
    appendText(state, contentKey(index, contentIndex), delta);
    if (!state.projectProgress(partialText(state))) {
      protocolError("credential-reflected-in-response");
    }
  } else if (type === "response.output_text.done") {
    const index = boundedIndex(value["output_index"]);
    const contentIndex = boundedIndex(value["content_index"]);
    const item = state.items.get(index);
    const itemId = requiredText(value["item_id"]);
    const final = value["text"];
    if (!item || item.type !== "message" || item.id !== itemId || typeof final !== "string") {
      protocolError("output-text-identity-mismatch");
    }
    const key = contentKey(index, contentIndex);
    if (state.textDone.has(key) || state.doneItems.has(index)) {
      protocolError("output-text-after-done");
    }
    const delta = state.textDeltas.get(key);
    if (delta !== undefined && delta !== final) protocolError("output-text-mismatch");
    state.textDone.set(key, final);
  } else if (type === "response.completed") {
    const completed = validateCompletion(state, value);
    if (!state.projectProgress(completed.text, true)) {
      protocolError("credential-reflected-in-response");
    }
    const base = resultBase(state.selection, state.events, completed.text, completed.usage);
    return Object.freeze({ ...base, toolCalls: completed.calls, status: "completed" });
  } else if (type === "response.failed" || type === "error") {
    const response = isObject(value["response"]) ? value["response"] : undefined;
    const errorValue = value["error"] ?? response?.["error"];
    const error = providerError(errorValue);
    return responseResult(state.selection, state.events, partialText(state), "failed", error);
  } else if (type === "response.incomplete") {
    return responseResult(state.selection, state.events, partialText(state), "incomplete", {
      kind: "provider-incomplete",
    });
  }
  return undefined;
}

interface SseParserOptions {
  readonly onEvent: (event: ResponsesRawEvent) => boolean;
}

class SseParser {
  readonly #onEvent: SseParserOptions["onEvent"];
  #line = "";
  #pendingCR = false;
  #frame = "";
  #frameBytes = 0;
  #data: string[] = [];
  #event: string | null = null;
  #id: string | null = null;
  #frames = 0;
  #stopped = false;

  constructor({ onEvent }: SseParserOptions) {
    this.#onEvent = onEvent;
  }

  feed(value: string): void {
    for (const char of value) {
      if (this.#pendingCR) {
        this.#pendingCR = false;
        this.#processLine(char === "\n" ? "\r\n" : "\r");
        if (this.#stopped) return;
        if (char === "\n") continue;
      }
      if (char === "\r") this.#pendingCR = true;
      else if (char === "\n") {
        this.#processLine("\n");
        if (this.#stopped) return;
      } else {
        this.#line += char;
        if (this.#line.length > MAX_EVENT_BYTES) protocolError("event-limit-exceeded");
      }
    }
  }

  finish(): void {
    if (this.#pendingCR) {
      this.#pendingCR = false;
      this.#processLine("\r");
    }
    this.#line = "";
    this.#frame = "";
    this.#frameBytes = 0;
    this.#data = [];
    this.#event = null;
    this.#id = null;
  }

  #processLine(delimiter: string): void {
    const line = this.#line;
    this.#line = "";
    this.#frame += line + delimiter;
    this.#frameBytes += bytes(line + delimiter);
    if (this.#frameBytes > MAX_EVENT_BYTES) protocolError("event-limit-exceeded");
    if (line === "") {
      this.#dispatch();
      return;
    }
    if (line.startsWith(":")) return;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let fieldValue = separator === -1 ? "" : line.slice(separator + 1);
    if (fieldValue.startsWith(" ")) fieldValue = fieldValue.slice(1);
    if (field === "data") this.#data.push(fieldValue);
    else if (field === "event") this.#event = fieldValue || null;
    else if (field === "id" && !fieldValue.includes("\0")) this.#id = fieldValue;
  }

  #dispatch(): void {
    if (this.#data.length === 0) {
      this.#reset();
      return;
    }
    if (++this.#frames > MAX_EVENTS) protocolError("event-count-limit-exceeded");
    const data = this.#data.join("\n");
    const parsed = parseControlFrame(new TextEncoder().encode(`${data}\n`)).value;
    if (!isObject(parsed)) protocolError("event-payload-not-object");
    const type = requiredText(parsed["type"], "malformed-event-type");
    const event = freezeTree({
      type,
      sseEvent: this.#event,
      id: this.#id,
      data,
      raw: this.#frame,
      payload: parsed,
    });
    this.#reset();
    this.#stopped = this.#onEvent(event);
  }

  #reset(): void {
    this.#frame = "";
    this.#frameBytes = 0;
    this.#data = [];
    this.#event = null;
    this.#id = null;
  }
}

function failureBase(
  selection: PinnedSelection,
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ResponsesError,
  usage: ControlObject | null = null,
): ResponsesResult {
  return responseResult(selection, state.events, partialText(state), status, error, usage);
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** Internal Responses API boundary. It performs no tool execution, persistence, retry, or fallback. */
export async function requestResponses(
  request: ResponsesRequest,
  fetcher: typeof fetch = fetch,
): Promise<ResponsesResult> {
  const selection = pinSelection(request.selection);
  const body = requestBody(request.body, selection);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    projectProgress: createSafeProgress(selection.apiKey, request.onProgress),
    events: [],
    items: new Map(),
    doneItems: new Set(),
    calls: new Map(),
    textDeltas: new Map(),
    textDone: new Map(),
    textBytes: 0,
  };
  if (signal?.aborted) {
    return failureBase(selection, state, "cancelled", { kind: "cancelled-before-send" });
  }

  let response: Response;
  try {
    response = await fetcher(selection.service === "xai" ? XAI_ENDPOINT : OPENAI_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${selection.apiKey}`,
        accept: "text/event-stream",
        "content-type": "application/json",
      },
      body,
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
  } catch {
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "request",
    });
  }

  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await cancelBody(response);
    return failureBase(selection, state, "rejected", { kind: "redirect", status: response.status });
  }
  if (!response.ok) {
    await cancelBody(response);
    if (response.status === 401 || response.status === 403) {
      return failureBase(selection, state, "rejected", {
        kind: "unauthorized",
        status: response.status,
      });
    }
    if (response.status === 429) {
      return failureBase(selection, state, "rejected", {
        kind: "rate-limited",
        status: response.status,
      });
    }
    if (response.status === 408 || response.status >= 500) {
      return failureBase(selection, state, "unknown", { kind: "http", status: response.status });
    }
    return failureBase(selection, state, "rejected", { kind: "http", status: response.status });
  }
  if (
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "text/event-stream"
  ) {
    await cancelBody(response);
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "unexpected-content-type",
    });
  }
  if (!response.body) {
    return failureBase(selection, state, "unknown", {
      kind: "protocol",
      reason: "missing-stream-body",
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let terminal: ResponsesResult | undefined;
  let receivedBytes = 0;
  let ended = false;
  const parser = new SseParser({
    onEvent: (event) => {
      terminal = processEvent(state, event);
      return terminal !== undefined;
    },
  });

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        ended = true;
        parser.feed(decoder.decode());
        parser.finish();
        return (
          terminal ??
          failureBase(selection, state, "unknown", { kind: "transport", phase: "stream" })
        );
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      parser.feed(decoder.decode(next.value, { stream: true }));
      if (terminal) return terminal;
    }
  } catch (error) {
    if (error instanceof ResponsesProtocolError) {
      return failureBase(selection, state, "unknown", { kind: "protocol", reason: error.reason });
    }
    return failureBase(selection, state, "unknown", {
      kind: signal?.aborted ? "cancelled" : "transport",
      phase: "stream",
    });
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
