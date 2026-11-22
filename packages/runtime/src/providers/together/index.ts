import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const togetherProvider = defineChatProvider({
  id: "together",
  label: "Together AI",
  endpoint: "https://api.together.ai/v1/chat/completions",
  // The listing is a bare JSON array, not {data: []}.
  modelsUrl: "https://api.together.xyz/v1/models",
  options: { service: "together" },
  auth: { envKeys: ["TOGETHER_API_KEY"], key: "required" },
  models: [
    builtInModel("moonshotai/Kimi-K2.7-Code", { name: "Kimi K2.7 Code" }),
    builtInModel("openai/gpt-oss-120b", { name: "GPT-OSS 120B", contextWindow: 131_072 }),
    builtInModel("deepseek-ai/DeepSeek-V3.1", { name: "DeepSeek V3.1" }),
  ],
  quirks: [
    "reasoning fields in chunks, choices or deltas are refused (fail closed)",
    "function tools are sent without strict mode; no stream_options and no reasoning controls",
    "the model listing is a bare array whose entries carry type and per-million pricing",
  ],
});
