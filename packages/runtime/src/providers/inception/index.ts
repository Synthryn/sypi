import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const inceptionProvider = defineChatProvider({
  id: "inception",
  label: "Inception (Mercury)",
  endpoint: "https://api.inceptionlabs.ai/v1/chat/completions",
  modelsUrl: "https://api.inceptionlabs.ai/v1/models",
  options: { service: "inception" },
  auth: { envKeys: ["INCEPTION_API_KEY"], key: "required" },
  models: [builtInModel("mercury-coder", { name: "Mercury Coder" })],
  quirks: ["diffusion models that report no reasoning field; a reasoning delta is refused"],
});
