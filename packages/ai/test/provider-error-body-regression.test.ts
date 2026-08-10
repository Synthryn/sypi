// Per-tier provider bridge regression. SDK bodies must not cross provider API
// boundaries; retained output is local category plus HTTP status.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { streamSimple as streamSimpleBedrock } from "../src/api/bedrock-converse-stream.ts";
import { stream as streamOpenAICompletions } from "../src/api/openai-completions.ts";
import { stream as streamOpenAIResponses } from "../src/api/openai-responses.ts";
import type { Context, Model } from "../src/types.ts";
import { getModel } from "../src/compat.ts";

// Per-tier provider bridge regression. SDK bodies must not cross provider API
// boundaries; retained output is local category plus HTTP status.

// openai SDK APIError shape: "<status> status code (no body)" message, the
// parsed body kept on `.error`.
class FakeAPIError extends Error {
  status: number;
  error: unknown;
  constructor(status: number, parsedBody: unknown) {
    super(`${status} status code (no body)`);
    this.name = "PermissionDeniedError";
    this.status = status;
    this.error = parsedBody;
  }
}

const bedrockMock = vi.hoisted(() => ({
  sendError: undefined as unknown,
}));

const openaiMock = vi.hoisted(() => ({
  // Default parsed body; individual tests may override before invoking.
  parsedBody: { error: "blocked by gateway WAF" } as unknown,
}));

vi.mock("openai", () => {
  function throwingCreate() {
    const promise = Promise.resolve(undefined) as unknown as { withResponse: () => Promise<never> };
    promise.withResponse = async () => {
      throw new FakeAPIError(403, openaiMock.parsedBody);
    };
    return promise;
  }
  class FakeOpenAI {
    chat = { completions: { create: throwingCreate } };
    responses = { create: throwingCreate };
  }
  return { default: FakeOpenAI };
});

vi.mock("@aws-sdk/client-bedrock-runtime", () => {
  class BedrockRuntimeServiceException extends Error {}

  class BedrockRuntimeClient {
    middlewareStack = { add: () => {} };
    send(): Promise<never> {
      return Promise.reject(bedrockMock.sendError);
    }
  }

  class ConverseStreamCommand {
    readonly input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  }

  return {
    BedrockRuntimeClient,
    BedrockRuntimeServiceException,
    ConverseStreamCommand,
    StopReason: {
      END_TURN: "end_turn",
      STOP_SEQUENCE: "stop_sequence",
      MAX_TOKENS: "max_tokens",
      MODEL_CONTEXT_WINDOW_EXCEEDED: "model_context_window_exceeded",
      TOOL_USE: "tool_use",
    },
    CachePointType: { DEFAULT: "default" },
    CacheTTL: { ONE_HOUR: "ONE_HOUR" },
    ConversationRole: { ASSISTANT: "assistant", USER: "user" },
    ImageFormat: { JPEG: "jpeg", PNG: "png", GIF: "gif", WEBP: "webp" },
    ToolResultStatus: { ERROR: "error", SUCCESS: "success" },
  };
});

const context: Context = {
  systemPrompt: "",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 0 }],
  tools: [],
};

const completionsModel: Model<"openai-completions"> = {
  id: "test-model",
  name: "Test Model",
  api: "openai-completions",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100,
};

const responsesModel: Model<"openai-responses"> = {
  id: "gpt-test",
  name: "GPT Test",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100,
};

async function drainResult(stream: {
  [Symbol.asyncIterator](): AsyncIterator<unknown>;
  result(): Promise<{ errorMessage?: string; stopReason?: string }>;
}) {
  for await (const event of stream) {
    void event;
  }
  return stream.result();
}

describe("provider diagnostic bridge (per-tier regression)", () => {
  beforeEach(() => {
    openaiMock.parsedBody = { error: "blocked by gateway WAF" };
  });

  it("openai-completions retains local category and status only", async () => {
    const output = await drainResult(
      streamOpenAICompletions(completionsModel, context, { apiKey: "test" }),
    );

    expect(output.stopReason).toBe("error");
    expect(output.errorMessage).toBe(
      "openrouter error: provider.response_failed (403) - run /login for this provider, update its API key, or check model access",
    );
    expect(output.errorMessage).not.toContain("blocked by gateway WAF");
  });

  it("openai-completions drops OpenRouter metadata.raw", async () => {
    openaiMock.parsedBody = {
      message: "Provider returned error",
      code: 403,
      metadata: { raw: "upstream WAF blocked policy XYZ" },
    };

    const output = await drainResult(
      streamOpenAICompletions(completionsModel, context, { apiKey: "test" }),
    );

    expect(output.errorMessage).toBe(
      "openrouter error: provider.response_failed (403) - run /login for this provider, update its API key, or check model access",
    );
    expect(output.errorMessage).not.toContain("upstream WAF blocked policy XYZ");
  });

  it("openai-responses keeps local prefix and drops body", async () => {
    const output = await drainResult(
      streamOpenAIResponses(responsesModel, context, { apiKey: "test" }),
    );

    expect(output.stopReason).toBe("error");
    expect(output.errorMessage).toBe(
      "OpenAI API error: provider.response_failed (403) - run /login for this provider, update its API key, or check model access",
    );
    expect(output.errorMessage).not.toContain("blocked by gateway WAF");
  });

  it("bedrock retains stable response diagnostic", async () => {
    bedrockMock.sendError = Object.assign(new Error("UnknownError"), {
      name: "UnknownError",
      $metadata: { httpStatusCode: 403 },
      $response: { statusCode: 403, body: '{"message":"blocked by gateway WAF"}' },
    });

    const model = getModel("amazon-bedrock", "us.anthropic.claude-opus-4-8");
    const output = await drainResult(
      streamSimpleBedrock(model, { messages: context.messages }, {}),
    );

    expect(output.stopReason).toBe("error");
    expect(output.errorMessage).toBe(
      "Amazon Bedrock error: provider.response_failed (403) - run /login for this provider, update its API key, or check model access",
    );
    expect(output.errorMessage).not.toContain("blocked by gateway WAF");
  });

  it("bedrock drops SDK validation text when the response body is a stream", async () => {
    bedrockMock.sendError = Object.assign(
      new Error(
        "Invocation of model ID anthropic.claude-opus-5 with on-demand throughput isn't supported. Retry with an inference profile.",
      ),
      {
        name: "ValidationException",
        $metadata: { httpStatusCode: 400 },
        $response: {
          statusCode: 400,
          body: { pipe: () => undefined, _readableState: { buffer: [], length: 0 } },
        },
      },
    );

    const model = getModel("amazon-bedrock", "global.anthropic.claude-opus-5");
    const output = await drainResult(
      streamSimpleBedrock(model, { messages: context.messages }, {}),
    );

    expect(output.stopReason).toBe("error");
    expect(output.errorMessage).toBe(
      "Amazon Bedrock error: provider.response_failed (400) - check the selected model and provider settings, then retry",
    );
    expect(output.errorMessage).not.toContain("on-demand throughput");
  });
});
