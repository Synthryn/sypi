import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { envApiKeyAuth } from "../auth/helpers.ts";
import { createProvider, defineProviderDeclarations, type Provider } from "../models.ts";
import { CEREBRAS_MODELS } from "./cerebras.models.ts";

const cerebrasCatalog = {
  envVars: ["CEREBRAS_API_KEY"],
  baseUrl: "https://api.cerebras.ai/v1",
  models: Object.values(CEREBRAS_MODELS),
  api: openAICompletionsApi(),
} as const;

const cerebrasDeclarations = defineProviderDeclarations({
  catalog: { cerebras: cerebrasCatalog },
  auth: {
    cerebras: {
      name: "Cerebras",
      auth: { apiKey: envApiKeyAuth("Cerebras API key", cerebrasCatalog.envVars) },
    },
  },
});

export function cerebrasProvider(): Provider<"openai-completions"> {
  const catalog = cerebrasDeclarations.catalog.cerebras;
  const auth = cerebrasDeclarations.auth.cerebras;
  return createProvider({
    id: "cerebras",
    name: auth.name,
    baseUrl: catalog.baseUrl,
    auth: auth.auth,
    models: catalog.models,
    api: catalog.api,
  });
}
