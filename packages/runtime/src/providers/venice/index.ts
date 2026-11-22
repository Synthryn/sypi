import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const veniceProvider = defineChatProvider({
  id: "venice",
  label: "Venice",
  endpoint: "https://api.venice.ai/api/v1/chat/completions",
  modelsUrl: "https://api.venice.ai/api/v1/models",
  transport: "json",
  // Venice's own system prompt is off unless the account opts in.
  options: { service: "venice", venice: { includeSystemPrompt: false } },
  auth: { envKeys: ["VENICE_API_KEY"], key: "required" },
  models: [
    builtInModel("llama-3.3-70b", { name: "Llama 3.3 70B", contextWindow: 131_072 }),
    builtInModel("qwen3-4b", { name: "Qwen3 4B" }),
  ],
  quirks: [
    "web search, scraping, citations and X search are explicitly switched off in venice_parameters",
    "models must be explicit: no default alias and no feature suffix (:...)",
    "answers are read as one JSON document (no streaming); the listing works without a key",
  ],
});
