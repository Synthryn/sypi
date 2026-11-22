import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const deepseekProvider = defineChatProvider({
  id: "deepseek",
  label: "DeepSeek",
  // The host serves chat without a /v1 prefix.
  endpoint: "https://api.deepseek.com/chat/completions",
  modelsUrl: "https://api.deepseek.com/models",
  options: { service: "deepseek" },
  auth: { envKeys: ["DEEPSEEK_API_KEY"], key: "required" },
  models: [
    builtInModel("deepseek-v4-pro", {
      name: "DeepSeek V4 Pro",
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("deepseek-chat", { name: "DeepSeek Chat", contextWindow: 131_072 }),
    builtInModel("deepseek-reasoner", {
      name: "DeepSeek Reasoner",
      contextWindow: 131_072,
      reasoning: effortLadder("low", "high", "max"),
    }),
  ],
  quirks: [
    "requests carry thinking {type} and reasoning_effort (high by default, none when off)",
    "reasoning_content is required when thinking is on and replayed in history",
  ],
});
