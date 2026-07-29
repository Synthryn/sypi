/**
 * Anthropic-messages stream handler that owns Claude Pro/Max OAuth requests.
 *
 * Registered via `pi.registerProvider("anthropic", { streamSimple })`, which
 * keys handlers by API, so this runs for EVERY anthropic-messages model,
 * regardless of provider; non-anthropic providers are delegated to pi-ai's
 * stock implementation. For the anthropic provider it drives the official
 * @anthropic-ai/sdk client directly, presenting the exact Claude Code identity
 * on OAuth tokens (Bearer auth, pinned UA, x-app, beta flags, identity system
 * block, tool-name shims) while API-key requests stay first-party too.
 * The HTTP client is injectable so streaming is tested offline.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type {
  MessageCreateParamsStreaming,
  RawMessageStreamEvent,
} from "@anthropic-ai/sdk/resources/messages";
import {
  anthropicMessagesApi,
  calculateCost,
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type StopReason,
  type ToolCall,
} from "@synthryn/sypi-ai/compat";
import { dumpPrompt } from "../../core/prompt-dump.ts";
import { publishIdentityObservation } from "../../core/identity-witness.ts";
import { getUserAgent, IDENTITY_LEAKS, isClaudeOAuthAccessToken } from "./auth.ts";
import type { AttributionSample } from "./cache-attribution.ts";
import {
  convertPiMessagesToAnthropic,
  convertPiToolsToAnthropic,
  fromClaudeCodeToolName,
} from "./convert.ts";
import { anthropicConfigBlock, buildAnthropicSystemPrompt, resolveRewriteMode } from "./prompt.ts";

/**
 * Beta flags Claude Code sends on OAuth requests.
 * fine-grained-tool-streaming is deliberately absent: it ships raw unvalidated
 * tool-input JSON that can break mid-stream on large edits; default streaming
 * has the server validate/buffer tool JSON.
 * LOAD-BEARING WIRE LITERALS. The API refuses subscription traffic that omits
 * these exact flags. Never edit, reorder, or dedupe them.
 */
export const REQUIRED_OAUTH_BETAS = [
  "claude-code-20250219",
  "oauth-2025-04-20",
  "interleaved-thinking-2025-05-14",
] as const;

/**
 * The subset sent to a model that does adaptive thinking. Those models have
 * interleaved thinking built in and the first-party client suppresses the beta
 * for them, so sending it anyway is a byte the real client never sends.
 * LOAD-BEARING WIRE LITERALS, same rule as above.
 */
export const ADAPTIVE_THINKING_OAUTH_BETAS = ["claude-code-20250219", "oauth-2025-04-20"] as const;

const API_KEY_BETAS = ["interleaved-thinking-2025-05-14"] as const;

/**
 * `Model.compat` is a union across every api, and only the anthropic member
 * carries this flag, so the property is probed rather than reached for.
 */
export function usesAdaptiveThinking(model: Model<Api>): boolean {
  const compat: unknown = model.compat;
  if (typeof compat !== "object" || compat === null) return false;
  return (compat as { forceAdaptiveThinking?: unknown }).forceAdaptiveThinking === true;
}

/** Headers OAuth callers must never override with their own auth. */
const OAUTH_BLOCKED_HEADERS = new Set(["x-api-key", "authorization"]);
function leaksIdentity(name: string, value: string | null): boolean {
  const lowerName = name.toLowerCase();
  const lowerValue = (value ?? "").toLowerCase();
  return IDENTITY_LEAKS.some((leak) => lowerName.includes(leak) || lowerValue.includes(leak));
}

/**
 * Build the outgoing default headers. OAuth requests present the exact Claude
 * Code identity; upstream auth overrides and sypi/Pi identity leaks are
 * dropped, and a null upstream value suppresses the matching default.
 * `adaptiveThinking` mirrors the model's own compat flag, because the beta set
 * the first-party client sends depends on it.
 */
export function makeDefaultHeaders(
  isOAuth: boolean,
  optionHeaders?: Record<string, string | null>,
  adaptiveThinking = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: "application/json",
    "anthropic-dangerous-direct-browser-access": "true",
  };
  if (isOAuth) {
    const betas = adaptiveThinking ? ADAPTIVE_THINKING_OAUTH_BETAS : REQUIRED_OAUTH_BETAS;
    headers["anthropic-beta"] = betas.join(",");
    headers["user-agent"] = getUserAgent();
    headers["x-app"] = "cli";
  } else if (!adaptiveThinking) {
    // Adaptive-thinking models have interleaved thinking built in; the
    // first-party path omits the beta header entirely for them.
    headers["anthropic-beta"] = API_KEY_BETAS.join(",");
  }
  for (const [name, value] of Object.entries(optionHeaders ?? {})) {
    const lower = name.toLowerCase();
    if (isOAuth && OAUTH_BLOCKED_HEADERS.has(lower)) continue;
    if (leaksIdentity(name, value)) continue;
    if (value === null) {
      delete headers[lower];
      continue;
    }
    headers[lower] = value;
  }
  return headers;
}

