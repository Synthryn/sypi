import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const sambanovaProvider = defineChatProvider({
  id: "sambanova",
  label: "SambaNova",
  endpoint: "https://api.sambanova.ai/v1/chat/completions",
  modelsUrl: "https://api.sambanova.ai/v1/models",
  options: { service: "sambanova" },
  auth: { envKeys: ["SAMBANOVA_API_KEY"], key: "required" },
  models: [builtInModel("DeepSeek-V3.1", { name: "DeepSeek V3.1" })],
  quirks: ["reasoning streams in delta.reasoning_content"],
});
