import { defineChatProvider } from "../_shared/chat-provider.ts";

export const basetenProvider = defineChatProvider({
  id: "baseten",
  label: "Baseten",
  endpoint: "https://inference.baseten.co/v1/chat/completions",
  modelsUrl: "https://inference.baseten.co/v1/models",
  options: { service: "baseten" },
  auth: { envKeys: ["BASETEN_API_KEY"], key: "required" },
  defaultModel: "moonshotai/Kimi-K2.7-Code",
  catalogs: { openrouter: null },
  quirks: [
    "reasoning streams in delta.reasoning_content",
    "the listing is authoritative; an entry's effort ladder is model-specific",
  ],
});