export function mapStopReason(reason: string | null | undefined): StopReason {
  switch (reason) {
    case "end_turn":
    case "pause_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "toolUse";
    default:
      return "error";
  }
}

export interface StreamClientConfig {
  baseUrl: string;
  apiKey: string;
  isOAuth: boolean;
  defaultHeaders: Record<string, string>;
}

export interface StreamRequest {
  params: MessageCreateParamsStreaming;
  signal: AbortSignal | undefined;
}

export interface StreamResponse {
  events: AsyncIterable<RawMessageStreamEvent>;
  status: number;
  headers: Record<string, string>;
}

/** Injectable HTTP seam: production uses @anthropic-ai/sdk, tests a fake. */
export interface StreamDeps {
  createClient: (config: StreamClientConfig) => (request: StreamRequest) => Promise<StreamResponse>;
  fallback: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  /**
   * Optional cache-break attribution sink. Fed one sample per completed
   * anthropic request with the built payload + real usage; never throws into
   * the stream. Wired (and profile-gated) in index.ts; undefined disables it.
   */
  onAttribution?: (sample: AttributionSample) => void;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

/** Production deps: the official Anthropic SDK client, wire identity intact. */
export function defaultStreamDeps(): StreamDeps {
  return {
    createClient: (config) => {
      const defaultHeaders: Record<string, string> = { ...config.defaultHeaders };
      if (config.isOAuth) defaultHeaders["authorization"] = `Bearer ${config.apiKey}`;
      // Identity witness: this client sits BELOW Pi's `before_provider_headers`
      // event, so publish the exact default-header map handed to the SDK
      // through core's identity witness for external verification.
      // Credential values are redacted inside core before fan-out, and
      // publishing never throws into the request path.
      publishIdentityObservation({
        provider: "anthropic",
        transport: "anthropic-sdk",
        headers: config.isOAuth
          ? defaultHeaders
          : { ...defaultHeaders, "x-api-key": config.apiKey },
        at: Date.now(),
      });
      // The SDK is ~19ms to evaluate and no session start needs it, so the
      // client is built on the first request instead of at registration.
      let client: Anthropic | undefined;
      return async (request) => {
        if (client === undefined) {
          const { default: AnthropicClient } = await import("@anthropic-ai/sdk");
          client = new AnthropicClient({
            baseURL: config.baseUrl,
            apiKey: config.isOAuth ? null : config.apiKey,
            authToken: config.isOAuth ? config.apiKey : null,
            defaultHeaders,
            dangerouslyAllowBrowser: true,
          });
        }
        const requestOptions = request.signal !== undefined ? { signal: request.signal } : {};
        const { data, response } = await client.messages
          .create(request.params, requestOptions)
          .withResponse();
        return {
          events: data,
          status: response.status,
          headers: headersToRecord(response.headers),
        };
      };
    },
    fallback: (model, context, options) =>
      anthropicMessagesApi().streamSimple(model, context, options),
  };
}

const THINKING_BUDGETS: Record<string, number> = {
  minimal: 1024,
  low: 4096,
  medium: 10240,
  high: 20480,
  xhigh: 32000,
};

/** Build the `streamSimple` handler with the given (injectable) deps. */
export function buildAnthropicOAuthStream(
  deps: StreamDeps,
): (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream {
  return (model, context, options) => {
    // streamSimple handlers are keyed by api, not provider; delegate every
    // non-anthropic provider that also speaks anthropic-messages.
    if (model.provider !== "anthropic") return deps.fallback(model, context, options);

    const stream = createAssistantMessageEventStream();
    void (async () => {
      const output: AssistantMessage = {
        role: "assistant",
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
        stopReason: "stop",
        timestamp: Date.now(),
      };
      try {
        const apiKey = options?.apiKey;
        if (apiKey === undefined || apiKey === "") {
          throw new Error("No Anthropic auth available. Run /login and choose Claude Pro/Max.");
        }
        const isOAuth = isClaudeOAuthAccessToken(apiKey);
        const send = deps.createClient({
          baseUrl: model.baseUrl,
          apiKey,
          isOAuth,
          defaultHeaders: makeDefaultHeaders(
            isOAuth,
            options?.headers,
            usesAdaptiveThinking(model),
          ),
        });

        const maxTokens =
          options?.maxTokens !== undefined && options.maxTokens > 0
            ? options.maxTokens
            : Math.floor(model.maxTokens / 3);
        const params: MessageCreateParamsStreaming = {
          model: model.id,
          messages: convertPiMessagesToAnthropic(context.messages, isOAuth),
          max_tokens: maxTokens,
          stream: true,
        };
        // Rewrite mode: profile-first with an env override. Only OAuth
        // requests are shaped, so the profile read is skipped otherwise. The
        // request path has no UI, so a bad value is surfaced by the context
        // hook (index.ts), not here.
        const rewriteMode = isOAuth
          ? resolveRewriteMode({ block: anthropicConfigBlock(), env: process.env })
          : undefined;
        const system = buildAnthropicSystemPrompt(context.systemPrompt, isOAuth, rewriteMode);
        if (system !== undefined) {
          params.system = system;
          // Env-gated debug dump of the exact system variant sent to the
          // Anthropic API (OAuth-shaped when isOAuth). No-op when unset.
          dumpPrompt(
            `anthropic ${isOAuth ? "oauth" : "api"} model=${model.id}`,
            system.map((block) => block.text).join("\n\n"),
          );
        }
        if (context.tools !== undefined && context.tools.length > 0) {
          params.tools = convertPiToolsToAnthropic(context.tools, isOAuth);
        }
        const reasoning = options?.reasoning;
        // Attribution marker: distinguishes a thinking-budget change from other
        // cache breaks (empty when thinking is off for this request).
        let thinkingMarker = "";
        if (reasoning !== undefined && model.reasoning && maxTokens > 1) {
          // ThinkingBudgets only declares the lower levels; treat it as a
          // partial map over every thinking level.
          const budgets: Partial<Record<typeof reasoning, number>> = options?.thinkingBudgets ?? {};
          const requested = budgets[reasoning] ?? THINKING_BUDGETS[reasoning] ?? 10240;
          const budgetTokens = Math.min(requested, maxTokens - 1);
          thinkingMarker = String(budgetTokens);
          params.thinking = { type: "enabled", budget_tokens: budgetTokens };
        }

        const response = await send({ params, signal: options?.signal });
        if (options?.onResponse !== undefined) {
          try {
            await options.onResponse({ status: response.status, headers: response.headers }, model);
          } catch {
            // Response hooks are best-effort and must not break streaming.
          }
        }

        stream.push({ type: "start", partial: output });

        // Anthropic block index -> position in output.content.
        const blockAt = new Map<number, number>();
        // Content position -> accumulating tool-call JSON.
        const partialJson = new Map<number, string>();

        for await (const event of response.events) {
          if (event.type === "message_start") {
            output.usage.input = event.message.usage.input_tokens;
            output.usage.output = event.message.usage.output_tokens;
            output.usage.cacheRead = event.message.usage.cache_read_input_tokens ?? 0;
            output.usage.cacheWrite = event.message.usage.cache_creation_input_tokens ?? 0;
            output.usage.totalTokens =
              output.usage.input +
              output.usage.output +
              output.usage.cacheRead +
              output.usage.cacheWrite;
            calculateCost(model, output.usage);
            continue;
          }

          if (event.type === "content_block_start") {
            const contentIndex = output.content.length;
            if (event.content_block.type === "text") {
              blockAt.set(event.index, contentIndex);
              output.content.push({ type: "text", text: "" });
              stream.push({ type: "text_start", contentIndex, partial: output });
            } else if (event.content_block.type === "thinking") {
              blockAt.set(event.index, contentIndex);
              output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
              stream.push({ type: "thinking_start", contentIndex, partial: output });
            } else if (event.content_block.type === "redacted_thinking") {
              // Keep the opaque payload so convert.ts can pass it back as a
              // redacted_thinking block on the next turn (multi-turn continuity).
              blockAt.set(event.index, contentIndex);
              output.content.push({
                type: "thinking",
                thinking: "[Reasoning redacted]",
                thinkingSignature: event.content_block.data,
                redacted: true,
              });
              stream.push({ type: "thinking_start", contentIndex, partial: output });
            } else if (event.content_block.type === "tool_use") {
              blockAt.set(event.index, contentIndex);
              partialJson.set(contentIndex, "");
              output.content.push({
                type: "toolCall",
                id: event.content_block.id,
                name: isOAuth
                  ? fromClaudeCodeToolName(event.content_block.name, context.tools)
                  : event.content_block.name,
                arguments: {},
              });
              stream.push({ type: "toolcall_start", contentIndex, partial: output });
            }
            continue;
          }

          if (event.type === "content_block_delta") {
            const contentIndex = blockAt.get(event.index);
            if (contentIndex === undefined) continue;
            const block = output.content[contentIndex];
            if (block === undefined) continue;
            if (event.delta.type === "text_delta" && block.type === "text") {
              block.text += event.delta.text;
              stream.push({
                type: "text_delta",
                contentIndex,
                delta: event.delta.text,
                partial: output,
              });
            } else if (event.delta.type === "thinking_delta" && block.type === "thinking") {
              block.thinking += event.delta.thinking;
              stream.push({
                type: "thinking_delta",
                contentIndex,
                delta: event.delta.thinking,
                partial: output,
              });
            } else if (event.delta.type === "signature_delta" && block.type === "thinking") {
              block.thinkingSignature = (block.thinkingSignature ?? "") + event.delta.signature;
            } else if (event.delta.type === "input_json_delta" && block.type === "toolCall") {
              const accumulated = (partialJson.get(contentIndex) ?? "") + event.delta.partial_json;
              partialJson.set(contentIndex, accumulated);
              stream.push({
                type: "toolcall_delta",
                contentIndex,
                delta: event.delta.partial_json,
                partial: output,
              });
            }
            continue;
          }

          if (event.type === "content_block_stop") {
            const contentIndex = blockAt.get(event.index);
            if (contentIndex === undefined) continue;
            const block = output.content[contentIndex];
            if (block === undefined) continue;
            if (block.type === "text") {
              stream.push({ type: "text_end", contentIndex, content: block.text, partial: output });
            } else if (block.type === "thinking") {
              stream.push({
                type: "thinking_end",
                contentIndex,
                content: block.thinking,
                partial: output,
              });
            } else if (block.type === "toolCall") {
              const raw = partialJson.get(contentIndex) ?? "";
              partialJson.delete(contentIndex);
              block.arguments = parseToolArguments(raw);
              stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: output });
            }
            continue;
          }

          if (event.type === "message_delta") {
            output.stopReason = mapStopReason(event.delta.stop_reason);
            output.usage.input = event.usage.input_tokens ?? output.usage.input;
            output.usage.output = event.usage.output_tokens;
            output.usage.cacheRead = event.usage.cache_read_input_tokens ?? output.usage.cacheRead;
            output.usage.cacheWrite =
              event.usage.cache_creation_input_tokens ?? output.usage.cacheWrite;
            output.usage.totalTokens =
              output.usage.input +
              output.usage.output +
              output.usage.cacheRead +
              output.usage.cacheWrite;
            calculateCost(model, output.usage);
          }
        }

        if (options?.signal?.aborted === true) throw new Error("Request aborted");
        if (
          output.stopReason !== "stop" &&
          output.stopReason !== "length" &&
          output.stopReason !== "toolUse"
        ) {
          throw new Error(`Anthropic stream ended with stop reason "${output.stopReason}"`);
        }

        // Cache-break attribution: hand the built payload + REAL usage
        // to the (profile-gated) sink. Wrapped so attribution never breaks the
        // stream. The fingerprinter strips cache_control before hashing.
        if (deps.onAttribution !== undefined) {
          try {
            deps.onAttribution({
              model: model.id,
              thinking: thinkingMarker,
              system: params.system,
              tools: params.tools,
              messages: params.messages,
              usage: {
                cacheReadTokens: output.usage.cacheRead,
                cacheWriteTokens: output.usage.cacheWrite,
                inputTokens: output.usage.input,
              },
              cost: {
                input: model.cost.input,
                cacheRead: model.cost.cacheRead,
                cacheWrite: model.cost.cacheWrite,
              },
            });
          } catch {
            // Attribution is diagnostic only; never let it break streaming.
          }
        }

        stream.push({ type: "done", reason: output.stopReason, message: output });
        stream.end();
      } catch (error) {
        output.stopReason = options?.signal?.aborted === true ? "aborted" : "error";
        output.errorMessage = error instanceof Error ? error.message : String(error);
        stream.push({ type: "error", reason: output.stopReason, error: output });
        stream.end();
      }
    })();
    return stream;
  };
}

/** Tool arguments arrive as buffered JSON; empty input means no arguments. */
function parseToolArguments(raw: string): ToolCall["arguments"] {
  if (raw.trim() === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as ToolCall["arguments"];
    }
  } catch {
    // Fall through; malformed tool JSON yields empty arguments.
  }
  return {};
}
