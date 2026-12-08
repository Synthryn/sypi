import { createParser } from "eventsource-parser";
import { encodeRpcNotification, parseRpcEnvelope } from "../../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { createSafeProgress } from "../_shared/safe-progress.ts";

const ORIGIN = "https://generativelanguage.googleapis.com";
const MAX_STREAM_BYTES = 4 * 1_048_576;
const MAX_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_EVENTS = 4096;
const MAX_CANDIDATES = 256;
const MAX_FUNCTION_CALLS = 256;
const MAX_TEXT_BYTES = 1_048_576;

export interface GenerateContentSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

/** Native GenerateContentRequest fields; model and streaming live in the endpoint. */
interface GenerateContentRequest {
  readonly selection: GenerateContentSelection;
  readonly body: ControlObject;
  readonly signal?: AbortSignal;
  readonly onProgress?: (text: string) => void;
  /** Fed the thought text so far, when the stream carries thought parts. */
  readonly onReasoning?: (text: string) => void;
  /** Fed each piece of tool-call input as it streams in; never shown to the person. */
  readonly onToolInput?: (text: string) => void;
}

interface RequestSnapshot {
  readonly body: string;
  readonly candidateCount: number;
}

interface GenerateContentRawEvent {
  readonly type: string;
  readonly sseEvent: string | null;
  readonly id: string | null;
  /** SSE data after the protocol's multiline joining rule. */
  readonly data: string;
  /** Parsed GenerateContent response, retaining provider-native fields. */
  readonly payload: ControlObject;
}

export interface GenerateContentFunctionCall {
  readonly chunkIndex: number;
  readonly partIndex: number;
  readonly id?: string;
  readonly name: string;
  readonly args?: ControlObject;
  /** Original provider part, including thoughtSignature and opaque metadata. */
  readonly part: ControlObject;
}

export interface GenerateContentCandidate {
  readonly index: number;
  /** Original candidate snapshots in stream order; candidates never share a call list. */
  readonly chunks: readonly ControlObject[];
  readonly text: string;
  readonly functionCalls: readonly GenerateContentFunctionCall[];
  readonly finishReason: string | null;
  readonly finishMessage: string | null;
}

type GenerateContentError =
  | {
      readonly kind: "provider";
      readonly code?: number;
      readonly status?: string;
      readonly message?: string;
    }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "incomplete"; readonly reason: string }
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
  readonly provider: "google-generate-content";
  readonly accountId: string;
  readonly model: string;
  readonly candidates: readonly GenerateContentCandidate[];
  readonly promptFeedback: ControlObject | null;
  readonly usageMetadata: ControlObject | null;
  readonly events: readonly GenerateContentRawEvent[];
}

export type GenerateContentResult =
  | (ResultBase & { readonly status: "completed" })
  | (ResultBase & {
      readonly status: "blocked";
      readonly error: Extract<GenerateContentError, { kind: "blocked" }>;
    })
  | (ResultBase & {
      readonly status: "incomplete";
      readonly error: Extract<GenerateContentError, { kind: "incomplete" }>;
    })
  | (ResultBase & {
      readonly status: "failed";
      readonly error: Extract<GenerateContentError, { kind: "provider" }>;
    })
  | (ResultBase & {
      readonly status: "rejected";
      readonly error: Extract<
        GenerateContentError,
        { kind: "unauthorized" | "rate-limited" | "http" | "redirect" }
      >;
    })
  | (ResultBase & {
      readonly status: "unknown";
      readonly error: Extract<
        GenerateContentError,
        { kind: "transport" | "protocol" | "cancelled" }
      >;
    })
  | (ResultBase & {
      readonly status: "cancelled";
      readonly error: Extract<GenerateContentError, { kind: "cancelled-before-send" }>;
    });

interface PinnedSelection {
  readonly accountId: string;
  readonly apiKey: string;
  readonly model: string;
}

