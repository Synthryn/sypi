import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const groqProvider = defineChatProvider({
  id: "groq",
  label: "Groq",
  endpoint: "https://api.groq.com/openai/v1/chat/completions",
  modelsUrl: "https://api.groq.com/openai/v1/models",
  options: { service: "groq" },
  auth: { envKeys: ["GROQ_API_KEY"], key: "required" },
  models: [
    builtInModel("openai/gpt-oss-120b", {
      name: "GPT-OSS 120B",
      contextWindow: 131_072,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("openai/gpt-oss-20b", {
      name: "GPT-OSS 20B",
      contextWindow: 131_072,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("qwen/qwen3.8-27b", {
      name: "Qwen 3.8 27B",
      reasoning: effortLadder("none", "default", "low", "medium", "high"),
    }),
  ],
  quirks: [
    "only models with a documented reasoning contract are accepted",
    "reasoning streams in delta.reasoning (null is tolerated); reasoning_format applies to Qwen only",
    "assistant history may carry reasoning; reasoning_content is never sent",
  ],
});
