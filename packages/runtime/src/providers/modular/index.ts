import { defineChatProvider } from "../_shared/chat-provider.ts";

/** Modular Cloud shared endpoints: https://docs.modular.com/inference/text and https://docs.modular.com/models */
export const modularProvider = defineChatProvider({
  id: "modular",
  label: "Modular Cloud",
  endpoint: "https://api.modular.com/v1/chat/completions",
  modelsUrl: "https://api.modular.com/v1/models",
  options: { service: "modular" },
  auth: { envKeys: ["MODULAR_API_KEY"], key: "required" },
  defaultModel: "deepseek/deepseek-v4.1-flash-1017",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "reasoning streams in delta.reasoning; delta.reasoning_content is accepted too",
    "the reasoning switch is a nested reasoning object on this host, which the route does not send; the model default applies",
    "image and video generation models are listed by the host but are not chat models",
  ],
});
