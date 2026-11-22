import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const xaiProvider = defineChatProvider({
  id: "xai",
  label: "xAI",
  endpoint: "https://api.x.ai/v1/chat/completions",
  modelsUrl: "https://api.x.ai/v1/models",
  options: { service: "xai" },
  auth: { envKeys: ["XAI_API_KEY"], key: "required" },
  models: [
    builtInModel("grok-4.6", { name: "Grok 4.6", reasoning: effortLadder("low", "high") }),
    builtInModel("grok-code-fast-1", { name: "Grok Code Fast 1", contextWindow: 256_000 }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning_content and is replayed under the same field",
    "function tools are sent without strict mode; the final usage chunk is requested",
  ],
});