interface MutableCandidate {
  readonly index: number;
  readonly chunks: ControlObject[];
  text: string;
  reflectionText: string;
  thoughtText: string;
  finishReason?: string;
  finishMessage?: string;
}

interface StreamState {
  readonly selection: PinnedSelection;
  readonly candidateCount: number;
  readonly projectProgress: (text: string, complete?: boolean) => boolean;
  readonly onReasoning: ((text: string) => void) | undefined;
  readonly onToolInput: ((text: string) => void) | undefined;
  readonly events: GenerateContentRawEvent[];
  readonly candidates: Map<number, MutableCandidate>;
  textBytes: number;
  functionCallCount: number;
  promptFeedback?: ControlObject;
  promptBlockReason?: string;
  usageMetadata?: ControlObject;
}

class GenerateContentProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function protocolError(reason: string): never {
  throw new GenerateContentProtocolError(reason);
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

function pinSelection(selection: GenerateContentSelection): PinnedSelection {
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
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(model)) {
    throw new TypeError("model must be a single safe model identifier");
  }
  if (reflectsCredential(accountId, apiKey) || reflectsCredential(model, apiKey)) {
    throw new TypeError("provider identity must not contain the API key");
  }
  return Object.freeze({ accountId, apiKey, model });
}

function reflectsCredential(value: string | undefined, apiKey: string): boolean {
  if (value === undefined) return false;
  if (value.includes(apiKey)) return true;
  const escapedKey = JSON.stringify(apiKey).slice(1, -1);
  return escapedKey !== apiKey && value.includes(escapedKey);
}

function payloadReflectsCredential(value: ControlValue, apiKey: string): boolean {
  if (typeof value === "string") return reflectsCredential(value, apiKey);
  if (Array.isArray(value)) return value.some((entry) => payloadReflectsCredential(entry, apiKey));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).some(
      ([key, entry]) =>
        reflectsCredential(key, apiKey) ||
        (entry !== undefined && payloadReflectsCredential(entry, apiKey)),
    );
  }
  return false;
}

export function serializeGenerateContentRequestBody(
  body: ControlObject,
  apiKey: string,
): RequestSnapshot {
  const original = parseRpcEnvelope(
    encodeRpcNotification("provider.generate-content.snapshot", body),
  );
  if (original.kind !== "notification" || !object(original.params)) {
    throw new TypeError("GenerateContent request body must be bounded JSON data");
  }
  const fields = original.params as ControlObject;
  if (!Array.isArray(fields["contents"]) || fields["contents"].length === 0) {
    throw new TypeError("GenerateContent request requires native contents");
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
      "x-goog-api-key",
      "key",
    ].some((key) => Object.hasOwn(fields, key))
  ) {
    throw new TypeError("model, streaming, and credentials are selected outside the request body");
  }
  if (payloadReflectsCredential(fields, apiKey)) {
    throw new TypeError("request body must not contain the selected API key");
  }
  const configuredCandidateCounts: number[] = [];
  for (const configName of ["generationConfig", "generation_config"] as const) {
    const config = fields[configName];
    if (config === undefined) continue;
    if (!isObject(config)) throw new TypeError(`${configName} must be a native object`);
    for (const countName of ["candidateCount", "candidate_count"] as const) {
      const count = config[countName];
      if (count === undefined) continue;
      if (
        typeof count !== "number" ||
        !Number.isSafeInteger(count) ||
        count < 1 ||
        count > MAX_CANDIDATES
      ) {
        throw new TypeError("generationConfig candidate count must be a bounded positive integer");
      }
      configuredCandidateCounts.push(count);
    }
  }
  const candidateCount = configuredCandidateCounts[0] ?? 1;
  if (configuredCandidateCounts.some((count) => count !== candidateCount)) {
    throw new TypeError("generationConfig candidate count aliases conflict");
  }
  const encoded = parseRpcEnvelope(
    encodeRpcNotification(
      "provider.generate-content.snapshot",
      Object.assign(Object.create(null), fields) as ControlObject,
    ),
  );
  if (encoded.kind !== "notification" || !object(encoded.params)) {
    throw new TypeError("GenerateContent request body must be bounded JSON data");
  }
  const result = JSON.stringify(encoded.params);
  if (result === undefined) throw new TypeError("GenerateContent request body must be JSON data");
  return Object.freeze({ body: result, candidateCount });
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

