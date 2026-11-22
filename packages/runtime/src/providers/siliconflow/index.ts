import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const siliconflowProvider = defineChatProvider({
  id: "siliconflow",
  label: "SiliconFlow",
  endpoint: "https://api.siliconflow.com/v1/chat/completions",
  modelsUrl: "https://api.siliconflow.com/v1/models",
  options: { service: "siliconflow" },
  auth: { envKeys: ["SILICONFLOW_API_KEY"], key: "required" },
  models: [
    builtInModel("zai-org/GLM-5.1", { name: "GLM-5.1" }),
    builtInModel("Qwen/Qwen3-235B-A22B-Thinking-2507", { name: "Qwen3 235B Thinking" }),
  ],
  quirks: [
    "international endpoint; the China endpoint is the separate siliconflow-cn provider",
    "reasoning streams in delta.reasoning_content; the listing is authoritative once reachable",
  ],
});
