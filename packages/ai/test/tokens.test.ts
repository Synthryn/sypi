import { describe, expect, it } from "vitest";
import { getModel, getModels, stream } from "../src/compat.ts";
import type { Api, Context, Model, StreamOptions } from "../src/types.ts";
import { hasAzureOpenAICredentials, resolveAzureDeploymentName } from "./azure-utils.ts";
import { hasBedrockCredentials } from "./bedrock-utils.ts";
import {
  hasCloudflareAiGatewayCredentials,
  hasCloudflareWorkersAICredentials,
} from "./cloudflare-utils.ts";
import { resolveApiKey } from "./oauth.ts";

type StreamOptionsWithExtras = StreamOptions & Record<string, unknown>;

// Resolve OAuth tokens at module level (async, runs before tests)
const oauthTokens = await Promise.all([
  resolveApiKey("anthropic"),
  resolveApiKey("github-copilot"),
  resolveApiKey("openai-codex"),
]);
const [anthropicApiKey, githubCopilotToken, openaiCodexToken] = oauthTokens;

async function testTokensOnAbort<TApi extends Api>(
  llm: Model<TApi>,
  options: StreamOptionsWithExtras = {},
) {
  const context: Context = {
    messages: [
      {
        role: "user",
        content: "Write a long poem with 20 stanzas about the beauty of nature.",
        timestamp: Date.now(),
      },
    ],
    systemPrompt: "You are a helpful assistant.",
  };

  const controller = new AbortController();
  const response = stream(llm, context, { ...options, signal: controller.signal });

  let abortFired = false;
  let text = "";
  for await (const event of response) {
    if (!abortFired && (event.type === "text_delta" || event.type === "thinking_delta")) {
      text += event.delta;
      if (text.length >= 1000) {
        abortFired = true;
        controller.abort();
      }
    }
  }

  const msg = await response.result();

  expect(msg.stopReason).toBe("aborted");

  // OpenAI providers, OpenAI Codex, zai, and Amazon Bedrock only send usage in the final chunk,
  // so when aborted they have no token stats. Anthropic and Google send usage information early in the stream.
  // MiniMax and Kimi report input tokens but not output tokens differently on aborted requests.
  // Usage counts are non-negative, so `value > 0` is exactly equivalent to the branch above.
  const inputReported =
    llm.api !== "openai-completions" &&
    llm.api !== "mistral-conversations" &&
    llm.api !== "openai-responses" &&
    llm.api !== "azure-openai-responses" &&
    llm.api !== "openai-codex-responses" &&
    llm.provider !== "zai" &&
    llm.provider !== "amazon-bedrock" &&
    llm.provider !== "vercel-ai-gateway" &&
    llm.provider !== "minimax";
  const outputReported = inputReported && llm.provider !== "kimi-coding";
  const costReported = outputReported && llm.cost.input > 0;
  expect(msg.usage.input > 0).toBe(inputReported);
  expect(msg.usage.output > 0).toBe(outputReported);
  expect(msg.usage.cost.input > 0).toBe(costReported);
  expect(msg.usage.cost.total > 0).toBe(costReported);
}

