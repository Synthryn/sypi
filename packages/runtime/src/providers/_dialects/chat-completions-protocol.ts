import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { MAX_TOOL_CALLS, type CapturedChatCompletionsOptions } from "./chat-completions-request.ts";
import type {
  ChatCompletionsRawEvent,
  MutableToolCall,
  PinnedSelection,
} from "./chat-completions.ts";
import type { SafeProgress } from "../_shared/safe-progress.ts";
import { text } from "../_shared/wire-values.ts";

/** A frame per token at the largest output limits (128k tokens) must fit, with room to spare. */
export const MAX_STREAM_BYTES = 128 * 1_048_576;
export const MAX_EVENTS = 524_288;
export const MAX_TEXT_BYTES = 1_048_576;
export const MAX_ARGUMENT_BYTES = 1_048_576;
export const MAX_COMPLETION_JSON_BYTES = MAX_CONTROL_FRAME_BYTES - 1;

export class ChatCompletionsProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function protocolError(reason: string): never {
  throw new ChatCompletionsProtocolError(reason);
}

export interface StreamState {
  readonly selection: PinnedSelection;
  readonly options: CapturedChatCompletionsOptions;
  readonly projectProgress: SafeProgress;
  readonly onReasoning: ((text: string) => void) | undefined;
  readonly onToolInput: ((text: string) => void) | undefined;
  readonly events: ChatCompletionsRawEvent[];
  readonly textParts: string[];
  readonly reasoningParts: string[];
  readonly calls: Map<number, MutableToolCall>;
  textBytes: number;
  reasoningBytes: number;
  hasReasoning: boolean;
  hasNullReasoning: boolean;
  completionId?: string;
  reportedModel?: string;
  openrouterMetadata?: ControlObject;
  serviceTier?: string | null;
  reasoningDetails?: readonly ControlValue[];
  /** A router's reasoning blocks while their fragments are still arriving. */
  streamedDetails?: Record<string, ControlValue | undefined>[];
  finishReason?: string;
  usage: ControlObject | null;
}

export function partialText(state: StreamState): string {
  return state.textParts.join("");
}

export function requiredText(value: unknown, reason: string, max = 256): string {
  try {
    return text(value, reason, max);
  } catch {
    return protocolError(reason);
  }
}

function boundedIndex(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) >= MAX_TOOL_CALLS
  ) {
    protocolError("invalid-tool-call-index");
  }
  return value as number;
}

export function toolCallIndex(state: StreamState, raw: Record<string, unknown>): number {
  if (raw["index"] !== undefined) return boundedIndex(raw["index"]);
  if (state.options.service !== "mistral") return boundedIndex(undefined);

  const id = raw["id"];
  const checkedId = requiredText(id, "malformed-tool-call-id");
  for (const call of state.calls.values()) {
    if (call.id === checkedId) return call.index;
  }
  return boundedIndex(state.calls.size);
}

export function hasUnsupportedFields(
  value: Record<string, unknown>,
  supported: readonly string[],
): boolean {
  return Reflect.ownKeys(value).some((key) => typeof key !== "string" || !supported.includes(key));
}
