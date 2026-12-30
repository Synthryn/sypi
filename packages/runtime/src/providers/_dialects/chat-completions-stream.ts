import { isDeepStrictEqual } from "node:util";
import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import {
  createPacedProgress,
  reflectsSelectedCredential,
  type SafeProgress,
} from "../_shared/safe-progress.ts";
import {
  reasoningFieldsFor,
  MAX_TOOL_CALLS,
  type CerebrasChatCompletionsSettings,
  type ChatCompletionsService,
} from "./chat-completions-request.ts";
import { supportedOpenRouterReasoningDetails } from "./chat-completions-body.ts";
import {
  cerebrasDefaultReasoning,
  moonshotReasoningRequired,
  moonshotThinkingEnabled,
} from "./chat-completions-models.ts";
import { isAlibabaService } from "./simple-services.ts";
import {
  MAX_ARGUMENT_BYTES,
  MAX_EVENTS,
  MAX_TEXT_BYTES,
  type StreamState,
  hasUnsupportedFields,
  partialText,
  protocolError,
  requiredText,
  toolCallIndex,
} from "./chat-completions-protocol.ts";
import type {
  ChatCompletionsError,
  ChatCompletionsRawEvent,
  ChatCompletionsResult,
  ChatCompletionsToolCall,
  PinnedSelection,
} from "./chat-completions.ts";
import { base, failure, providerError } from "./chat-completions-results.ts";
import { object, isObject, bytes, freezeTree } from "../_shared/wire-values.ts";

function cerebrasReasoningExpected(
  model: string,
  settings: CerebrasChatCompletionsSettings,
): boolean | undefined {
  return settings.reasoningEffort === undefined
    ? cerebrasDefaultReasoning(model)
    : settings.reasoningEffort !== "none";
}

/** Delta fields read as reasoning. A router and a custom endpoint send fields that are not replayed. */
function streamedReasoningFields(service: ChatCompletionsService): readonly string[] {
  if (service === "openrouter") return ["reasoning"];
  if (service === "local") return ["reasoning", "reasoning_content"];
  return reasoningFieldsFor(service);
}

/** Some gateways repeat the last choice beside the usage; nothing new may follow the finish. */
function repeatsFinish(state: StreamState, value: ControlValue | undefined): boolean {
  if (state.options.service !== "local" && state.options.service !== "openrouter") return false;
  const choice = object(value);
  if (!choice || choice["index"] !== 0 || choice["finish_reason"] !== state.finishReason)
    return false;
  return Object.entries(object(choice["delta"]) ?? {}).every(
    ([key, item]) => key === "role" || item === "" || item === null,
  );
}

/** A block arrives in fragments that share its type and index; their text is joined. A new id, or a second
 *  piece of encrypted data, starts another block. */
function appendReasoningDetails(state: StreamState, value: unknown): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) protocolError("unsupported-reasoning-details");
  const blocks = (state.streamedDetails ??= []);
  for (const fragment of value) {
    if (!isObject(fragment)) protocolError("unsupported-reasoning-details");
    state.reasoningBytes += bytes(JSON.stringify(fragment));
    if (state.reasoningBytes > MAX_TEXT_BYTES) protocolError("reasoning-content-limit-exceeded");
    const last = blocks.at(-1);
    const { id } = fragment;
    if (
      !last ||
      last["type"] !== fragment["type"] ||
      last["index"] !== fragment["index"] ||
      (typeof id === "string" && typeof last["id"] === "string" && id !== last["id"]) ||
      (typeof fragment["data"] === "string" && typeof last["data"] === "string")
    ) {
      blocks.push({ ...fragment });
      continue;
    }
    for (const [key, item] of Object.entries(fragment)) {
      const held = last[key];
      if (item === null) continue;
      if (key === "text" || key === "summary" || key === "data") {
        if (
          typeof item !== "string" ||
          (held !== undefined && held !== null && typeof held !== "string")
        )
          protocolError("unsupported-reasoning-details");
        last[key] = (held ?? "") + item;
      } else last[key] = item;
    }
  }
}

