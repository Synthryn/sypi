import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const basetenProvider = defineChatProvider({
  id: "baseten",
  label: "Baseten",
  endpoint: "https://inference.baseten.co/v1/chat/completions",
  modelsUrl: "https://inference.baseten.co/v1/models",
  options: { service: "baseten" },
  auth: { envKeys: ["BASETEN_API_KEY"], key: "required" },
  models: [
    builtInModel("moonshotai/Kimi-K2.7-Code", { name: "Kimi K2.7 Code" }),
    builtInModel("moonshotai/Kimi-K3", {
      name: "Kimi K3",
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("openai/gpt-oss-120b", {
      name: "GPT-OSS 120B",
      reasoning: effortLadder("high", "max"),
    }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning_content",
    "the listing is authoritative; an entry's effort ladder is model-specific",
  ],
});
