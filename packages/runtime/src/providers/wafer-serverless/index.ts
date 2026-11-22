import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const waferServerlessProvider = defineChatProvider({
  id: "wafer-serverless",
  label: "Wafer Serverless",
  endpoint: "https://pass.wafer.ai/v1/chat/completions",
  modelsUrl: "https://pass.wafer.ai/v1/models",
  options: { service: "wafer-serverless" },
  auth: { envKeys: ["WAFER_SERVERLESS_API_KEY"], key: "required" },
  models: [
    builtInModel("GLM-5.1", { name: "GLM-5.1", reasoning: effortLadder("low", "medium", "high") }),
    builtInModel("DeepSeek-V4-Pro", { name: "DeepSeek V4 Pro" }),
  ],
  quirks: [
    "listing entries wrap capabilities in a wafer envelope; context comes from wafer.context_length",
    "reasoning streams in delta.reasoning_content; pay-as-you-go keys only",
  ],
});
