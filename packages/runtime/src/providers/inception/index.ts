import { defineChatProvider } from "../_shared/chat-provider.ts";

export const inceptionProvider = defineChatProvider({
  id: "inception",
  label: "Inception (Mercury)",
  endpoint: "https://api.inceptionlabs.ai/v1/chat/completions",
  modelsUrl: "https://api.inceptionlabs.ai/v1/models",
  options: { service: "inception" },
  auth: { envKeys: ["INCEPTION_API_KEY"], key: "required" },
  defaultModel: "mercury-coder",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: ["diffusion models that report no reasoning field; a reasoning delta is refused"],
});
