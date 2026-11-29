import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const zenmuxProvider = defineChatProvider({
  id: "zenmux",
  label: "ZenMux",
  endpoint: "https://zenmux.ai/api/v1/chat/completions",
  modelsUrl: "https://zenmux.ai/api/v1/models",
  options: { service: "zenmux" },
  auth: { envKeys: ["ZENMUX_API_KEY"], key: "required" },
  models: [
    builtInModel("anthropic/claude-sonnet-4.5", { name: "Claude Sonnet 4.5" }),
    builtInModel("openai/gpt-5", { name: "GPT-5" }),
  ],
  quirks: ["an aggregator: model ids span vendors and the listing is authoritative"],
});
