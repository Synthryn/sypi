import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const nebiusProvider = defineChatProvider({
  id: "nebius",
  label: "Nebius Token Factory",
  endpoint: "https://api.tokenfactory.nebius.com/v1/chat/completions",
  modelsUrl: "https://api.tokenfactory.nebius.com/v1/models",
  options: { service: "nebius" },
  auth: { envKeys: ["NEBIUS_API_KEY"], key: "required" },
  models: [builtInModel("moonshotai/Kimi-K2-Instruct", { name: "Kimi K2 Instruct" })],
  quirks: ["reasoning streams in delta.reasoning_content"],
});