export function appendReasoningDelta(state: StreamState, value: unknown): void {
  if (value === undefined) return;
  if (value === null) {
    if (state.options.service === "groq") state.hasNullReasoning = true;
    else if (state.options.service === "moonshot" || state.options.service === "stepfun") {
      protocolError("malformed-reasoning-content");
    }
    return;
  }
  if (
    streamedReasoningFields(state.options.service).length === 0 ||
    (state.options.service === "deepseek" && !state.options.thinking.enabled) ||
    (isAlibabaService(state.options.service) &&
      "thinking" in state.options &&
      !(state.options.thinking?.enabled ?? true)) ||
    (state.options.service === "moonshot" &&
      !moonshotThinkingEnabled(state.selection.model, state.options.moonshot)) ||
    (state.options.service === "cerebras" &&
      cerebrasReasoningExpected(state.selection.model, state.options.cerebras) === false) ||
    (state.options.service === "groq" &&
      (state.options.groq.reasoningFormat === "hidden" ||
        state.options.groq.includeReasoning === false))
  ) {
    protocolError("unexpected-reasoning-content");
  }
  if (typeof value !== "string") protocolError("malformed-reasoning-content");
  state.reasoningBytes += bytes(value);
  if (state.reasoningBytes > MAX_TEXT_BYTES) protocolError("reasoning-content-limit-exceeded");
  state.reasoningParts.push(value);
  state.hasReasoning = true;
  if (!state.projectReasoning(() => state.reasoningParts.join(""), false, state.reasoningBytes))
    protocolError("credential-reflected-in-response");
}

/** Reasoning is shown as it comes, checked first; the end of the reply checks all of it again. */
export function reasoningProgress(
  apiKey: string,
  onReasoning?: (text: string) => void,
): SafeProgress {
  return createPacedProgress((text) => {
    if (apiKey !== "" && reflectsSelectedCredential(text, apiKey)) return false;
    onReasoning?.(text);
    return true;
  });
}

function validateStepFunUsage(
  value: ControlObject,
  previous: ControlObject | null | undefined,
): void {
  const counts = ["prompt_tokens", "completion_tokens", "total_tokens"] as const;
  const keys = [...counts, "cached_tokens"];
  if (Object.keys(value).some((key) => !keys.includes(key))) protocolError("malformed-usage");
  for (const key of keys) {
    const count = value[key];
    if (key === "cached_tokens" && count === undefined) {
      if (previous?.[key] !== undefined) protocolError("usage-mismatch");
      continue;
    }
    if (!Number.isSafeInteger(count) || typeof count !== "number" || count < 0) {
      protocolError("malformed-usage");
    }
    const prior = previous?.[key];
    if (typeof prior === "number" && count < prior) protocolError("usage-mismatch");
  }
  if (
    (value["prompt_tokens"] as number) + (value["completion_tokens"] as number) !==
      value["total_tokens"] ||
    (typeof value["cached_tokens"] === "number" &&
      value["cached_tokens"] > (value["prompt_tokens"] as number))
  )
    protocolError("malformed-usage");
}

export function updateUsage(
  state: StreamState,
  ...values: readonly (ControlValue | undefined)[]
): void {
  let usage: ControlObject | undefined;
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (!isObject(value)) protocolError("malformed-usage");
    if (state.options.service === "stepfun") {
      validateStepFunUsage(value, usage ?? state.usage);
      usage = value;
      continue;
    }
    if (
      (usage !== undefined && !isDeepStrictEqual(usage, value)) ||
      (state.usage !== null && !isDeepStrictEqual(state.usage, value))
    ) {
      protocolError("usage-mismatch");
    }
    usage = value;
  }
  if (usage !== undefined) state.usage = freezeTree(usage);
}

