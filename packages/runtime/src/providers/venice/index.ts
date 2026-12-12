import { defineChatProvider } from "../_shared/chat-provider.ts";

export const veniceProvider = defineChatProvider({
  id: "venice",
  label: "Venice",
  endpoint: "https://api.venice.ai/api/v1/chat/completions",
  modelsUrl: "https://api.venice.ai/api/v1/models",
  transport: "json",
  // Venice's own system prompt is off unless the account opts in.
  options: { service: "venice", venice: { includeSystemPrompt: false } },
  auth: { envKeys: ["VENICE_API_KEY"], key: "required" },
  defaultModel: "llama-3.3-70b",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "web search, scraping, citations and X search are explicitly switched off in venice_parameters",
    "models must be explicit: no default alias and no feature suffix (:...)",
    "answers are read as one JSON document (no streaming); the listing works without a key",
  ],
});
