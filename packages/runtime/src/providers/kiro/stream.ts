/**
 * Kiro response handling: AWS event-stream frames become normalized stream events, and every
 * failure (HTTP status, in-stream exception frame, truncated body) becomes a classified KiroError.
 */
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { EventStreamDecoder, type EventFrame } from "./eventstream.ts";
import {
  KiroError,
  kiroErrorKind,
  kiroHeaders,
  kiroResponseError,
  kiroRuntimeUrl,
} from "./endpoint.ts";
import type { KiroGenerateRequest } from "./request.ts";

export interface KiroUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Share of the context window in use (0-100), when reported. */
  readonly contextPercent?: number;
  /** Credits metered for the response, when reported. */
  readonly credits?: number;
}

export type KiroStreamEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly text: string; readonly signature?: string }
  | { readonly type: "tool-call-start"; readonly id: string; readonly name: string }
  | { readonly type: "tool-call-delta"; readonly id: string; readonly delta: string }
  | {
      readonly type: "tool-call";
      readonly id: string;
      readonly name: string;
      readonly arguments: Record<string, unknown>;
    }
  | {
      readonly type: "done";
      readonly finish: "complete" | "tool-calls" | "limit";
      readonly usage: KiroUsage | null;
      readonly responseId?: string;
    };

/** In-stream exception types and the HTTP status each stands for (exceptions ride a 200). */
const EXCEPTION_STATUS: Readonly<Record<string, number>> = {
  accessdeniedexception: 403,
  internalserverexception: 500,
  internalservererror: 500,
  modeltimeoutexception: 408,
  serviceunavailableexception: 503,
  throttlingerror: 429,
  throttlingexception: 429,
};
const CAPACITY = "INSUFFICIENT_MODEL_CAPACITY";
const DECODER = new TextDecoder("utf-8", { fatal: true });

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;
const count = (value: unknown): number => (typeof value === "number" && value >= 0 ? value : 0);

function parsePayload(bytes: Uint8Array): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(DECODER.decode(bytes));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** An `exception`/`error` frame: the shape is in its headers, the payload adds detail. */
function frameError(frame: EventFrame): KiroError {
  const payload = parsePayload(frame.payload) ?? {};
  const code =
    frame.headers[":exception-type"] ??
    frame.headers[":error-code"] ??
    str(payload["code"] ?? payload["__type"]) ??
    "KIRO_EVENTSTREAM_ERROR";
  const detail = str(payload["message"]) ?? frame.headers[":error-message"];
  const status =
    EXCEPTION_STATUS[code.toLowerCase()] ?? (payload["reason"] === CAPACITY ? 429 : undefined);
  const message = `${code}${detail ? `: ${detail}` : ""}`;
  return new KiroError(
    status === undefined ? "stream" : kiroErrorKind(status, code),
    message,
    status,
    code,
  );
}

interface PendingTool {
  name: string;
  fragments: string;
  snapshot?: Record<string, unknown>;
  done: boolean;
}

/**
 * Feed response bytes in any chunking; iterate normalized events. A turn that ends without
 * visible output, inside a frame, or after a content filter is an error, never a silent empty
 * completion.
 */
