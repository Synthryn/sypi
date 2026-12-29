import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential, type SafeProgress } from "../_shared/safe-progress.ts";
import {
  freezeTree,
  isObject,
  payloadReflectsCredential,
  bytes,
  asText,
} from "../_shared/wire-values.ts";
import { validateMetaItems } from "./responses-request.ts";
import type {
  ItemIdentity,
  MutableToolCall,
  PinnedSelection,
  ResponsesError,
  ResponsesRawEvent,
  ResponsesResult,
  ResponsesToolCall,
  ResultBase,
} from "./responses.ts";
import {
  MAX_ARGUMENT_BYTES,
  MAX_EVENTS,
  MAX_EVENT_BYTES,
  MAX_OUTPUT_ITEMS,
  MAX_TEXT_BYTES,
  identity,
  protocolError,
  requiredText,
} from "./responses-protocol.ts";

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

function sameIdentity(left: ItemIdentity, right: ItemIdentity): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.callId === right.callId &&
    left.name === right.name
  );
}

export interface StreamState {
  readonly selection: PinnedSelection;
  readonly projectProgress: SafeProgress;
  readonly onReasoning: ((text: string) => void) | undefined;
  readonly onToolInput: ((text: string) => void) | undefined;
  /** Reasoning text so far per output item and summary or content part. */
  readonly reasoning: Map<string, { readonly text: string; readonly bytes: number }>;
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
      if (!isObject(parsed) || payloadReflectsCredential(parsed, apiKey)) return false;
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
  readonly unreadable: ReadonlySet<number>;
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
      validateMetaItems(output, { output: true, requireCallResults: false });
    } catch {
      protocolError("malformed-meta-output");
    }
  }
  const calls: ResponsesToolCall[] = [];
  const unreadable = new Set<number>();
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
    let parsed: ControlValue | undefined;
    try {
      parsed = parseControlFrame(new TextEncoder().encode(`${args}\n`)).value;
    } catch {
      // Answered below: the model gets the call back as not run.
    }
    if (
      reflectsSelectedCredential(args, state.selection.apiKey) ||
      (parsed !== undefined && payloadReflectsCredential(parsed, state.selection.apiKey))
    ) {
      refuseCredential(state);
    }
    const readable = isObject(parsed);
    if (!readable) unreadable.add(index);
    calls.push(
      Object.freeze({
        itemId: actual.id,
        callId: actual.callId as string,
        name: actual.name as string,
        arguments: readable ? args : "{}",
        ...(readable ? {} : { unreadable: true as const }),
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
    unreadable,
  };
}

/**
 * Broken argument text cannot be shown free of an encoded credential: its events are dropped, and the
 * completion the next request is built from carries an empty object in its place.
 */
function dropUnreadable(
  state: StreamState,
  raw: ResponsesRawEvent,
  unreadable: ReadonlySet<number>,
): ResponsesRawEvent {
  if (unreadable.size === 0) return raw;
  const kept = state.events.filter((event) => {
    const index = event.payload["output_index"];
    return typeof index !== "number" || !unreadable.has(index);
  });
  state.events.splice(0, state.events.length, ...kept);
  const response = raw.payload["response"] as ControlObject;
  const output = (response["output"] as readonly ControlValue[]).map((item, index) =>
    unreadable.has(index) ? { ...(item as ControlObject), arguments: "{}" } : item,
  );
  const payload: ControlObject = { ...raw.payload, response: { ...response, output } };
  const data = JSON.stringify(payload);
  return { ...raw, payload, data, raw: `data: ${data}\n\n` };
}

export function processEvent(
  state: StreamState,
  raw: ResponsesRawEvent,
): ResponsesResult | undefined {
  const value = raw.payload;
  const completedResponse = value["response"];
  if (value["type"] === "response.completed" && isObject(completedResponse)) {
    state.refusedUsage = refusedUsage(completedResponse["usage"]);
  }
  if (
    payloadReflectsCredential(value, state.selection.apiKey) ||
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
    state.onToolInput?.(delta);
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
    if (!state.projectProgress(() => partialText(state), false, state.textBytes)) {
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
  } else if (
    type === "response.reasoning_summary_text.delta" ||
    type === "response.reasoning_text.delta"
  ) {
    const delta = value["delta"];
    if (typeof delta === "string" && state.onReasoning) {
      const key = JSON.stringify([
        type,
        value["output_index"],
        value["summary_index"],
        value["content_index"],
      ]);
      const held = state.reasoning.get(key);
      // Counted by the delta: measuring the whole text each time grows with its square.
      const size = (held?.bytes ?? 0) + bytes(delta);
      if (size <= MAX_TEXT_BYTES) {
        const text = (held?.text ?? "") + delta;
        state.reasoning.set(key, { text, bytes: size });
        state.onReasoning(text);
      }
    }
  } else if (type === "response.completed") {
    const completed = validateCompletion(state, value);
    if (!state.projectProgress(completed.text, true)) {
      refuseCredential(state);
    }
    retainEvent(state, dropUnreadable(state, raw, completed.unreadable));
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
    let parsed: ReturnType<typeof parseControlFrame>["value"];
    try {
      parsed = parseControlFrame(new TextEncoder().encode(`${data}\n`)).value;
    } catch {
      protocolError("invalid-json");
    }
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

export function failureBase(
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
          return isObject(parsed) && !payloadReflectsCredential(parsed, selection.apiKey);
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
