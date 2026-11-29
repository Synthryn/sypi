import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const chutesProvider = defineChatProvider({
  id: "chutes",
  label: "Chutes",
  endpoint: "https://llm.chutes.ai/v1/chat/completions",
  modelsUrl: "https://llm.chutes.ai/v1/models",
  options: { service: "chutes" },
  auth: { envKeys: ["CHUTES_API_KEY"], key: "required" },
  models: [
    builtInModel("deepseek-ai/DeepSeek-V3.1", { name: "DeepSeek V3.1" }),
    builtInModel("moonshotai/Kimi-K2-Instruct", { name: "Kimi K2 Instruct" }),
  ],
  quirks: ["a decentralised inference marketplace; the listing is authoritative"],
});
