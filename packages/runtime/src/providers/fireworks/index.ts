import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";
import { parseFireworksModels } from "../_shared/openai-models.ts";

export const fireworksProvider = defineChatProvider({
  id: "fireworks",
  label: "Fireworks",
  endpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
  // Serverless chat models only; the first page is enough for a picker.
  modelsUrl:
    "https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200",
  parseModels: parseFireworksModels,
  options: { service: "fireworks" },
  auth: { envKeys: ["FIREWORKS_API_KEY"], key: "required" },
  models: [
    builtInModel("accounts/fireworks/models/gpt-oss-120b", {
      name: "GPT-OSS 120B",
      contextWindow: 131_072,
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("accounts/fireworks/models/deepseek-v3p1", { name: "DeepSeek V3.1" }),
    builtInModel("accounts/fireworks/models/kimi-k2-instruct-0905", { name: "Kimi K2 0905" }),
  ],
  quirks: [
    "model ids are full accounts/<owner>/models/<id> paths",
    "reasoning_effort and reasoning_history are optional request fields; reasoning streams in reasoning_content",
    "the final usage chunk is requested; listing is one page of serverless models",
  ],
});
