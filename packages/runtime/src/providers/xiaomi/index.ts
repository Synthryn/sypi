import { defineChatProvider } from "../_shared/chat-provider.ts";

export const xiaomiProvider = defineChatProvider({
  id: "xiaomi",
  label: "Xiaomi MiMo",
  endpoint: "https://api.xiaomimimo.com/v1/chat/completions",
  modelsUrl: "https://api.xiaomimimo.com/v1/models",
  options: { service: "xiaomi" },
  auth: { envKeys: ["XIAOMI_API_KEY"], key: "required" },
  defaultModel: "mimo-v2-flash",
  quirks: ["reasoning streams in delta.reasoning_content"],
});
