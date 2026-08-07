import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, type Provider } from "../models.ts";
import { MOONSHOTAI_CN_MODELS } from "./moonshotai-cn.models.ts";

export function moonshotaiCnProvider(): Provider<"openai-completions"> {
  return createProvider({
    id: "moonshotai-cn",
    name: "Moonshot AI CN",
    baseUrl: "https://api.moonshot.cn/v1",
    // A key issued by api.moonshot.ai is not valid here, so the China endpoint
    // reads its own variable and never falls back to the global one.
    auth: { apiKey: envApiKeyAuth("Moonshot AI CN API key", ["MOONSHOT_CN_API_KEY"]) },
    models: Object.values(MOONSHOTAI_CN_MODELS),
    api: openAICompletionsApi(),
  });
}
