/**
 * Proxy stream function for apps that route LLM calls through a server.
 * The server manages auth and proxies requests to LLM providers.
 */

// Internal import for JSON parsing utility
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Context,
  EventStream,
  type Model,
  parseStreamingJson,
  type SimpleStreamOptions,
} from "@synthryn/sypi-ai";
import { type Static, Type } from "typebox";
import { Check } from "typebox/value";

// Create stream class matching ProxyMessageEventStream
class ProxyMessageEventStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
  constructor() {
    super(
      (event) => event.type === "done" || event.type === "error",
      (event) => {
        if (event.type === "done") return event.message;
        if (event.type === "error") return event.error;
        throw new Error("Unexpected event type");
      },
    );
  }
}

const ContentIndexSchema = Type.Integer({ minimum: 0 });
const ToolArgumentsSchema = Type.Record(Type.String(), Type.Unknown());
const UsageSchema = Type.Object(
  {
    input: Type.Number(),
    output: Type.Number(),
    cacheRead: Type.Number(),
    cacheWrite: Type.Number(),
    cacheWrite1h: Type.Optional(Type.Number()),
    reasoning: Type.Optional(Type.Number()),
    totalTokens: Type.Number(),
    cost: Type.Object(
      {
        input: Type.Number(),
        output: Type.Number(),
        cacheRead: Type.Number(),
        cacheWrite: Type.Number(),
        total: Type.Number(),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
const ProxyAssistantMessageEventSchema = Type.Union([
  Type.Object({ type: Type.Literal("start") }, { additionalProperties: false }),
  Type.Object(
    { type: Type.Literal("text_start"), contentIndex: ContentIndexSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal("text_delta"), contentIndex: ContentIndexSchema, delta: Type.String() },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("text_end"),
      contentIndex: ContentIndexSchema,
      contentSignature: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal("thinking_start"), contentIndex: ContentIndexSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("thinking_delta"),
      contentIndex: ContentIndexSchema,
      delta: Type.String(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("thinking_end"),
      contentIndex: ContentIndexSchema,
      contentSignature: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("toolcall_start"),
      contentIndex: ContentIndexSchema,
      id: Type.String(),
      toolName: Type.String(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("toolcall_delta"),
      contentIndex: ContentIndexSchema,
      delta: Type.String(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { type: Type.Literal("toolcall_end"), contentIndex: ContentIndexSchema },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("done"),
      reason: Type.Union([Type.Literal("stop"), Type.Literal("length"), Type.Literal("toolUse")]),
      usage: UsageSchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("error"),
      reason: Type.Union([Type.Literal("aborted"), Type.Literal("error")]),
      errorMessage: Type.Optional(Type.String()),
      usage: UsageSchema,
    },
    { additionalProperties: false },
  ),
]);

/** Server event with the partial message omitted to reduce bandwidth. */
export type ProxyAssistantMessageEvent = Static<typeof ProxyAssistantMessageEventSchema>;

type ProxySerializableStreamOptions = Pick<
  SimpleStreamOptions,
  | "temperature"
  | "maxTokens"
  | "reasoning"
  | "cacheRetention"
  | "sessionId"
  | "headers"
  | "metadata"
  | "transport"
  | "thinkingBudgets"
  | "maxRetryDelayMs"
>;

export interface ProxyStreamOptions extends ProxySerializableStreamOptions {
  /** Local abort signal for the proxy request */
  signal?: AbortSignal;
  /** Auth token for the proxy server */
  authToken: string;
  /** Proxy server URL (e.g., "https://genai.example.com") */
  proxyUrl: string;
}

/**
 * Stream function that proxies through a server instead of calling LLM providers directly.
 * The server strips the partial field from delta events to reduce bandwidth.
 * We reconstruct the partial message client-side.
 *
 * Use this as the `streamFn` option when creating an Agent that needs to go through a proxy.
 *
 * @example
 * ```typescript
 * const agent = new Agent({
 *   streamFn: (model, context, options) =>
 *     streamProxy(model, context, {
 *       ...options,
 *       authToken: await getAuthToken(),
 *       proxyUrl: "https://genai.example.com",
 *     }),
 * });
 * ```
 */
function buildProxyRequestOptions(options: ProxyStreamOptions): ProxySerializableStreamOptions {
  return {
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    reasoning: options.reasoning,
    cacheRetention: options.cacheRetention,
    sessionId: options.sessionId,
    headers: options.headers,
    metadata: options.metadata,
    transport: options.transport,
    thinkingBudgets: options.thinkingBudgets,
    maxRetryDelayMs: options.maxRetryDelayMs,
  };
}

export function streamProxy(
  model: Model<Api>,
  context: Context,
  options: ProxyStreamOptions,
): ProxyMessageEventStream {
  const stream = new ProxyMessageEventStream();

  void (async () => {
    // Initialize the partial message that we'll build up from events
    const partial: AssistantMessage = {
      role: "assistant",
      stopReason: "pending",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: Date.now(),
    };

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const toolJson = new Map<number, string>();

    const abortHandler = () => {
      if (reader) {
        reader.cancel("Request aborted by user").catch(() => {});
      }
    };

    if (options.signal) {
      options.signal.addEventListener("abort", abortHandler);
    }

    try {
      const response = await fetch(`${options.proxyUrl}/api/stream`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          context,
          options: buildProxyRequestOptions(options),
        }),
        signal: options.signal,
      });

      if (!response.ok) {
        let errorMessage = `Proxy error: ${response.status} ${response.statusText}`;
        const errorData: unknown = await response.json().then(
          (value: unknown) => value,
          () => undefined,
        );
        if (
          typeof errorData === "object" &&
          errorData !== null &&
          "error" in errorData &&
          typeof errorData.error === "string"
        ) {
          errorMessage = `Proxy error: ${errorData.error}`;
        }
        throw new Error(errorMessage);
      }

      if (!response.body) {
        throw new Error("Proxy error: response body is missing");
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        if (options.signal?.aborted) {
          throw new Error("Request aborted by user");
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6).trim();
            if (data) {
              const proxyEvent = parseProxyEvent(data);
              const event = processProxyEvent(proxyEvent, partial, toolJson);
              if (event) {
                stream.push(event);
                if (event.type === "done" || event.type === "error") {
                  await reader.cancel("Proxy stream terminated");
                  return;
                }
              }
            }
          }
        }
      }

      if (options.signal?.aborted) {
        throw new Error("Request aborted by user");
      }

      throw new Error("Proxy stream ended before terminal event");
    } catch (error) {
      if (partial.stopReason !== "pending") return;
      if (reader) {
        void reader.cancel("Proxy stream failed").catch(() => {});
      }
      const errorMessage = error instanceof Error ? error.message : String(error);
      const reason = options.signal?.aborted ? "aborted" : "error";
      partial.stopReason = reason;
      partial.errorMessage = errorMessage;
      stream.push({
        type: "error",
        reason,
        error: partial,
      });
      stream.end();
    } finally {
      if (options.signal) {
        options.signal.removeEventListener("abort", abortHandler);
      }
    }
  })();

  return stream;
}

function parseProxyEvent(data: string): ProxyAssistantMessageEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new Error("Invalid proxy event");
  }
  if (!Check(ProxyAssistantMessageEventSchema, parsed)) {
    throw new Error("Invalid proxy event");
  }
  return parsed;
}