export function appendToolDelta(
  state: StreamState,
  raw: ControlValue,
  indexesInDelta: Set<number>,
): void {
  if (!isObject(raw)) protocolError("malformed-tool-call-delta");
  const index = toolCallIndex(state, raw);
  if (state.options.service === "mistral") {
    if (indexesInDelta.has(index)) protocolError("duplicate-tool-call-index");
    indexesInDelta.add(index);
  }
  const continuation = state.calls.has(index);
  const acceptsNullContinuationMetadata =
    continuation &&
    (state.options.service === "deepinfra" ||
      state.options.service === "openai" ||
      state.options.service === "local");
  // Some custom endpoints repeat these fields empty in later pieces.
  const emptyMeansAbsent = continuation && state.options.service === "local";
  let call = state.calls.get(index);
  if (!call) {
    if (state.calls.size >= MAX_TOOL_CALLS) protocolError("tool-call-count-limit-exceeded");
    call = { index, nameParts: [], argumentParts: [], nameBytes: 0, argumentBytes: 0 };
    state.calls.set(index, call);
  }

  const id = raw["id"];
  if (
    id !== undefined &&
    !(emptyMeansAbsent && id === "") &&
    !((state.options.service === "cerebras" || acceptsNullContinuationMetadata) && id === null)
  ) {
    const checkedId = requiredText(id, "malformed-tool-call-id");
    if (call.id !== undefined && call.id !== checkedId) protocolError("tool-call-id-mismatch");
    call.id = checkedId;
  }
  if (
    raw["type"] !== undefined &&
    !(acceptsNullContinuationMetadata && raw["type"] === null) &&
    !(emptyMeansAbsent && raw["type"] === "") &&
    raw["type"] !== "function"
  ) {
    protocolError("unsupported-tool-call-type");
  }
  if (hasUnsupportedFields(raw, ["index", "id", "type", "function"])) {
    protocolError("unsupported-tool-call-field");
  }
  if (raw["function"] === undefined) return;
  const fn = object(raw["function"]);
  if (!fn) protocolError("malformed-function-delta");
  if (hasUnsupportedFields(fn, ["name", "arguments"])) {
    protocolError("unsupported-function-delta-field");
  }
  const name = fn["name"];
  if (
    name !== undefined &&
    !((state.options.service === "cerebras" || acceptsNullContinuationMetadata) && name === null)
  ) {
    if (typeof name !== "string") protocolError("malformed-tool-name-delta");
    call.nameBytes += bytes(name);
    if (call.nameBytes > 256) protocolError("tool-name-limit-exceeded");
    call.nameParts.push(name);
  }
  const args = fn["arguments"];
  if (args !== undefined && !(state.options.service === "cerebras" && args === null)) {
    if (typeof args !== "string") protocolError("malformed-tool-arguments-delta");
    call.argumentBytes += bytes(args);
    if (call.argumentBytes > MAX_ARGUMENT_BYTES) protocolError("tool-arguments-limit-exceeded");
    call.argumentParts.push(args);
    state.onToolInput?.(args);
  }
}

export function reflectsCompletedCredential(value: unknown, credential: string): boolean {
  if (credential === "") return false;
  if (typeof value === "string") return reflectsSelectedCredential(value, credential);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      reflectsSelectedCredential(key, credential) || reflectsCompletedCredential(child, credential),
  );
}

function finalizedCalls(state: StreamState): readonly ChatCompletionsToolCall[] {
  const indexes = [...state.calls.keys()].toSorted((left, right) => left - right);
  if (indexes.some((index, position) => index !== position)) protocolError("tool-call-index-gap");
  const ids = new Set<string>();
  return Object.freeze(
    indexes.map((index) => {
      const call = state.calls.get(index);
      const callId = call?.id;
      const name = call?.nameParts.join("");
      const args = call?.argumentParts.join("");
      if (!call || !callId || !name || args === undefined || ids.has(callId)) {
        protocolError("incomplete-tool-call");
      }
      requiredText(name, "malformed-tool-name");
      let parsed: ControlValue | undefined;
      try {
        parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
      } catch {
        // Answered below: the model gets the call back as not run.
      }
      if (reflectsCompletedCredential(parsed ?? args, state.selection.apiKey))
        protocolError("credential-reflected-in-response");
      ids.add(callId);
      if (!isObject(parsed)) {
        // Broken text cannot be shown free of an encoded credential, so neither it nor its events are kept.
        state.events.length = 0;
        return Object.freeze({
          itemId: callId,
          callId,
          name,
          arguments: "{}",
          unreadable: true as const,
        });
      }
      return Object.freeze({ itemId: callId, callId, name, arguments: args });
    }),
  );
}

/** DeepSeek ends a reply with this reason when its capacity ran out mid-stream; a new request may succeed. */
export const INSUFFICIENT_RESOURCE_FINISH = "insufficient_system_resource";

