/**
 * Test totalTokens field across all providers.
 *
 * totalTokens represents the total number of tokens processed by the LLM,
 * including input (with cache) and output (with thinking). This is the
 * base for calculating context size for the next request.
 *
 * - OpenAI Completions: Uses native total_tokens field
 * - OpenAI Responses: Uses native total_tokens field
 * - Google: Uses native totalTokenCount field
 * - Anthropic: Computed as input + output + cacheRead + cacheWrite
 * - Other OpenAI-compatible providers: Uses native total_tokens field
 */

import { describe, expect, it } from "vitest";
import { complete, getModel } from "../src/compat.ts";
import type { Api, Context, Model, StreamOptions, Usage } from "../src/types.ts";
import { hasAzureOpenAICredentials, resolveAzureDeploymentName } from "./azure-utils.ts";
import { hasBedrockCredentials } from "./bedrock-utils.ts";
import {
  hasCloudflareAiGatewayCredentials,
  hasCloudflareWorkersAICredentials,
} from "./cloudflare-utils.ts";
import { resolveApiKey } from "./oauth.ts";

/**
 * Test totalTokens field across all providers.
 *
 * totalTokens represents the total number of tokens processed by the LLM,
 * including input (with cache) and output (with thinking). This is the
 * base for calculating context size for the next request.
 *
 * - OpenAI Completions: Uses native total_tokens field
 * - OpenAI Responses: Uses native total_tokens field
 * - Google: Uses native totalTokenCount field
 * - Anthropic: Computed as input + output + cacheRead + cacheWrite
 * - Other OpenAI-compatible providers: Uses native total_tokens field
 */

type StreamOptionsWithExtras = StreamOptions & Record<string, unknown>;

// Resolve OAuth tokens at module level (async, runs before tests)
const oauthTokens = await Promise.all([
  resolveApiKey("anthropic"),
  resolveApiKey("github-copilot"),
  resolveApiKey("openai-codex"),
]);
const [anthropicApiKey, githubCopilotToken, openaiCodexToken] = oauthTokens;

// Generate a long system prompt to trigger caching (>2k bytes for most providers)
const LONG_SYSTEM_PROMPT = `You are a helpful assistant. Be concise in your responses.

Here is some additional context that makes this system prompt long enough to trigger caching:

${Array(50)
  .fill(
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.",
  )
  .join("\n\n")}

Remember: Always be helpful and concise.`;

async function testTotalTokensWithCache<TApi extends Api>(
  llm: Model<TApi>,
  options: StreamOptionsWithExtras = {},
): Promise<{ first: Usage; second: Usage }> {
  // First request - no cache
  const context1: Context = {
    systemPrompt: LONG_SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: "What is 2 + 2? Reply with just the number.",
        timestamp: Date.now(),
      },
    ],
  };

  const response1 = await complete(llm, context1, options);
  expect(response1.stopReason).toBe("stop");

  // Second request - should trigger cache read (same system prompt, add conversation)
  const context2: Context = {
    systemPrompt: LONG_SYSTEM_PROMPT,
    messages: [
      ...context1.messages,
      response1, // Include previous assistant response
      {
        role: "user",
        content: "What is 3 + 3? Reply with just the number.",
        timestamp: Date.now(),
      },
    ],
  };

  const response2 = await complete(llm, context2, options);
  expect(response2.stopReason).toBe("stop");

  return { first: response1.usage, second: response2.usage };
}