export async function* kiroStreamEvents(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<KiroStreamEvent> {
  const decoder = new EventStreamDecoder();
  const tools = new Map<string, PendingTool>();
  let visible = false;
  let stopReason: string | undefined;
  let refusal: Record<string, unknown> | undefined;
  let tokenUsage: Record<string, unknown> | undefined;
  let contextPercent: number | undefined;
  let credits: number | undefined;
  let responseId: string | undefined;
  let emittedTools = 0;

  function* finishTool(id: string, tool: PendingTool): Generator<KiroStreamEvent> {
    let args = tool.snapshot;
    if (!args) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(tool.fragments.trim() || "{}");
      } catch {
        // Falls through to the malformed-input error below.
      }
      if (!isRecord(parsed)) {
        throw new KiroError("stream", `Kiro tool ${id} completed with malformed JSON input`);
      }
      args = parsed;
    }
    tool.done = true;
    emittedTools++;
    yield { type: "tool-call", id, name: tool.name, arguments: args };
  }

  function* handle(type: string, event: Record<string, unknown>): Generator<KiroStreamEvent> {
    switch (type) {
      case "initial-response":
      case "metadataEvent":
        responseId = str(event["requestId"]) ?? responseId;
        stopReason = str(event["stopReason"]) ?? stopReason;
        if (isRecord(event["stopDetails"]) && isRecord(event["stopDetails"]["refusal"])) {
          refusal = event["stopDetails"]["refusal"];
        }
        if (isRecord(event["tokenUsage"])) tokenUsage = event["tokenUsage"];
        return;
      case "reasoningContentEvent": {
        const text = str(event["text"]);
        if (!text) return;
        visible = true;
        const signature = str(event["signature"]);
        yield { type: "thinking", text, ...(signature ? { signature } : {}) };
        return;
      }
      case "assistantResponseEvent": {
        if (typeof event["content"] !== "string") {
          throw new KiroError("stream", "Kiro assistant event has no content");
        }
        if (!event["content"]) return;
        visible = true;
        yield { type: "text", text: event["content"] };
        return;
      }
      case "toolUseEvent": {
        const id = str(event["toolUseId"]);
        if (!id) throw new KiroError("stream", "Kiro tool event has no toolUseId");
        let tool = tools.get(id);
        if (tool?.done)
          throw new KiroError("stream", `Kiro tool ${id} received data after completion`);
        if (!tool) {
          const name = str(event["name"]);
          if (!name) throw new KiroError("stream", `Kiro tool ${id} started without a name`);
          tool = { name, fragments: "", done: false };
          tools.set(id, tool);
          visible = true;
          yield { type: "tool-call-start", id, name };
        }
        const input = event["input"];
        if (typeof input === "string" && input) {
          tool.fragments += input;
          yield { type: "tool-call-delta", id, delta: input };
        } else if (isRecord(input)) {
          tool.snapshot = input;
        }
        if (event["stop"] === true) yield* finishTool(id, tool);
        return;
      }
      case "contextUsageEvent": {
        const percent = event["contextUsagePercentage"];
        if (typeof percent === "number" && percent >= 0 && percent <= 100) contextPercent = percent;
        return;
      }
      case "meteringEvent":
        if (
          event["unit"] === "credit" &&
          typeof event["usage"] === "number" &&
          event["usage"] >= 0
        ) {
          credits = (credits ?? 0) + event["usage"];
        }
        return;
    }
  }

  for await (const chunk of chunks) {
    let frames: EventFrame[];
    try {
      frames = decoder.push(chunk);
    } catch (error) {
      throw new KiroError("stream", error instanceof Error ? error.message : String(error));
    }
    for (const frame of frames) {
      const messageType = frame.headers[":message-type"];
      if (messageType === "exception" || messageType === "error") throw frameError(frame);
      const type = frame.headers[":event-type"];
      if (messageType !== "event" || !type) continue;
      const payload = parsePayload(frame.payload);
      if (!payload) throw new KiroError("stream", `Kiro sent a malformed ${type} payload`);
      yield* handle(type, payload);
    }
  }
  if (decoder.leftover > 0) throw new KiroError("stream", "Kiro stream ended inside a frame");

  const filtered = stopReason === "CONTENT_FILTERED" || refusal !== undefined;
  const truncated = stopReason === "MAX_TOKENS" || stopReason === "LENGTH";
  if (filtered) {
    const category = str(refusal?.["category"]);
    throw new KiroError(
      "request",
      `Refusal${category ? ` (${category})` : ""}: ${str(refusal?.["explanation"]) ?? "content was filtered by Kiro"}`,
    );
  }
  // Cut-off arguments never reach the agent loop: a truncated turn drops unfinished calls.
  for (const [id, tool] of tools) {
    if (!tool.done && !truncated) yield* finishTool(id, tool);
  }
  if (!visible) throw new KiroError("stream", "Kiro stream ended without visible output");
  const usage: KiroUsage | null =
    tokenUsage || contextPercent !== undefined || credits !== undefined
      ? {
          input: count(tokenUsage?.["uncachedInputTokens"]),
          output: count(tokenUsage?.["outputTokens"]),
          cacheRead: count(tokenUsage?.["cacheReadInputTokens"]),
          cacheWrite: count(tokenUsage?.["cacheWriteInputTokens"]),
          ...(contextPercent !== undefined ? { contextPercent } : {}),
          ...(credits !== undefined ? { credits } : {}),
        }
      : null;
  yield {
    type: "done",
    finish: truncated ? "limit" : emittedTools > 0 ? "tool-calls" : "complete",
    usage,
    ...(responseId ? { responseId } : {}),
  };
}

async function* bodyChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface KiroStreamInput {
  readonly region: string;
  readonly token: string;
  readonly request: KiroGenerateRequest;
  readonly fetcher: typeof fetch;
  readonly signal?: AbortSignal | undefined;
}

/** POST the request and stream normalized events; non-2xx responses throw a classified KiroError. */
export async function* streamKiro(input: KiroStreamInput): AsyncGenerator<KiroStreamEvent> {
  const response = await input.fetcher(kiroRuntimeUrl(input.region), {
    method: "POST",
    headers: kiroHeaders("GenerateAssistantResponse", input.token),
    body: JSON.stringify(input.request),
    redirect: "error",
    signal: input.signal ?? null,
  });
  if (!response.ok) throw await kiroResponseError(response);
  if (!response.body) throw new KiroError("stream", "Kiro response has no body");
  yield* kiroStreamEvents(bodyChunks(response.body));
}
