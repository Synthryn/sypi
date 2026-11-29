import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const xiaomiProvider = defineChatProvider({
  id: "xiaomi",
  label: "Xiaomi MiMo",
  endpoint: "https://api.xiaomimimo.com/v1/chat/completions",
  modelsUrl: "https://api.xiaomimimo.com/v1/models",
  options: { service: "xiaomi" },
  auth: { envKeys: ["XIAOMI_API_KEY"], key: "required" },
  models: [builtInModel("mimo-v2-flash", { name: "MiMo V2 Flash" })],
  quirks: ["reasoning streams in delta.reasoning_content"],
});
