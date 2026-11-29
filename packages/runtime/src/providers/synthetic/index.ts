import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const syntheticProvider = defineChatProvider({
  id: "synthetic",
  label: "Synthetic",
  endpoint: "https://api.synthetic.new/openai/v1/chat/completions",
  modelsUrl: "https://api.synthetic.new/openai/v1/models",
  options: { service: "synthetic" },
  auth: { envKeys: ["SYNTHETIC_API_KEY"], key: "required" },
  models: [builtInModel("hf:zai-org/GLM-4.6", { name: "GLM 4.6" })],
  quirks: ["open-weight models addressed by Hugging Face style ids"],
});