function assertAppendIndex(contentIndex: number, partial: AssistantMessage): void {
  if (contentIndex !== partial.content.length) {
    throw new Error("Invalid proxy content index");
  }
}

function parseToolArguments(data: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new Error("Invalid proxy tool arguments");
  }
  if (!Check(ToolArgumentsSchema, parsed)) {
    throw new Error("Invalid proxy tool arguments");
  }
  return parsed;
}

/**
 * Process a proxy event and update the partial message.
 */
function processProxyEvent(
  proxyEvent: ProxyAssistantMessageEvent,
  partial: AssistantMessage,
  toolJson: Map<number, string>,
): AssistantMessageEvent | undefined {
  switch (proxyEvent.type) {
    case "start":
      return { type: "start", partial };

    case "text_start":
      assertAppendIndex(proxyEvent.contentIndex, partial);
      partial.content[proxyEvent.contentIndex] = { type: "text", text: "" };
      return { type: "text_start", contentIndex: proxyEvent.contentIndex, partial };

    case "text_delta": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type === "text") {
        content.text += proxyEvent.delta;
        return {
          type: "text_delta",
          contentIndex: proxyEvent.contentIndex,
          delta: proxyEvent.delta,
          partial,
        };
      }
      throw new Error("Received text_delta for non-text content");
    }

    case "text_end": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type === "text") {
        content.textSignature = proxyEvent.contentSignature;
        return {
          type: "text_end",
          contentIndex: proxyEvent.contentIndex,
          content: content.text,
          partial,
        };
      }
      throw new Error("Received text_end for non-text content");
    }

    case "thinking_start":
      assertAppendIndex(proxyEvent.contentIndex, partial);
      partial.content[proxyEvent.contentIndex] = { type: "thinking", thinking: "" };
      return { type: "thinking_start", contentIndex: proxyEvent.contentIndex, partial };

    case "thinking_delta": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type === "thinking") {
        content.thinking += proxyEvent.delta;
        return {
          type: "thinking_delta",
          contentIndex: proxyEvent.contentIndex,
          delta: proxyEvent.delta,
          partial,
        };
      }
      throw new Error("Received thinking_delta for non-thinking content");
    }

    case "thinking_end": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type === "thinking") {
        content.thinkingSignature = proxyEvent.contentSignature;
        return {
          type: "thinking_end",
          contentIndex: proxyEvent.contentIndex,
          content: content.thinking,
          partial,
        };
      }
      throw new Error("Received thinking_end for non-thinking content");
    }

    case "toolcall_start":
      assertAppendIndex(proxyEvent.contentIndex, partial);
      partial.content[proxyEvent.contentIndex] = {
        type: "toolCall",
        id: proxyEvent.id,
        name: proxyEvent.toolName,
        arguments: {},
      };
      toolJson.set(proxyEvent.contentIndex, "");
      return { type: "toolcall_start", contentIndex: proxyEvent.contentIndex, partial };

    case "toolcall_delta": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type === "toolCall") {
        const previous = toolJson.get(proxyEvent.contentIndex);
        if (previous === undefined) {
          throw new Error("Invalid proxy tool arguments");
        }
        const json = `${previous}${proxyEvent.delta}`;
        toolJson.set(proxyEvent.contentIndex, json);
        content.arguments = parseStreamingJson<Record<string, unknown>>(json) || {};
        partial.content[proxyEvent.contentIndex] = { ...content }; // Trigger reactivity
        return {
          type: "toolcall_delta",
          contentIndex: proxyEvent.contentIndex,
          delta: proxyEvent.delta,
          partial,
        };
      }
      throw new Error("Received toolcall_delta for non-toolCall content");
    }

    case "toolcall_end": {
      const content = partial.content[proxyEvent.contentIndex];
      if (content?.type !== "toolCall") {
        throw new Error("Invalid proxy tool arguments");
      }
      const json = toolJson.get(proxyEvent.contentIndex);
      if (json === undefined) {
        throw new Error("Invalid proxy tool arguments");
      }
      content.arguments = parseToolArguments(json);
      toolJson.delete(proxyEvent.contentIndex);
      return {
        type: "toolcall_end",
        contentIndex: proxyEvent.contentIndex,
        toolCall: content,
        partial,
      };
    }

    case "done":
      if (toolJson.size > 0) {
        throw new Error("Invalid proxy tool arguments");
      }
      partial.stopReason = proxyEvent.reason;
      partial.usage = proxyEvent.usage;
      return { type: "done", reason: proxyEvent.reason, message: partial };

    case "error":
      partial.stopReason = proxyEvent.reason;
      partial.errorMessage = proxyEvent.errorMessage;
      partial.usage = proxyEvent.usage;
      return { type: "error", reason: proxyEvent.reason, error: partial };

    default:
      return assertNever(proxyEvent);
  }
}

function assertNever(_value: never): never {
  throw new Error("Unhandled proxy event");
}