export function finish(state: StreamState): ChatCompletionsResult {
  const reason = state.finishReason;
  if (reason === undefined) protocolError("missing-finish-reason");
  if (
    reason === "length" ||
    reason === "content_filter" ||
    reason === INSUFFICIENT_RESOURCE_FINISH
  ) {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason,
    });
  }
  if (reason !== "stop" && reason !== "tool_calls") {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason: "unsupported-finish-reason",
    });
  }
  const calls = finalizedCalls(state);
  if (state.streamedDetails !== undefined) {
    // A block the next request could not carry is dropped, never the reply; positions are renumbered.
    const blocks = state.streamedDetails
      .filter((block) => supportedOpenRouterReasoningDetails([{ ...block, index: 0 }]))
      .map((block, index) => (Object.hasOwn(block, "index") ? { ...block, index } : block));
    if (blocks.length > 0) state.reasoningDetails = freezeTree(blocks);
  }
  if ((reason === "tool_calls") !== calls.length > 0) {
    protocolError("finish-reason-tool-call-mismatch");
  }
  const reasoningExpected =
    state.options.service === "deepseek"
      ? state.options.thinking.enabled
      : state.options.service === "moonshot"
        ? moonshotReasoningRequired(state.selection.model, state.options.moonshot)
        : state.options.service === "cerebras"
          ? cerebrasReasoningExpected(state.selection.model, state.options.cerebras) === true
          : false;
  if (reasoningExpected && !state.hasReasoning) {
    return failure(state.selection, state, "incomplete", {
      kind: "provider-incomplete",
      reason: "missing-reasoning-content",
    });
  }
  const result = base(state.selection, state, calls);
  if (reflectsCompletedCredential(result, state.selection.apiKey))
    protocolError("credential-reflected-in-response");
  if (!state.projectProgress(result.text, true)) protocolError("credential-reflected-in-response");
  return Object.freeze({ ...result, status: "completed" });
}

function recordRouterFields(state: StreamState, chunk: ControlObject): void {
  const model = chunk["model"];
  if (typeof model === "string" && model !== "") state.reportedModel = model;
  const tier = chunk["service_tier"];
  if (tier === null || (typeof tier === "string" && tier.length <= 256)) state.serviceTier = tier;
  const metadata = chunk["openrouter_metadata"];
  if (isObject(metadata)) state.openrouterMetadata = freezeTree(metadata);
}

/** Proxies and local servers send `null` for fields they do not use; it means absent. */
function withoutNulls(value: ControlObject): ControlObject {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null));
}

