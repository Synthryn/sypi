import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import type {
  BedrockConverseError,
  BedrockConverseRawEvent,
  BedrockConverseResult,
  BedrockConverseToolCall,
  ResultBase,
  StreamState,
} from "./converse.ts";
import {
  BedrockProtocolError,
  MAX_CONTENT_BLOCKS,
  MAX_TEXT_BYTES,
  MAX_TOOL_INPUT_BYTES,
  asString,
  boundedIndex,
  bytes,
  freezeTree,
  isObject,
  parseJsonObject,
  payloadObject,
  protocolError,
  requiredText,
} from "./converse-protocol.ts";

export function payloadReflectsCredential(value: ControlValue, apiKey: string): boolean {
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

export function failure(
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

export function success(state: StreamState): BedrockConverseResult {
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
    content.push(native);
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

export function failOnCredential(state: StreamState, value: ControlValue | undefined): void {
  if (value !== undefined && payloadReflectsCredential(value, state.selection.apiKey)) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
}

export function applyEvent(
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
          state.onToolInput?.(toolUse["input"]);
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
