import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

export const ollamaCloudProvider = defineChatProvider({
  id: "ollama-cloud",
  label: "Ollama Cloud",
  endpoint: "https://ollama.com/v1/chat/completions",
  modelsUrl: "https://ollama.com/v1/models",
  options: { service: "ollama-cloud" },
  auth: { envKeys: ["OLLAMA_CLOUD_API_KEY", "OLLAMA_API_KEY"], key: "required" },
  models: [
    builtInModel("gpt-oss:120b", {
      name: "GPT-OSS 120B",
      reasoning: effortLadder("low", "medium", "high"),
    }),
    builtInModel("glm-5.1", { name: "GLM-5.1" }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning; thinking is not replayed in history by older deployments",
    "no output-token cap is ever sent",
  ],
});