describe("Token Statistics on Abort", () => {
  describe.skipIf(!process.env.GEMINI_API_KEY)("Google Provider", () => {
    const llm = getModel("google", "gemini-2.5-flash");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(
          testTokensOnAbort(llm, { thinking: { enabled: true } }),
        ).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Completions Provider", () => {
    const openaiModel = getModel("openai", "gpt-4o-mini");
    if (openaiModel === undefined) {
      throw new Error("OpenAI gpt-4o-mini model not found");
    }
    const { compat: _compat, ...baseModel } = openaiModel;
    void _compat;
    const llm: Model<"openai-completions"> = {
      ...baseModel,
      api: "openai-completions",
    };

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Responses Provider", () => {
    const llm = getModel("openai", "gpt-5.4-mini");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm, { reasoningEffort: "low" })).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!hasAzureOpenAICredentials())("Azure OpenAI Responses Provider", () => {
    const llm = getModel("azure-openai-responses", "gpt-4o-mini");
    const azureDeploymentName = resolveAzureDeploymentName(llm.id);
    const azureOptions = azureDeploymentName ? { azureDeploymentName } : {};

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm, azureOptions)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.ANTHROPIC_API_KEY)("Anthropic Provider", () => {
    const llm = getModel("anthropic", "claude-sonnet-4-6");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.XAI_API_KEY)("xAI Provider", () => {
    const llm = getModel("xai", "grok-4.3");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.GROQ_API_KEY)("Groq Provider", () => {
    const llm = getModel("groq", "openai/gpt-oss-20b");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.CEREBRAS_API_KEY)("Cerebras Provider", () => {
    const preferredCerebrasModelIds: string[] = ["gpt-oss-120b", "zai-glm-4.7", "llama3.1-8b"];
    const cerebrasModels = getModels("cerebras");
    const llm =
      cerebrasModels.find((model) => preferredCerebrasModelIds.includes(model.id)) ??
      cerebrasModels[0];

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        if (!llm) {
          throw new Error("No Cerebras models available");
        }

        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!hasCloudflareWorkersAICredentials())("Cloudflare Workers AI Provider", () => {
    const llm = getModel("cloudflare-workers-ai", "@cf/moonshotai/kimi-k2.6");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!hasCloudflareAiGatewayCredentials())("Cloudflare AI Gateway Provider", () => {
    const llm = getModel("cloudflare-ai-gateway", "workers-ai/@cf/moonshotai/kimi-k2.6");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.HF_TOKEN)("Hugging Face Provider", () => {
    const llm = getModel("huggingface", "moonshotai/Kimi-K2.5");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.TOGETHER_API_KEY)("Together AI Provider", () => {
    const llm = getModel("together", "moonshotai/Kimi-K2.6");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.ZAI_API_KEY)("zAI Provider", () => {
    const llm = getModel("zai", "glm-4.5-air");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.MISTRAL_API_KEY)("Mistral Provider", () => {
    const llm = getModel("mistral", "devstral-medium-latest");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.MINIMAX_API_KEY)("MiniMax Provider", () => {
    const llm = getModel("minimax", "MiniMax-M2.7");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.KIMI_API_KEY)("Kimi For Coding Provider", () => {
    const llm = getModel("kimi-coding", "kimi-for-coding");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.AI_GATEWAY_API_KEY)("Vercel AI Gateway Provider", () => {
    const llm = getModel("vercel-ai-gateway", "google/gemini-2.5-flash");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.XIAOMI_API_KEY)("Xiaomi MiMo (API billing) Provider", () => {
    const llm = getModel("xiaomi", "mimo-v2.5-pro");

    // Xiaomi limitation: Xiaomi's Anthropic-compatible stream does not populate
    // usage in the message_start event as Anthropic does. Usage only
    // arrives at message_stop. Aborting mid-stream therefore loses input/output
    // token counts. Non-streaming usage works (see total-tokens.test.ts).
    // Re-enable once upstream sends usage in message_start.
    it.skipIf(true)(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_CN_API_KEY)(
    "Xiaomi MiMo Token Plan (CN) Provider",
    () => {
      const llm = getModel("xiaomi-token-plan-cn", "mimo-v2.5-pro");

      // Xiaomi limitation: see the API-billing block above. The same upstream streaming
      // usage limitation applies to Token Plan endpoints.
      it.skipIf(true)(
        "should include token stats when aborted mid-stream",
        { retry: 3, timeout: 30000 },
        async () => {
          await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
        },
      );
    },
  );

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_AMS_API_KEY)(
    "Xiaomi MiMo Token Plan (AMS) Provider",
    () => {
      const llm = getModel("xiaomi-token-plan-ams", "mimo-v2.5-pro");

      // Xiaomi limitation: see the API-billing block above. The same upstream streaming
      // usage limitation applies to Token Plan endpoints.
      it.skipIf(true)(
        "should include token stats when aborted mid-stream",
        { retry: 3, timeout: 30000 },
        async () => {
          await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
        },
      );
    },
  );

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_SGP_API_KEY)(
    "Xiaomi MiMo Token Plan (SGP) Provider",
    () => {
      const llm = getModel("xiaomi-token-plan-sgp", "mimo-v2.5-pro");

      // Xiaomi limitation: see the API-billing block above. The same upstream streaming
      // usage limitation applies to Token Plan endpoints.
      it.skipIf(true)(
        "should include token stats when aborted mid-stream",
        { retry: 3, timeout: 30000 },
        async () => {
          await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
        },
      );
    },
  );

  describe.skipIf(!process.env.QWEN_TOKEN_PLAN_API_KEY)("Qwen Token Plan Provider", () => {
    const llm = getModel("qwen-token-plan", "qwen3.7-max");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!process.env.QWEN_TOKEN_PLAN_CN_API_KEY)("Qwen Token Plan (CN) Provider", () => {
    const llm = getModel("qwen-token-plan-cn", "qwen3.7-max");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });

  // =========================================================================
  // OAuth-based providers (credentials from ~/.sypi/auth.json)
  // =========================================================================

  describe("Anthropic API-key provider", () => {
    const llm = getModel("anthropic", "claude-sonnet-4-6");

    it.skipIf(!anthropicApiKey)(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm, { apiKey: anthropicApiKey })).resolves.toBeUndefined();
      },
    );
  });

  describe("GitHub Copilot Provider", () => {
    it.skipIf(!githubCopilotToken)(
      "claude-haiku-4.5 - should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        const llm = getModel("github-copilot", "claude-haiku-4.5");
        await expect(
          testTokensOnAbort(llm, { apiKey: githubCopilotToken }),
        ).resolves.toBeUndefined();
      },
    );

    it.skipIf(!githubCopilotToken)(
      "claude-sonnet-4 - should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        const llm = getModel("github-copilot", "claude-sonnet-4.6");
        await expect(
          testTokensOnAbort(llm, { apiKey: githubCopilotToken }),
        ).resolves.toBeUndefined();
      },
    );
  });

  describe("OpenAI Codex Provider", () => {
    it.skipIf(!openaiCodexToken)(
      "gpt-5.5 - should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        const llm = getModel("openai-codex", "gpt-5.5");
        await expect(testTokensOnAbort(llm, { apiKey: openaiCodexToken })).resolves.toBeUndefined();
      },
    );
  });

  describe.skipIf(!hasBedrockCredentials())("Amazon Bedrock Provider", () => {
    const llm = getModel("amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0");

    it(
      "should include token stats when aborted mid-stream",
      { retry: 3, timeout: 30000 },
      async () => {
        await expect(testTokensOnAbort(llm)).resolves.toBeUndefined();
      },
    );
  });
});