export function processEvent(
  state: StreamState,
  event: ChatCompletionsRawEvent,
): ChatCompletionsResult | undefined {
  if (
    state.options.service === "stepfun" &&
    reflectsCompletedCredential(event, state.selection.apiKey)
  ) {
    protocolError("credential-reflected-in-response");
  }
  state.events.push(freezeTree(event));
  if (event.payload === null) return finish(state);
  const local = state.options.service === "local";
  const chunk = local ? withoutNulls(event.payload) : event.payload;
  if (
    state.options.service === "mistral" &&
    hasUnsupportedFields(chunk, ["id", "object", "created", "model", "choices", "usage", "error"])
  ) {
    protocolError("unsupported-mistral-chunk-field");
  }
  if (chunk["error"] !== undefined) {
    return failure(state.selection, state, "failed", providerError(chunk["error"]));
  }
  if (
    state.options.service === "together" &&
    (Object.hasOwn(chunk, "reasoning") || Object.hasOwn(chunk, "reasoning_content"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    state.options.service === "nvidia" &&
    Object.keys(chunk).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  let groqMetadata: ControlObject | undefined;
  if (state.options.service === "groq") {
    const rawGroqMetadata = chunk["x_groq"];
    if (rawGroqMetadata !== undefined) {
      if (!isObject(rawGroqMetadata)) protocolError("malformed-groq-metadata");
      groqMetadata = rawGroqMetadata;
      const error = groqMetadata["error"];
      if (error !== undefined && error !== null) {
        if (typeof error !== "string") protocolError("malformed-groq-stream-error");
        protocolError("groq-stream-stopped-early");
      }
    }
  }
  // A custom endpoint may leave the object name and the completion id empty or out.
  const unnamed = (value: unknown) => local && (value === undefined || value === "");
  if (chunk["object"] !== "chat.completion.chunk" && !unnamed(chunk["object"]))
    protocolError("unexpected-chunk-object");
  if (!unnamed(chunk["id"])) {
    const id = requiredText(chunk["id"], "malformed-completion-id");
    if (state.completionId !== undefined && state.completionId !== id) {
      protocolError("completion-id-mismatch");
    }
    state.completionId = id;
  }
  if (state.options.service === "openrouter") recordRouterFields(state, chunk);
  updateUsage(state, chunk["usage"], groqMetadata?.["usage"]);
  const rawChoices = chunk["choices"];
  if (local && (rawChoices === undefined || (Array.isArray(rawChoices) && rawChoices.length === 0)))
    return undefined;
  if (state.options.service === "cerebras" && (rawChoices === undefined || rawChoices === null)) {
    if (state.finishReason === undefined) protocolError("empty-choices-before-finish");
    return undefined;
  }
  if (!Array.isArray(rawChoices)) protocolError("malformed-choices");
  const choices = rawChoices;
  if (choices.length === 0) {
    if (state.finishReason === undefined) protocolError("empty-choices-before-finish");
    return undefined;
  }
  if (choices.length !== 1) protocolError("unsupported-choice-count");
  if (state.finishReason !== undefined) {
    if (repeatsFinish(state, choices[0])) return undefined;
    protocolError("choice-after-finish");
  }
  const choice = object(choices[0]);
  if (!choice || choice["index"] !== 0) protocolError("unsupported-choice-index");
  if (
    state.options.service === "mistral" &&
    hasUnsupportedFields(choice, ["index", "delta", "finish_reason", "logprobs"])
  ) {
    protocolError("unsupported-choice-field");
  }
  if (
    state.options.service === "together" &&
    (Object.hasOwn(choice, "reasoning") || Object.hasOwn(choice, "reasoning_content"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    state.options.service === "nvidia" &&
    Object.keys(choice).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  const logprobs = choice["logprobs"];
  if (
    logprobs !== undefined &&
    logprobs !== null &&
    !(local && isObject(logprobs) && Object.values(logprobs).every((item) => item === null))
  ) {
    protocolError("unsupported-logprobs");
  }
  const reason = choice["finish_reason"];
  const rawDelta = choice["delta"];
  const rawFields = object(rawDelta);
  const delta = local && rawFields ? withoutNulls(rawFields as ControlObject) : rawFields;
  const terminalWithoutDelta =
    (local || state.options.service === "cerebras") &&
    (rawDelta === undefined || rawDelta === null) &&
    typeof reason === "string";
  if (!delta && !terminalWithoutDelta) protocolError("malformed-choice-delta");
  const acceptedDelta = delta ?? {};
  if (
    state.options.service === "nvidia" &&
    Object.keys(acceptedDelta).some((key) => key.startsWith("reasoning"))
  ) {
    protocolError("unsupported-reasoning-field");
  }
  if (
    !local &&
    Reflect.ownKeys(acceptedDelta).some(
      (key) =>
        key !== "role" &&
        key !== "content" &&
        key !== "tool_calls" &&
        !(
          typeof key === "string" && streamedReasoningFields(state.options.service).includes(key)
        ) &&
        !(key === "reasoning_details" && state.options.service === "openrouter") &&
        !(state.options.service === "openrouter" && (key === "refusal" || key === "annotations")) &&
        !(
          state.options.service === "mistral" &&
          typeof key === "string" &&
          (key === "tool_call_id" || key === "index" || key === "metadata") &&
          acceptedDelta[key] === null
        ),
    )
  ) {
    protocolError("unsupported-choice-delta-field");
  }
  if (
    acceptedDelta["role"] !== undefined &&
    !(
      (state.options.service === "cerebras" || state.options.service === "mistral") &&
      acceptedDelta["role"] === null
    ) &&
    !((local || state.options.service === "stepfun") && acceptedDelta["role"] === "") &&
    acceptedDelta["role"] !== "assistant"
  ) {
    protocolError("unexpected-message-role");
  }
  const content = acceptedDelta["content"];
  if (content !== undefined && content !== null) {
    if (typeof content !== "string") protocolError("unsupported-message-content");
    state.textBytes += bytes(content);
    if (state.textBytes > MAX_TEXT_BYTES) protocolError("text-limit-exceeded");
    // The thinking is over: its last words must not wait for the end of the reply.
    state.projectReasoning.flush?.();
    state.textParts.push(content);
    if (!state.projectProgress(() => partialText(state), false, state.textBytes))
      protocolError("credential-reflected-in-response");
  }
  if (state.options.service === "moonshot" && content === null) {
    protocolError("unsupported-message-content");
  }
  const reasoningFields = streamedReasoningFields(state.options.service);
  if (state.options.service === "local") {
    // Gateways that send both names send the same text twice.
    appendReasoningDelta(
      state,
      reasoningFields.map((field) => delta?.[field]).find((item) => item),
    );
  } else {
    for (const field of reasoningFields) appendReasoningDelta(state, acceptedDelta[field]);
  }
  if (state.options.service === "openrouter") {
    if (acceptedDelta["refusal"] !== undefined && acceptedDelta["refusal"] !== null)
      protocolError("unsupported-completion-message");
    appendReasoningDetails(state, delta?.["reasoning_details"]);
  }
  const toolCalls = acceptedDelta["tool_calls"];
  if (
    toolCalls !== undefined &&
    !(
      (state.options.service === "cerebras" || state.options.service === "mistral") &&
      toolCalls === null
    )
  ) {
    if (!Array.isArray(toolCalls) || toolCalls.length > MAX_TOOL_CALLS) {
      protocolError("malformed-tool-call-deltas");
    }
    const indexesInDelta = new Set<number>();
    for (const toolCall of toolCalls) appendToolDelta(state, toolCall, indexesInDelta);
  }
  if (
    reason !== undefined &&
    reason !== null &&
    !(state.options.service === "stepfun" && reason === "")
  ) {
    if (typeof reason !== "string") protocolError("malformed-finish-reason");
    state.finishReason = reason;
  }
  if (reflectsCompletedCredential(event, state.selection.apiKey))
    protocolError("credential-reflected-in-response");
  return undefined;
}

interface SseParserOptions {
  readonly onEvent: (event: ChatCompletionsRawEvent) => boolean;
}

export class SseParser {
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
        if (this.#line.length > MAX_CONTROL_FRAME_BYTES) protocolError("event-limit-exceeded");
      }
    }
  }

  finish(): void {
    if (this.#pendingCR) {
      this.#pendingCR = false;
      this.#processLine("\r");
    }
    this.#line = "";
    this.#reset();
  }

  #processLine(delimiter: string): void {
    const line = this.#line;
    this.#line = "";
    this.#frame += line + delimiter;
    this.#frameBytes += bytes(line + delimiter);
    if (this.#frameBytes > MAX_CONTROL_FRAME_BYTES) protocolError("event-limit-exceeded");
    if (line === "") {
      this.#dispatch();
      return;
    }
    if (line.startsWith(":")) return;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.#data.push(value);
    else if (field === "event") this.#event = value || null;
    else if (field === "id" && !value.includes("\0")) this.#id = value;
  }

  #dispatch(): void {
    if (this.#data.length === 0) {
      this.#reset();
      return;
    }
    if (++this.#frames > MAX_EVENTS) protocolError("event-count-limit-exceeded");
    const data = this.#data.join("\n");
    let payload: ControlObject | null;
    let type: string;
    if (data === "[DONE]") {
      payload = null;
      type = "done";
    } else {
      let parsed: ControlValue;
      try {
        parsed = parseControlFrame(new TextEncoder().encode(`${data}\n`)).value;
      } catch {
        protocolError("malformed-event-json");
      }
      if (!isObject(parsed)) protocolError("event-payload-not-object");
      payload = parsed;
      type = typeof parsed["object"] === "string" ? parsed["object"] : "chunk";
    }
    const event = freezeTree({
      type,
      sseEvent: this.#event,
      id: this.#id,
      data,
      raw: this.#frame,
      payload,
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

export function failureBase(
  selection: PinnedSelection,
  state: StreamState,
  status: "unknown" | "rejected" | "failed" | "incomplete" | "cancelled",
  error: ChatCompletionsError,
): ChatCompletionsResult {
  return failure(selection, state, status, error);
}

export function localStreamProgress(onProgress?: (text: string) => void): SafeProgress {
  let published = "";
  return createPacedProgress((progressText) => {
    if (progressText.length <= published.length) return true;
    published = progressText;
    try {
      onProgress?.(progressText);
    } catch {
      // A presentation failure does not change the local provider outcome.
    }
    return true;
  });
}