function totalTokensEqualsComponents(usage: Usage): boolean {
  return usage.totalTokens === usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

describe("totalTokens field", () => {
  // =========================================================================
  // Anthropic
  // =========================================================================

  describe.skipIf(!process.env.ANTHROPIC_API_KEY)("Anthropic (API Key)", () => {
    it(
      "claude-sonnet-4-5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("anthropic", "claude-sonnet-4-5");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.ANTHROPIC_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);

        // Anthropic should have cache activity
        const hasCache = second.cacheRead > 0 || second.cacheWrite > 0 || first.cacheWrite > 0;
        expect(hasCache).toBe(true);
      },
    );
  });

  describe("Anthropic (API Key)", () => {
    it.skipIf(!anthropicApiKey)(
      "claude-sonnet-4 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("anthropic", "claude-sonnet-4-6");

        const { first, second } = await testTotalTokensWithCache(llm, { apiKey: anthropicApiKey });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);

        // Anthropic should have cache activity
        const hasCache = second.cacheRead > 0 || second.cacheWrite > 0 || first.cacheWrite > 0;
        expect(hasCache).toBe(true);
      },
    );
  });

  // =========================================================================
  // OpenAI
  // =========================================================================

  describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Completions", () => {
    it(
      "gpt-4o-mini - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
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

        const { first, second } = await testTotalTokensWithCache(llm);

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  describe.skipIf(!process.env.OPENAI_API_KEY)("OpenAI Responses", () => {
    it(
      "claude-haiku-4.5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openai", "gpt-4o");

        const { first, second } = await testTotalTokensWithCache(llm);

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  describe.skipIf(!hasAzureOpenAICredentials())("Azure OpenAI Responses", () => {
    it(
      "gpt-4o-mini - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("azure-openai-responses", "gpt-4o-mini");
        const azureDeploymentName = resolveAzureDeploymentName(llm.id);
        const azureOptions = azureDeploymentName ? { azureDeploymentName } : {};

        const { first, second } = await testTotalTokensWithCache(llm, azureOptions);

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Google
  // =========================================================================

  describe.skipIf(!process.env.GEMINI_API_KEY)("Google", () => {
    it(
      "gemini-2.0-flash - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("google", "gemini-2.0-flash");

        const { first, second } = await testTotalTokensWithCache(llm);

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // xAI
  // =========================================================================

  describe.skipIf(!process.env.XAI_API_KEY)("xAI", () => {
    it(
      "grok-4.3 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("xai", "grok-4.3");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.XAI_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Groq
  // =========================================================================

  describe.skipIf(!process.env.GROQ_API_KEY)("Groq", () => {
    it(
      "openai/gpt-oss-120b - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("groq", "openai/gpt-oss-120b");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.GROQ_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Cerebras
  // =========================================================================

  describe.skipIf(!process.env.CEREBRAS_API_KEY)("Cerebras", () => {
    it(
      "gpt-oss-120b - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("cerebras", "gpt-oss-120b");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.CEREBRAS_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Cloudflare Workers AI
  // =========================================================================

  describe.skipIf(!hasCloudflareWorkersAICredentials())("Cloudflare Workers AI", () => {
    it(
      "@cf/moonshotai/kimi-k2.6 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("cloudflare-workers-ai", "@cf/moonshotai/kimi-k2.6");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.CLOUDFLARE_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Cloudflare AI Gateway
  // =========================================================================

  describe.skipIf(!hasCloudflareAiGatewayCredentials())("Cloudflare AI Gateway", () => {
    it(
      "workers-ai/@cf/moonshotai/kimi-k2.6 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("cloudflare-ai-gateway", "workers-ai/@cf/moonshotai/kimi-k2.6");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.CLOUDFLARE_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Hugging Face
  // =========================================================================

  describe.skipIf(!process.env.HF_TOKEN)("Hugging Face", () => {
    it(
      "Kimi-K2.5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("huggingface", "moonshotai/Kimi-K2.5");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.HF_TOKEN,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Together AI
  // =========================================================================

  describe.skipIf(!process.env.TOGETHER_API_KEY)("Together AI", () => {
    it(
      "Kimi-K2.6 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("together", "moonshotai/Kimi-K2.6");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.TOGETHER_API_KEY,
          reasoningEffort: "high",
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // z.ai
  // =========================================================================

  describe.skipIf(!process.env.ZAI_API_KEY)("z.ai", () => {
    it(
      "glm-4.5-air - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("zai", "glm-4.5-air");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.ZAI_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Mistral
  // =========================================================================

  describe.skipIf(!process.env.MISTRAL_API_KEY)("Mistral", () => {
    it(
      "devstral-medium-latest - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("mistral", "devstral-medium-latest");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.MISTRAL_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // MiniMax
  // =========================================================================

  describe.skipIf(!process.env.MINIMAX_API_KEY)("MiniMax", () => {
    it(
      "MiniMax-M2.7 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("minimax", "MiniMax-M2.7");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.MINIMAX_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Xiaomi MiMo
  // =========================================================================

  describe.skipIf(!process.env.XIAOMI_API_KEY)("Xiaomi MiMo (API billing)", () => {
    it(
      "mimo-v2.5-pro - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("xiaomi", "mimo-v2.5-pro");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.XIAOMI_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Xiaomi MiMo Token Plan CN
  // =========================================================================

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_CN_API_KEY)("Xiaomi MiMo Token Plan (CN)", () => {
    it(
      "mimo-v2.5-pro - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("xiaomi-token-plan-cn", "mimo-v2.5-pro");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.XIAOMI_TOKEN_PLAN_CN_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Xiaomi MiMo Token Plan AMS
  // =========================================================================

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_AMS_API_KEY)(
    "Xiaomi MiMo Token Plan (AMS)",
    () => {
      it(
        "mimo-v2.5-pro - should return totalTokens equal to sum of components",
        { retry: 3, timeout: 60000 },
        async () => {
          const llm = getModel("xiaomi-token-plan-ams", "mimo-v2.5-pro");

          const { first, second } = await testTotalTokensWithCache(llm, {
            apiKey: process.env.XIAOMI_TOKEN_PLAN_AMS_API_KEY,
          });

          expect(totalTokensEqualsComponents(first)).toBe(true);
          expect(totalTokensEqualsComponents(second)).toBe(true);
        },
      );
    },
  );

  // =========================================================================
  // Xiaomi MiMo Token Plan SGP
  // =========================================================================

  describe.skipIf(!process.env.XIAOMI_TOKEN_PLAN_SGP_API_KEY)(
    "Xiaomi MiMo Token Plan (SGP)",
    () => {
      it(
        "mimo-v2.5-pro - should return totalTokens equal to sum of components",
        { retry: 3, timeout: 60000 },
        async () => {
          const llm = getModel("xiaomi-token-plan-sgp", "mimo-v2.5-pro");

          const { first, second } = await testTotalTokensWithCache(llm, {
            apiKey: process.env.XIAOMI_TOKEN_PLAN_SGP_API_KEY,
          });

          expect(totalTokensEqualsComponents(first)).toBe(true);
          expect(totalTokensEqualsComponents(second)).toBe(true);
        },
      );
    },
  );

  // =========================================================================
  // Qwen Token Plan
  // =========================================================================

  describe.skipIf(!process.env.QWEN_TOKEN_PLAN_API_KEY)("Qwen Token Plan", () => {
    it(
      "qwen3.7-max - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("qwen-token-plan", "qwen3.7-max");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.QWEN_TOKEN_PLAN_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Qwen Token Plan CN
  // =========================================================================

  describe.skipIf(!process.env.QWEN_TOKEN_PLAN_CN_API_KEY)("Qwen Token Plan (CN)", () => {
    it(
      "qwen3.7-max - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("qwen-token-plan-cn", "qwen3.7-max");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.QWEN_TOKEN_PLAN_CN_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Kimi For Coding
  // =========================================================================

  describe.skipIf(!process.env.KIMI_API_KEY)("Kimi For Coding", () => {
    it(
      "kimi-for-coding - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("kimi-coding", "kimi-for-coding");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.KIMI_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // Vercel AI Gateway
  // =========================================================================

  describe.skipIf(!process.env.AI_GATEWAY_API_KEY)("Vercel AI Gateway", () => {
    it(
      "google/gemini-2.5-flash - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("vercel-ai-gateway", "google/gemini-2.5-flash");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.AI_GATEWAY_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // OpenRouter - Multiple backend providers
  // =========================================================================

  describe.skipIf(!process.env.OPENROUTER_API_KEY)("OpenRouter", () => {
    it(
      "anthropic/claude-sonnet-4 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openrouter", "anthropic/claude-sonnet-4");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.OPENROUTER_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );

    it(
      "deepseek/deepseek-chat - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openrouter", "deepseek/deepseek-chat");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.OPENROUTER_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );

    it(
      "mistralai/mistral-small-3.2-24b-instruct - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openrouter", "mistralai/mistral-small-3.2-24b-instruct");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.OPENROUTER_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );

    it(
      "google/gemini-2.5-flash - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openrouter", "google/gemini-2.5-flash");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.OPENROUTER_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );

    it(
      "deepseek/deepseek-chat - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openrouter", "deepseek/deepseek-chat");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: process.env.OPENROUTER_API_KEY,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // GitHub Copilot (OAuth)
  // =========================================================================

  describe("GitHub Copilot (OAuth)", () => {
    it.skipIf(!githubCopilotToken)(
      "claude-haiku-4.5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("github-copilot", "claude-haiku-4.5");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: githubCopilotToken,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );

    it.skipIf(!githubCopilotToken)(
      "claude-sonnet-4 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("github-copilot", "claude-sonnet-4.6");

        const { first, second } = await testTotalTokensWithCache(llm, {
          apiKey: githubCopilotToken,
        });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // =========================================================================

  // =========================================================================
  // =========================================================================

  describe.skipIf(!hasBedrockCredentials())("Amazon Bedrock", () => {
    it(
      "claude-sonnet-4-5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0");

        const { first, second } = await testTotalTokensWithCache(llm);

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });

  // =========================================================================
  // OpenAI Codex (OAuth)
  // =========================================================================

  describe("OpenAI Codex (OAuth)", () => {
    it.skipIf(!openaiCodexToken)(
      "gpt-5.5 - should return totalTokens equal to sum of components",
      { retry: 3, timeout: 60000 },
      async () => {
        const llm = getModel("openai-codex", "gpt-5.5");

        const { first, second } = await testTotalTokensWithCache(llm, { apiKey: openaiCodexToken });

        expect(totalTokensEqualsComponents(first)).toBe(true);
        expect(totalTokensEqualsComponents(second)).toBe(true);
      },
    );
  });
});
