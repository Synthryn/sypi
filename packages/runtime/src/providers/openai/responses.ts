import { defineNativeProvider } from "../_shared/native-provider.ts";

/** The OpenAI API with a pasted key; the plan-billed route is `openai-codex`, not this. */
export const openaiResponsesProvider = defineNativeProvider({
  id: "responses",
  label: "OpenAI API (Responses)",
  wire: "responses",
  endpoint: "https://api.openai.com/v1/responses",
  modelsUrl: "https://api.openai.com/v1/models",
  auth: { envKeys: ["OPENAI_API_KEY"], key: "required" },
  defaultModel: "gpt-6.2-sol",
  catalogs: { "models.dev": "openai", "pi.dev": "openai", openrouter: "openai" },
  quirks: [
    "stateless Responses: requests carry the whole conversation and ask for encrypted reasoning",
    "the key is sent as a bearer token; the listing is every model the key can see, not only chat models",
  ],
});