function parsedObject(data: string): ControlObject {
  let parsed: ControlValue;
  try {
    parsed = parseControlFrame(new TextEncoder().encode(`${oneLineJson(data)}\n`)).value;
  } catch {
    protocolError("malformed-event-data");
  }
  if (!isObject(parsed)) protocolError("event-payload-not-object");
  return parsed;
}

function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

function requiredText(value: ControlValue | undefined, reason: string, max = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || hasControl(value)) {
    protocolError(reason);
  }
  return value;
}

function boundedIndex(value: ControlValue | undefined): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= MAX_CANDIDATES
  ) {
    protocolError("invalid-candidate-index");
  }
  return value;
}

function candidateIndex(value: ControlValue | undefined, candidateCount: number): number {
  if (value === undefined) {
    if (candidateCount === 1) return 0;
    protocolError("candidate-index-required");
  }
  const index = boundedIndex(value);
  if (index >= candidateCount) protocolError("candidate-index-out-of-range");
  return index;
}

function candidateTexts(candidate: ControlObject): {
  text: string;
  reflectionText: string;
  thoughtText: string;
} {
  const content = candidate["content"];
  if (!isObject(content) || !Array.isArray(content["parts"])) {
    return { text: "", reflectionText: "", thoughtText: "" };
  }
  let visibleText = "";
  let reflectionText = "";
  let thoughtText = "";
  for (const part of content["parts"]) {
    if (!isObject(part) || typeof part["text"] !== "string") continue;
    reflectionText += part["text"];
    if (part["thought"] === true) thoughtText += part["text"];
    else visibleText += part["text"];
  }
  return { text: visibleText, reflectionText, thoughtText };
}

function validateFunctionCalls(state: StreamState, candidate: ControlObject): void {
  const content = candidate["content"];
  if (content === undefined) return;
  if (!isObject(content)) protocolError("malformed-candidate-content");
  const role = content["role"];
  if (role !== undefined && typeof role !== "string") protocolError("malformed-content-role");
  const parts = content["parts"];
  if (parts === undefined) return;
  if (!Array.isArray(parts)) protocolError("malformed-content-parts");
  for (const value of parts) {
    if (!isObject(value)) protocolError("malformed-content-part");
    if (value["text"] !== undefined) {
      if (typeof value["text"] !== "string") protocolError("malformed-text-part");
      state.textBytes += bytes(value["text"]);
      if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
    }
    const functionCall = value["functionCall"];
    if (functionCall !== undefined) {
      if (!isObject(functionCall)) protocolError("malformed-function-call");
      const name = requiredText(functionCall["name"], "malformed-function-name", 128);
      if (!/^[A-Za-z0-9_-]+$/u.test(name)) protocolError("malformed-function-name");
      if (functionCall["id"] !== undefined) {
        requiredText(functionCall["id"], "malformed-function-id");
      }
      if (functionCall["args"] !== undefined && !isObject(functionCall["args"])) {
        protocolError("malformed-function-arguments");
      }
      if (++state.functionCallCount > MAX_FUNCTION_CALLS) {
        protocolError("function-call-limit-exceeded");
      }
      if (state.onToolInput && functionCall["args"] !== undefined)
        state.onToolInput(JSON.stringify(functionCall["args"]));
    }
  }
}

