import { builtInModel, effortLadder } from "../_shared/chat-provider.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

/** xAI over the Responses wire; the Chat Completions route for the same host is `xai`. */
export const xaiResponsesProvider = defineNativeProvider({
  id: "xai-responses",
  label: "xAI (Responses)",
  wire: "responses",
  kind: "xai-responses",
  endpoint: "https://api.x.ai/v1/responses",
  modelsUrl: "https://api.x.ai/v1/models",
  auth: { envKeys: ["XAI_API_KEY"], key: "required" },
  models: [builtInModel("grok-4.6", { name: "Grok 4.6", reasoning: effortLadder("low", "high") })],
  quirks: [
    "function tools are sent without strict mode",
    "stateless requests that ask for encrypted reasoning; only store:false is accepted",
  ],
});
