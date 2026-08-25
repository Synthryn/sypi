import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { createProvider, type Provider } from "../models.ts";
import { MINIMAX_CODE_MODELS } from "./minimax-code.models.ts";
import { minimaxTokenPlanAuth } from "./minimax-token-plan-auth.ts";

export function minimaxCodeProvider(): Provider<"openai-completions"> {
  return createProvider({
    id: "minimax-code",
    name: "MiniMax Token Plan (International)",
    baseUrl: "https://api.minimax.io/v1",
    auth: {
      apiKey: minimaxTokenPlanAuth(
        "MiniMax Token Plan API key",
        "MINIMAX_CODE_API_KEY",
        "https://platform.minimax.io/subscribe/token-plan",
      ),
    },
    models: Object.values(MINIMAX_CODE_MODELS),
    api: openAICompletionsApi(),
  });
}
