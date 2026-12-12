import { defineChatProvider } from "../_shared/chat-provider.ts";

/** Zen's Chat Completions endpoint; its Anthropic, Responses and Gemini routes are not used. */
export const opencodeZenProvider = defineChatProvider({
  id: "opencode-zen",
  label: "OpenCode Zen",
  endpoint: "https://opencode.ai/zen/v1/chat/completions",
  modelsUrl: "https://opencode.ai/zen/v1/models",
  options: { service: "opencode-zen" },
  auth: { envKeys: ["OPENCODE_API_KEY"], key: "required" },
  defaultModel: "qwen3-coder",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "only models Zen serves over Chat Completions work here; the others need their own wire and are refused by the host",
    "the listing is authoritative once reachable",
  ],
});
