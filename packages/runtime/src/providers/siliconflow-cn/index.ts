import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const siliconflowCnProvider = defineChatProvider({
  id: "siliconflow-cn",
  label: "SiliconFlow (China)",
  endpoint: "https://api.siliconflow.cn/v1/chat/completions",
  modelsUrl: "https://api.siliconflow.cn/v1/models",
  transport: "json",
  options: { service: "siliconflow-cn" },
  auth: { envKeys: ["SILICONFLOW_CN_API_KEY"], key: "required" },
  models: [
    builtInModel("deepseek-ai/DeepSeek-V4-Pro", { name: "DeepSeek V4 Pro" }),
    builtInModel("zai-org/GLM-5.1", { name: "GLM-5.1" }),
  ],
  quirks: [
    "answers are read as one JSON document (no streaming)",
    "reasoning controls and reasoning fields are unsupported",
  ],
});
