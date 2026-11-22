import { builtInModel } from "../_shared/chat-provider.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";
import { reasoningLevels } from "../_shared/model-info.ts";

const gpt = (id: string, name: string, contextWindow: number) =>
  builtInModel(id, {
    name,
    contextWindow,
    vision: true,
    reasoning: reasoningLevels("responses", id),
  });

/** The OpenAI API with a pasted key; the plan-billed route is `openai-codex`, not this. */
export const openaiResponsesProvider = defineNativeProvider({
  id: "responses",
  label: "OpenAI API (Responses)",
  wire: "responses",
  endpoint: "https://api.openai.com/v1/responses",
  modelsUrl: "https://api.openai.com/v1/models",
  auth: { envKeys: ["OPENAI_API_KEY"], key: "required" },
  models: [gpt("gpt-5.2", "GPT-5.2", 400_000), gpt("gpt-5.1", "GPT-5.1", 400_000)],
  quirks: [
    "stateless Responses: requests carry the whole conversation and ask for encrypted reasoning",
    "the key is sent as a bearer token; the listing is every model the key can see, not only chat models",
  ],
});
