import {
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress, reflectsSelectedCredential } from "../_shared/safe-progress.ts";

const OPENAI_ENDPOINT = "https://api.openai.com/v1/responses";
const XAI_ENDPOINT = "https://api.x.ai/v1/responses";
const META_ENDPOINT = "https://api.meta.ai/v1/responses";
const AZURE_RESOURCE_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])\.openai\.azure\.com$/u;
const ENCRYPTED_REASONING = "reasoning.encrypted_content";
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
  /** Omission preserves OpenAI Responses; alternate services must be explicit. */
  readonly service?: "openai" | "xai" | "meta" | "azure";
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
}

export type MetaReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface MetaResponsesOptions {
  readonly reasoning?: { readonly effort: MetaReasoningEffort };
  readonly maxOutputTokens?: number;
  readonly promptCacheRetention?: "in_memory" | "24h";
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
  readonly provider: "openai-responses" | "xai-responses" | "meta-responses" | "azure-responses";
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
  readonly service: "openai" | "xai" | "meta" | "azure";
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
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

export function captureMetaResponsesOptions(value: unknown): MetaResponsesOptions | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Meta Responses options must be an object");
  }
  const fields = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(fields);
  if (
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
    keys.some(
      (key) =>
        typeof key !== "string" ||
        !["reasoning", "maxOutputTokens", "promptCacheRetention"].includes(key),
    )
  ) {
    throw new TypeError("Meta Responses options contain an unsupported setting");
  }
  const selected = (key: string): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(fields, key);
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("Meta Responses options must contain data values");
    }
    return descriptor.value;
  };
  let reasoning: MetaResponsesOptions["reasoning"];
  if (keys.includes("reasoning")) {
    const rawReasoning = selected("reasoning");
    if (
      rawReasoning === null ||
      typeof rawReasoning !== "object" ||
      Array.isArray(rawReasoning) ||
      (Object.getPrototypeOf(rawReasoning) !== Object.prototype &&
        Object.getPrototypeOf(rawReasoning) !== null)
    ) {
      throw new TypeError("Meta Responses reasoning options must be an object");
    }
    const reasoningFields = rawReasoning as Record<string, unknown>;
    const reasoningKeys = Reflect.ownKeys(reasoningFields);
    const effortDescriptor = Object.getOwnPropertyDescriptor(reasoningFields, "effort");
    const effort = effortDescriptor?.value;
    if (
      reasoningKeys.length !== 1 ||
      reasoningKeys[0] !== "effort" ||
      !effortDescriptor?.enumerable ||
      !Object.hasOwn(effortDescriptor, "value") ||
      (effort !== "minimal" &&
        effort !== "low" &&
        effort !== "medium" &&
        effort !== "high" &&
        effort !== "xhigh")
    ) {
      throw new TypeError("Meta Responses reasoning effort is unsupported");
    }
    reasoning = Object.freeze({ effort });
  }
  let maxOutputTokens: number | undefined;
  if (keys.includes("maxOutputTokens")) {
    const selectedLimit = selected("maxOutputTokens");
    if (
      typeof selectedLimit !== "number" ||
      !Number.isSafeInteger(selectedLimit) ||
      selectedLimit < 16
    ) {
      throw new TypeError("Meta Responses maxOutputTokens must be a safe integer of at least 16");
    }
    maxOutputTokens = selectedLimit;
  }
  let promptCacheRetention: "in_memory" | "24h" | undefined;
  if (keys.includes("promptCacheRetention")) {
    const retention = selected("promptCacheRetention");
    if (retention !== "in_memory" && retention !== "24h") {
      throw new TypeError("Meta Responses promptCacheRetention is unsupported");
    }
    promptCacheRetention = retention;
  }
  return Object.freeze({
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(promptCacheRetention === undefined ? {} : { promptCacheRetention }),
  });
}

