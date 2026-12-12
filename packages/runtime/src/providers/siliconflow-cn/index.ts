import { defineChatProvider } from "../_shared/chat-provider.ts";

export const siliconflowCnProvider = defineChatProvider({
  id: "siliconflow-cn",
  label: "SiliconFlow (China)",
  endpoint: "https://api.siliconflow.cn/v1/chat/completions",
  modelsUrl: "https://api.siliconflow.cn/v1/models",
  transport: "json",
  options: { service: "siliconflow-cn" },
  auth: { envKeys: ["SILICONFLOW_CN_API_KEY"], key: "required" },
  defaultModel: "deepseek-ai/DeepSeek-V4-Pro",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "answers are read as one JSON document (no streaming)",
    "reasoning controls and reasoning fields are unsupported",
  ],
});
