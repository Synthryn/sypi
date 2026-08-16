import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { createProvider, type Provider } from "../models.ts";
import { MINIMAX_CODE_CN_MODELS } from "./minimax-code-cn.models.ts";
import { minimaxTokenPlanAuth } from "./minimax-token-plan-auth.ts";

export function minimaxCodeCnProvider(): Provider<"openai-completions"> {
  return createProvider({
    id: "minimax-code-cn",
    name: "MiniMax Token Plan (China)",
    baseUrl: "https://api.minimaxi.com/v1",
    auth: {
      apiKey: minimaxTokenPlanAuth(
        "MiniMax Token Plan CN API key",
        "MINIMAX_CODE_CN_API_KEY",
        "https://platform.minimaxi.com/subscribe/token-plan",
      ),
    },
    models: Object.values(MINIMAX_CODE_CN_MODELS),
    api: openAICompletionsApi(),
  });
}
