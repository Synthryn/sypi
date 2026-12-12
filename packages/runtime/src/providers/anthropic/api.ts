import { defineNativeProvider } from "../_shared/native-provider.ts";
import { parseAnthropicModels } from "./models.ts";

/** The Anthropic API with a pasted key; the plan-billed route is `anthropic`, not this. */
export const anthropicApiProvider = defineNativeProvider({
  id: "messages",
  label: "Anthropic API (Messages)",
  wire: "messages",
  endpoint: "https://api.anthropic.com/v1/messages",
  modelsUrl: "https://api.anthropic.com/v1/models?limit=1000",
  modelsHeaders: { "anthropic-version": "2023-06-01" },
  parseModels: parseAnthropicModels,
  auth: { envKeys: ["ANTHROPIC_API_KEY"], key: "required", header: "x-api-key" },
  defaultModel: "claude-opus-4-6",
  catalogs: { "models.dev": "anthropic", "pi.dev": "anthropic", openrouter: "anthropic" },
  quirks: [
    "the key goes in x-api-key with anthropic-version 2023-06-01",
    "thinking blocks stream with signatures that are replayed unchanged",
    "an output token limit is an account option because the API requires one",
  ],
});
