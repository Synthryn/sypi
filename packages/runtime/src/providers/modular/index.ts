import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

/** Modular Cloud shared endpoints: https://docs.modular.com/inference/text and https://docs.modular.com/models */
export const modularProvider = defineChatProvider({
  id: "modular",
  label: "Modular Cloud",
  endpoint: "https://api.modular.com/v1/chat/completions",
  modelsUrl: "https://api.modular.com/v1/models",
  options: { service: "modular" },
  auth: { envKeys: ["MODULAR_API_KEY"], key: "required" },
  models: [
    builtInModel("deepseek/deepseek-v4.1-flash-1017", {
      name: "DeepSeek V4.1 Flash 1017",
      contextWindow: 1_000_000,
      vision: true,
    }),
    builtInModel("zai-org/glm-5.3", { name: "GLM 5.3", contextWindow: 1_000_000 }),
    builtInModel("MiniMaxAI/MiniMax-M3.1-Flash", {
      name: "MiniMax M3.1 Flash",
      contextWindow: 1_000_000,
      vision: true,
    }),
    builtInModel("qwen/qwen3.8-27b", { name: "Qwen3.8 27B", contextWindow: 256_000, vision: true }),
    builtInModel("google/gemma-4-31b-it", {
      name: "Gemma 4 31B",
      contextWindow: 256_000,
      vision: true,
    }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning; delta.reasoning_content is accepted too",
    "the reasoning switch is a nested reasoning object on this host, which the route does not send; the model default applies",
    "image and video generation models are listed by the host but are not chat models",
  ],
});