function updateCandidates(state: StreamState, payload: ControlObject): void {
  const rawCandidates = payload["candidates"];
  if (rawCandidates === undefined) return;
  if (!Array.isArray(rawCandidates) || rawCandidates.length > MAX_CANDIDATES) {
    protocolError("malformed-candidates");
  }
  const seen = new Set<number>();
  for (const raw of rawCandidates) {
    if (!isObject(raw)) protocolError("malformed-candidate");
    const index = candidateIndex(raw["index"], state.candidateCount);
    if (seen.has(index)) protocolError("duplicate-candidate-index");
    seen.add(index);
    const current = state.candidates.get(index);
    if (current?.finishReason !== undefined) protocolError("candidate-after-finish");
    const finishReason = raw["finishReason"];
    const finishMessage = raw["finishMessage"];
    if (finishReason !== undefined) {
      requiredText(finishReason, "malformed-finish-reason");
    }
    if (finishMessage !== undefined) {
      requiredText(finishMessage, "malformed-finish-message", 4096);
    }
    const texts = candidateTexts(raw);
    if (
      reflectsCredential((current?.text ?? "") + texts.text, state.selection.apiKey) ||
      reflectsCredential(
        (current?.reflectionText ?? "") + texts.reflectionText,
        state.selection.apiKey,
      )
    ) {
      protocolError("credential-reflected-in-response");
    }
    validateFunctionCalls(state, raw);
    let candidate = current;
    if (candidate === undefined) {
      if (state.candidates.size >= MAX_CANDIDATES) protocolError("candidate-limit-exceeded");
      candidate = { index, chunks: [], text: "", reflectionText: "", thoughtText: "" };
      state.candidates.set(index, candidate);
    }
    candidate.text += texts.text;
    candidate.reflectionText += texts.reflectionText;
    candidate.thoughtText += texts.thoughtText;
    if (texts.thoughtText !== "" && state.candidateCount === 1 && index === 0)
      state.onReasoning?.(candidate.thoughtText);
    candidate.chunks.push(raw);
    if (typeof finishReason === "string") candidate.finishReason = finishReason;
    if (typeof finishMessage === "string") candidate.finishMessage = finishMessage;
    if (
      state.candidateCount === 1 &&
      index === 0 &&
      !state.projectProgress(candidate.text, typeof finishReason === "string")
    ) {
      protocolError("credential-reflected-in-response");
    }
  }
}

function providerError(value: ControlObject): Extract<GenerateContentError, { kind: "provider" }> {
  const code = value["code"];
  const status = value["status"];
  const message = value["message"];
  return {
    kind: "provider",
    ...(typeof code === "number" && Number.isSafeInteger(code) ? { code } : {}),
    ...(typeof status === "string" ? { status } : {}),
    ...(typeof message === "string" ? { message } : {}),
  };
}

function processEvent(
  state: StreamState,
  event: {
    readonly data: string;
    readonly event?: string | undefined;
    readonly id?: string | undefined;
  },
): Extract<GenerateContentError, { kind: "provider" }> | undefined {
  if (
    bytes(event.data) +
      (event.event === undefined ? 0 : bytes(event.event)) +
      (event.id === undefined ? 0 : bytes(event.id)) >
    MAX_EVENT_BYTES
  ) {
    protocolError("event-limit-exceeded");
  }
  if (
    reflectsCredential(event.data, state.selection.apiKey) ||
    reflectsCredential(event.event, state.selection.apiKey) ||
    reflectsCredential(event.id, state.selection.apiKey)
  ) {
    protocolError("credential-reflected-in-response");
  }
  if (state.events.length >= MAX_EVENTS) protocolError("event-count-limit-exceeded");
  const payload = parsedObject(event.data);
  if (payloadReflectsCredential(payload, state.selection.apiKey)) {
    protocolError("credential-reflected-in-response");
  }
  const raw = freezeTree({
    type: event.event ?? (Object.hasOwn(payload, "error") ? "error" : "generate_content_response"),
    sseEvent: event.event ?? null,
    id: event.id ?? null,
    data: event.data,
    payload,
  });
  const rawUsage = payload["usageMetadata"];
  if (rawUsage !== undefined) {
    if (!isObject(rawUsage)) protocolError("malformed-usage-metadata");
    state.usageMetadata = rawUsage;
  }
  const rawFeedback = payload["promptFeedback"];
  if (rawFeedback !== undefined) {
    if (!isObject(rawFeedback)) protocolError("malformed-prompt-feedback");
    state.promptFeedback = rawFeedback;
    const blockReason = rawFeedback["blockReason"];
    if (blockReason !== undefined) {
      const reason = requiredText(blockReason, "malformed-prompt-block-reason");
      if (reason !== "BLOCK_REASON_UNSPECIFIED") state.promptBlockReason = reason;
    }
  }
  const rawError = payload["error"];
  if (rawError !== undefined) {
    if (!isObject(rawError)) protocolError("malformed-provider-error");
    state.events.push(raw);
    return providerError(rawError);
  }
  updateCandidates(state, payload);
  state.events.push(raw);
  return undefined;
}