export function captureAzureResponsesResourceHost(value: unknown): string {
  if (typeof value !== "string" || !AZURE_RESOURCE_HOST_PATTERN.test(value)) {
    throw new TypeError(
      "Azure Responses resource host must be a canonical <resource>.openai.azure.com hostname",
    );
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
    !["accountId", "apiKey", "model"].every((key) => keys.includes(key)) ||
    keys.some(
      (key) =>
        key !== "accountId" &&
        key !== "apiKey" &&
        key !== "model" &&
        key !== "service" &&
        key !== "azureResourceHost" &&
        key !== "metaOptions",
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
  if (!/^[\x21-\x7e]+$/u.test(apiKey)) throw new TypeError("API key must be a bounded ASCII token");
  const service = keys.includes("service") ? selected("service") : "openai";
  if (service !== "openai" && service !== "xai" && service !== "meta" && service !== "azure") {
    throw new TypeError("Responses service is unsupported");
  }
  if (keys.includes("metaOptions") && service !== "meta") {
    throw new TypeError("Meta Responses options require the Meta service");
  }
  const metaOptions = captureMetaResponsesOptions(
    keys.includes("metaOptions") ? selected("metaOptions") : undefined,
  );
  const azureResourceHost = keys.includes("azureResourceHost")
    ? captureAzureResponsesResourceHost(selected("azureResourceHost"))
    : undefined;
  if ((service === "azure") !== (azureResourceHost !== undefined)) {
    throw new TypeError("Azure Responses requires its explicit resource host only");
  }
  if (azureResourceHost !== undefined && reflectsSelectedCredential(azureResourceHost, apiKey)) {
    throw new TypeError("Azure Responses resource host must not contain credential bytes");
  }
  const accountId = text(selected("accountId"), "account identity");
  const model = text(selected("model"), "model");
  if (reflectsSelectedCredential(accountId, apiKey) || reflectsSelectedCredential(model, apiKey)) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({
    accountId,
    apiKey,
    model,
    service,
    ...(azureResourceHost === undefined ? {} : { azureResourceHost }),
    ...(metaOptions === undefined ? {} : { metaOptions }),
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

function metaCallId(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 64) {
    throw new TypeError("Meta Responses call_id must contain 1 to 64 characters");
  }
  return value;
}

function metaToolName(value: unknown): void {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 64 ||
    !/^[A-Za-z0-9_.-]+$/u.test(value) ||
    (value.match(/\./gu)?.length ?? 0) > 1
  ) {
    throw new TypeError("Meta Responses function name is unsupported");
  }
}

function metaMessage(value: Record<string, unknown>, output: boolean): void {
  const role = value["role"];
  if ((role !== "user" && role !== "assistant") || (output && role !== "assistant")) {
    throw new TypeError("Meta Responses message role is unsupported");
  }
  if (Object.hasOwn(value, "phase")) {
    if (
      role !== "assistant" ||
      (value["phase"] !== "commentary" && (output || value["phase"] !== "final_answer"))
    ) {
      throw new TypeError("Meta Responses message phase is unsupported");
    }
  }
  const content = value["content"];
  if (typeof content === "string" && !output) return;
  if (!Array.isArray(content) || (output && typeof content === "string")) {
    throw new TypeError("Meta Responses text-only message content is required");
  }
  for (const part of content) {
    const block = object(part);
    const expectedType = role === "user" ? "input_text" : "output_text";
    if (block?.["type"] !== expectedType || typeof block["text"] !== "string") {
      throw new TypeError("Meta Responses text-only message content is required");
    }
    if (Object.hasOwn(block, "annotations") && !Array.isArray(block["annotations"])) {
      throw new TypeError("Meta Responses text annotations are malformed");
    }
  }
}

function validateMetaItems(
  input: unknown,
  options: { readonly output: boolean; readonly requireCallResults: boolean },
): ControlValue[] | undefined {
  if (typeof input === "string" && !options.output) return undefined;
  if (!Array.isArray(input))
    throw new TypeError("Meta Responses input must be text or native items");
  const items: ControlValue[] = [];
  const itemIds = new Set<string>();
  const callIds = new Set<string>();
  const pendingCalls = new Set<string>();
  const assistantText: Record<string, unknown>[] = [];
  let needsAssistantAfterReasoning = false;
  for (const raw of input) {
    const item = object(raw);
    if (!item) throw new TypeError("Meta Responses input item is malformed");
    const type = item["type"];
    const id = item["id"];
    if (id === undefined) {
      if (options.output) throw new TypeError("Meta Responses item identity is malformed");
    } else {
      if (typeof id !== "string" || id.length === 0 || id.length > 256 || itemIds.has(id)) {
        throw new TypeError("Meta Responses item identity is malformed");
      }
      itemIds.add(id);
    }
    if (item["status"] !== undefined && item["status"] !== "completed") {
      throw new TypeError("Meta Responses input contains an incomplete item");
    }
    if (type === "reasoning") {
      const encrypted = item["encrypted_content"];
      if (typeof encrypted !== "string" || encrypted.length === 0) {
        throw new TypeError("Meta Responses reasoning item is missing encrypted content");
      }
      if (item["summary"] !== undefined && !Array.isArray(item["summary"])) {
        throw new TypeError("Meta Responses reasoning summary is malformed");
      }
      if (needsAssistantAfterReasoning) {
        throw new TypeError("Meta Responses reasoning items are out of order");
      }
      needsAssistantAfterReasoning = true;
      items.push(
        !options.output && item["summary"] === undefined
          ? ({ ...item, summary: [] } as ControlValue)
          : (raw as ControlValue),
      );
      continue;
    }
    if (type === "function_call") {
      const callId = metaCallId(item["call_id"]);
      metaToolName(item["name"]);
      const args = item["arguments"];
      if (typeof args !== "string") {
        throw new TypeError("Meta Responses function arguments are malformed");
      }
      const parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
      if (!object(parsed))
        throw new TypeError("Meta Responses function arguments must be an object");
      if (callIds.has(callId)) throw new TypeError("Meta Responses call identity is duplicated");
      callIds.add(callId);
      if (!options.output) pendingCalls.add(callId);
      if (needsAssistantAfterReasoning) needsAssistantAfterReasoning = false;
      for (const message of assistantText) {
        if (message["phase"] !== "commentary") {
          throw new TypeError("Meta Responses assistant text before a call must be commentary");
        }
      }
      assistantText.length = 0;
      items.push(raw as ControlValue);
      continue;
    }
    if (type === "function_call_output") {
      if (options.output || needsAssistantAfterReasoning) {
        throw new TypeError("Meta Responses function output is out of order");
      }
      const callId = metaCallId(item["call_id"]);
      if (typeof item["output"] !== "string" || !pendingCalls.delete(callId)) {
        throw new TypeError("Meta Responses function call/output pairing is incomplete");
      }
      assistantText.length = 0;
      items.push(raw as ControlValue);
      continue;
    }
    if (type === "message" || (type === undefined && !options.output)) {
      if (needsAssistantAfterReasoning && item["role"] !== "assistant") {
        throw new TypeError("Meta Responses reasoning must precede an assistant item");
      }
      metaMessage(item, options.output);
      if (needsAssistantAfterReasoning) needsAssistantAfterReasoning = false;
      if (item["role"] === "user") assistantText.length = 0;
      else if (
        (typeof item["content"] === "string" && item["content"] !== "") ||
        (Array.isArray(item["content"]) &&
          item["content"].some((part) => {
            const block = object(part);
            return block?.["type"] === "output_text" && block["text"] !== "";
          }))
      ) {
        assistantText.push(item);
      }
      items.push(raw as ControlValue);
      continue;
    }
    throw new TypeError("Meta Responses input item type is unsupported");
  }
  if (needsAssistantAfterReasoning) {
    throw new TypeError("Meta Responses reasoning item has no following assistant item");
  }
  if (options.requireCallResults && pendingCalls.size > 0) {
    throw new TypeError("Meta Responses function call/output pairing is incomplete");
  }
  return items;
}

export function validateMetaResponsesInput(input: unknown): ControlValue[] | undefined {
  return validateMetaItems(input, { output: false, requireCallResults: true });
}

function validateMetaResponseOutput(output: readonly ControlValue[]): void {
  validateMetaItems(output, { output: true, requireCallResults: false });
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

function validateMetaTools(tools: unknown): void {
  if (tools === undefined) return;
  if (!Array.isArray(tools)) {
    throw new TypeError("Meta Responses accepts client function tools only");
  }
  for (const tool of tools) {
    const definition = object(tool);
    if (
      !definition ||
      definition["type"] !== "function" ||
      typeof definition["name"] !== "string" ||
      !object(definition["parameters"]) ||
      (definition["description"] !== undefined && typeof definition["description"] !== "string") ||
      (definition["strict"] !== undefined && typeof definition["strict"] !== "boolean") ||
      Object.keys(definition).some(
        (key) => !["type", "name", "description", "parameters", "strict"].includes(key),
      )
    ) {
      throw new TypeError("Meta Responses accepts documented client function tools only");
    }
    metaToolName(definition["name"]);
    if (object(definition["parameters"])?.["type"] !== "object") {
      throw new TypeError("Meta Responses function parameters must use an object schema");
    }
  }
}

export function serializeResponsesRequestBody(
  body: ControlObject,
  selection: Pick<ResponsesSelection, "model" | "service" | "metaOptions">,
): string {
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
      (!Array.isArray(include) || include.some((value) => value !== ENCRYPTED_REASONING))
    ) {
      throw new TypeError("xAI Responses include values are unsupported in this private path");
    }
    const selectedInclude = Array.isArray(include) ? include : [];
    const payload = Object.assign(Object.create(null), fields, {
      model: selection.model,
      stream: true,
      store: false,
      include: [...new Set([...selectedInclude, ENCRYPTED_REASONING])],
    }) as ControlObject;
    return boundedFrame(payload);
  }
  if (selection.service === "meta") {
    const allowed = new Set([
      "input",
      "instructions",
      "tools",
      "store",
      "include",
      "reasoning",
      "max_output_tokens",
      "prompt_cache_retention",
    ]);
    if (Object.keys(fields).some((key) => !allowed.has(key))) {
      throw new TypeError("Meta Responses request contains an unsupported control");
    }
    const normalizedInput = validateMetaResponsesInput(fields["input"]);
    if (normalizedInput !== undefined) fields["input"] = normalizedInput;
    validateMetaTools(fields["tools"]);
    if (fields["instructions"] !== undefined && typeof fields["instructions"] !== "string") {
      throw new TypeError("Meta Responses instructions must be text");
    }
    if (fields["store"] !== undefined && fields["store"] !== false) {
      throw new TypeError("stateless Meta Responses requests require store:false");
    }
    const include = fields["include"];
    if (
      include !== undefined &&
      (!Array.isArray(include) || include.some((value) => value !== ENCRYPTED_REASONING))
    ) {
      throw new TypeError("Meta Responses include values are unsupported in this private path");
    }
    const bodyOptions = captureMetaResponsesOptions({
      ...(fields["reasoning"] === undefined ? {} : { reasoning: fields["reasoning"] }),
      ...(fields["max_output_tokens"] === undefined
        ? {}
        : { maxOutputTokens: fields["max_output_tokens"] }),
      ...(fields["prompt_cache_retention"] === undefined
        ? {}
        : { promptCacheRetention: fields["prompt_cache_retention"] }),
    });
    if (JSON.stringify(bodyOptions ?? {}) !== JSON.stringify(selection.metaOptions ?? {})) {
      throw new TypeError("Meta Responses body settings do not match the selected profile");
    }
    const selectedInclude = Array.isArray(include) ? include : [];
    const payload = Object.assign(Object.create(null), fields, {
      model: selection.model,
      stream: true,
      store: false,
      include: [...new Set([...selectedInclude, ENCRYPTED_REASONING])],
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
    provider:
      selection.service === "xai"
        ? "xai-responses"
        : selection.service === "meta"
          ? "meta-responses"
          : selection.service === "azure"
            ? "azure-responses"
            : "openai-responses",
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
  credentialRefused?: boolean;
  refusedUsage?: ControlObject | null;
  refusedText?: string;
  responseId?: string;
  textBytes: number;
}

function containsCredential(value: ControlValue | undefined, apiKey: string): boolean {
  if (typeof value === "string") return reflectsSelectedCredential(value, apiKey);
  if (Array.isArray(value)) return value.some((entry) => containsCredential(entry, apiKey));
  if (isObject(value)) {
    return Object.entries(value).some(
      ([key, entry]) =>
        reflectsSelectedCredential(key, apiKey) || containsCredential(entry, apiKey),
    );
  }
  return false;
}

function embeddedOutputIsSafe(value: ControlValue | undefined, apiKey: string): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (const item of value) {
    if (!isObject(item) || typeof item["type"] !== "string" || item["type"].length === 0)
      return false;
    const args = item["arguments"];
    if (item["type"] !== "function_call" && args === undefined) continue;
    if (typeof args !== "string") return false;
    try {
      const parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
      if (!isObject(parsed) || containsCredential(parsed, apiKey)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function retainEvent(state: StreamState, event: ResponsesRawEvent): void {
  const response = event.payload["response"];
  if (isObject(response) && !embeddedOutputIsSafe(response["output"], state.selection.apiKey)) {
    if (
      event.type === "response.failed" ||
      event.type === "error" ||
      event.type === "response.incomplete"
    ) {
      state.refusedUsage = refusedUsage(response["usage"]);
    }
    // Raw, data and payload are copies of one aggregate, not independently safe projections.
    return;
  }
  state.events.push(freezeTree(event));
}

function refusedUsage(value: ControlValue | undefined): ControlObject | null {
  if (!isObject(value)) return null;
  const usage: Record<string, ControlValue> = {};
  for (const key of ["input_tokens", "output_tokens", "total_tokens"]) {
    const count = value[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) usage[key] = count;
  }
  for (const key of ["input_tokens_details", "output_tokens_details"]) {
    const details = value[key];
    if (!isObject(details)) continue;
    const counts: Record<string, ControlValue> = {};
    for (const name of ["cached_tokens", "reasoning_tokens"]) {
      const count = details[name];
      if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0)
        counts[name] = count;
    }
    if (Object.keys(counts).length > 0) usage[key] = Object.freeze(counts);
  }
  return Object.keys(usage).length > 0 ? Object.freeze(usage) : null;
}

function refuseCredential(state: StreamState): never {
  state.credentialRefused = true;
  protocolError("credential-reflected-in-response");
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
  const completedText = finalText(output, state);
  state.refusedText = completedText;
  if (state.items.size !== output.length || state.doneItems.size !== output.length) {
    protocolError("output-item-count-mismatch");
  }
  if (state.selection.service === "meta") {
    try {
      validateMetaResponseOutput(output);
    } catch {
      protocolError("malformed-meta-output");
    }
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
    if (
      reflectsSelectedCredential(args, state.selection.apiKey) ||
      containsCredential(parsed, state.selection.apiKey)
    ) {
      refuseCredential(state);
    }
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
    text: completedText,
    calls: Object.freeze(calls),
    usage,
  };
}

function processEvent(state: StreamState, raw: ResponsesRawEvent): ResponsesResult | undefined {
  const value = eventValue(raw);
  const completedResponse = value["response"];
  if (value["type"] === "response.completed" && isObject(completedResponse)) {
    state.refusedUsage = refusedUsage(completedResponse["usage"]);
  }
  if (
    containsCredential(value, state.selection.apiKey) ||
    [raw.id, raw.sseEvent, raw.data, raw.raw].some((field) =>
      reflectsSelectedCredential(field ?? undefined, state.selection.apiKey),
    )
  ) {
    if (
      isObject(completedResponse) &&
      completedResponse["status"] === "completed" &&
      Array.isArray(completedResponse["output"])
    ) {
      try {
        state.refusedText = finalText(completedResponse["output"], state);
      } catch {
        // Invalid completed text cannot replace the independently assembled projection.
      }
    }
    refuseCredential(state);
  }
  const type = requiredText(value["type"], "malformed-event-type");
  if (state.selection.service === "meta" && type.startsWith("response.reasoning_text.")) {
    protocolError("unsupported-reasoning-event");
  }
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
      refuseCredential(state);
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
      refuseCredential(state);
    }
    retainEvent(state, raw);
    const base = resultBase(state.selection, state.events, completed.text, completed.usage);
    return Object.freeze({ ...base, toolCalls: completed.calls, status: "completed" });
  } else if (type === "response.failed" || type === "error") {
    const response = isObject(value["response"]) ? value["response"] : undefined;
    const errorValue = value["error"] ?? response?.["error"];
    const error = providerError(errorValue);
    retainEvent(state, raw);
    return failureBase(state.selection, state, "failed", error, state.refusedUsage ?? null);
  } else if (type === "response.incomplete") {
    retainEvent(state, raw);
    return failureBase(
      state.selection,
      state,
      "incomplete",
      { kind: "provider-incomplete" },
      state.refusedUsage ?? null,
    );
  }
  retainEvent(state, raw);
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
  if (state.credentialRefused) {
    const textValue = state.refusedText ?? partialText(state);
    return responseResult(
      {
        ...selection,
        accountId: reflectsSelectedCredential(selection.accountId, selection.apiKey)
          ? ""
          : selection.accountId,
        model: reflectsSelectedCredential(selection.model, selection.apiKey) ? "" : selection.model,
      },
      [],
      reflectsSelectedCredential(textValue, selection.apiKey) ? "" : textValue,
      status,
      error,
      state.refusedUsage ?? null,
    );
  }
  const safeCalls = new Set(
    [...state.calls]
      .filter(([, call]) => {
        if (reflectsSelectedCredential(call.arguments, selection.apiKey)) return false;
        try {
          const parsed = parseControlFrame(new TextEncoder().encode(`${call.arguments}\n`)).value;
          return isObject(parsed) && !containsCredential(parsed, selection.apiKey);
        } catch {
          // Incomplete arguments have no established credential-safe projection.
          return false;
        }
      })
      .map(([index]) => index),
  );
  const events = state.events.filter((event) => {
    const index = event.payload["output_index"];
    return typeof index !== "number" || !state.calls.has(index) || safeCalls.has(index);
  });
  return responseResult(selection, events, partialText(state), status, error, usage);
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
  const body = serializeResponsesRequestBody(request.body, selection);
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
    const endpoint =
      selection.service === "xai"
        ? XAI_ENDPOINT
        : selection.service === "meta"
          ? META_ENDPOINT
          : selection.service === "azure"
            ? `https://${captureAzureResponsesResourceHost(selection.azureResourceHost)}/openai/v1/responses`
            : OPENAI_ENDPOINT;
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        ...(selection.service === "azure"
          ? { "api-key": selection.apiKey }
          : { authorization: `Bearer ${selection.apiKey}` }),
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
