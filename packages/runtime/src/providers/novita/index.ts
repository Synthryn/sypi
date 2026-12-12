import { defineChatProvider } from "../_shared/chat-provider.ts";

export const novitaProvider = defineChatProvider({
  id: "novita",
  label: "Novita",
  endpoint: "https://api.novita.ai/openai/v1/chat/completions",
  modelsUrl: "https://api.novita.ai/openai/v1/models",
  transport: "json",
  // The dialect requires an explicit output cap and refuses function tools for this host.
  options: { service: "novita", novita: { maxOutputTokens: 8192 } },
  tools: false,
  auth: { envKeys: ["NOVITA_API_KEY"], key: "required" },
  defaultModel: "moonshotai/kimi-k2.7-code",
  catalogs: { "models.dev": "novita-ai", "pi.dev": null, openrouter: null },
  quirks: [
    "text-only: function tools and tool-result history are refused before sending",
    "answers are read as one JSON document (no streaming); max_tokens is always sent",
    "the listing works without a key",
  ],
});