function functionCalls(candidate: MutableCandidate): readonly GenerateContentFunctionCall[] {
  const calls: GenerateContentFunctionCall[] = [];
  for (let chunkIndex = 0; chunkIndex < candidate.chunks.length; chunkIndex++) {
    const chunk = candidate.chunks[chunkIndex];
    const content = chunk?.["content"];
    if (!isObject(content) || !Array.isArray(content["parts"])) continue;
    for (let partIndex = 0; partIndex < content["parts"].length; partIndex++) {
      const part = content["parts"][partIndex];
      if (!isObject(part) || !isObject(part["functionCall"])) continue;
      const call = part["functionCall"];
      calls.push(
        Object.freeze({
          chunkIndex,
          partIndex,
          ...(typeof call["id"] === "string" ? { id: call["id"] } : {}),
          name: call["name"] as string,
          ...(isObject(call["args"]) ? { args: call["args"] } : {}),
          part,
        }),
      );
    }
  }
  return Object.freeze(calls);
}

function candidateResults(
  state: StreamState,
  exposeCalls: boolean,
): readonly GenerateContentCandidate[] {
  return Object.freeze(
    [...state.candidates.values()]
      .toSorted((left, right) => left.index - right.index)
      .map((candidate) => {
        return Object.freeze({
          index: candidate.index,
          chunks: Object.freeze([...candidate.chunks]),
          text: candidate.text,
          functionCalls: exposeCalls ? functionCalls(candidate) : Object.freeze([]),
          finishReason: candidate.finishReason ?? null,
          finishMessage: candidate.finishMessage ?? null,
        });
      }),
  );
}

function resultBase(state: StreamState, exposeCalls: boolean): ResultBase {
  return Object.freeze({
    provider: "google-generate-content",
    accountId: state.selection.accountId,
    model: state.selection.model,
    candidates: candidateResults(state, exposeCalls),
    promptFeedback: state.promptFeedback ?? null,
    usageMetadata: state.usageMetadata ?? null,
    events: Object.freeze([...state.events]),
  });
}

function failure(
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "blocked" | "incomplete" | "cancelled",
  error: GenerateContentError,
): GenerateContentResult {
  return Object.freeze({
    ...resultBase(state, false),
    status,
    error: Object.freeze(error),
  }) as GenerateContentResult;
}

const BLOCKING_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
]);

