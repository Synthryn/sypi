import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const qianfanProvider = defineChatProvider({
  id: "qianfan",
  label: "Baidu Qianfan",
  endpoint: "https://qianfan.baidubce.com/v2/chat/completions",
  modelsUrl: "https://qianfan.baidubce.com/v2/models",
  options: { service: "qianfan" },
  auth: { envKeys: ["QIANFAN_API_KEY"], key: "required" },
  models: [
    builtInModel("deepseek-v3.2", {
      name: "DeepSeek V3.2",
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("ernie-4.5-turbo-128k", { name: "ERNIE 4.5 Turbo", contextWindow: 131_072 }),
  ],
  quirks: [
    "endpoint root is /v2, not /v1",
    "a listing may deny a model the key cannot use; reasoning streams in delta.reasoning_content",
  ],
});