function completedResult(state: StreamState): GenerateContentResult {
  if (state.promptBlockReason !== undefined) {
    return failure(state, "blocked", { kind: "blocked", reason: state.promptBlockReason });
  }
  const candidates = [...state.candidates.values()];
  if (candidates.length === 0) {
    return failure(state, "incomplete", { kind: "incomplete", reason: "candidates-missing" });
  }
  const blocked = candidates.find(
    (candidate) =>
      candidate.finishReason !== undefined && BLOCKING_FINISH_REASONS.has(candidate.finishReason),
  );
  if (blocked?.finishReason) {
    return failure(state, "blocked", { kind: "blocked", reason: blocked.finishReason });
  }
  const unfinished = candidates.find((candidate) => candidate.finishReason === undefined);
  if (unfinished) {
    return failure(state, "incomplete", {
      kind: "incomplete",
      reason: "candidate-finish-reason-missing",
    });
  }
  const maxTokens = candidates.find((candidate) => candidate.finishReason === "MAX_TOKENS");
  if (maxTokens) {
    return failure(state, "incomplete", { kind: "incomplete", reason: "max-tokens" });
  }
  const nonStop = candidates.find((candidate) => candidate.finishReason !== "STOP");
  if (nonStop) {
    return failure(state, "failed", {
      kind: "provider",
      status: nonStop.finishReason ?? "FINISH_REASON_UNSPECIFIED",
    });
  }
  return Object.freeze({ ...resultBase(state, true), status: "completed" });
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function hasCompleteSseFrame(tail: string): boolean {
  let lineEndings = 0;
  for (let index = tail.length - 1; index >= 0;) {
    const code = tail.charCodeAt(index);
    if (code === 0x0a) {
      lineEndings++;
      index -= index > 0 && tail.charCodeAt(index - 1) === 0x0d ? 2 : 1;
    } else if (code === 0x0d) {
      lineEndings++;
      index--;
    } else {
      break;
    }
    if (lineEndings === 2) return true;
  }
  return false;
}

/** Internal Gemini Developer API boundary; it never executes calls, persists, retries, or falls back. */
export async function requestGenerateContent(
  request: GenerateContentRequest,
  fetcher: typeof fetch = fetch,
): Promise<GenerateContentResult> {
  const selection = pinSelection(request.selection);
  const snapshot = serializeGenerateContentRequestBody(request.body, selection.apiKey);
  const signal = request.signal;
  const state: StreamState = {
    selection,
    candidateCount: snapshot.candidateCount,
    projectProgress: createSafeProgress(
      selection.apiKey,
      snapshot.candidateCount === 1 ? request.onProgress : undefined,
    ),
    onReasoning: request.onReasoning,
    onToolInput: request.onToolInput,
    events: [],
    candidates: new Map(),
    textBytes: 0,
    functionCallCount: 0,
  };
  if (signal?.aborted) {
    return failure(state, "cancelled", { kind: "cancelled-before-send" });
  }

  const endpoint = `${ORIGIN}/v1beta/models/${encodeURIComponent(selection.model)}:streamGenerateContent?alt=sse`;
  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-goog-api-key": selection.apiKey,
      },
      body: snapshot.body,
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
  let terminal: GenerateContentResult | undefined;
  let parserError: string | undefined;
  let receivedBytes = 0;
  let streamTail = "";
  let ended = false;
  const parser = createParser({
    maxBufferSize: MAX_EVENT_BYTES,
    onEvent: (event) => {
      if (terminal) protocolError("event-after-terminal-error");
      const error = processEvent(state, event);
      if (error) terminal = failure(state, "failed", error);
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
        let trailing: string;
        try {
          trailing = decoder.decode();
        } catch {
          protocolError("invalid-utf8");
        }
        if (trailing !== "") {
          streamTail = (streamTail + trailing).slice(-4);
          parser.feed(trailing);
        }
        if (parserError) protocolError(parserError);
        // eventsource-parser defers a terminal CR until the next chunk disambiguates CRLF.
        if (streamTail.endsWith("\r")) parser.feed("\n");
        if (parserError) protocolError(parserError);
        if (!hasCompleteSseFrame(streamTail)) {
          return failure(state, "unknown", { kind: "protocol", reason: "truncated-sse-frame" });
        }
        return terminal ?? completedResult(state);
      }
      receivedBytes += next.value.byteLength;
      if (receivedBytes > MAX_STREAM_BYTES) protocolError("stream-limit-exceeded");
      let decoded: string;
      try {
        decoded = decoder.decode(next.value, { stream: true });
      } catch {
        protocolError("invalid-utf8");
      }
      streamTail = (streamTail + decoded).slice(-4);
      parser.feed(decoded);
      if (parserError) protocolError(parserError);
      if (terminal) return terminal;
    }
  } catch (error) {
    if (error instanceof GenerateContentProtocolError) {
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
