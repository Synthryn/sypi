import { defineChatProvider } from "../_shared/chat-provider.ts";

/** OpenCode Go's Chat Completions endpoint. */
export const opencodeGoProvider = defineChatProvider({
  id: "opencode-go",
  label: "OpenCode Go",
  endpoint: "https://opencode.ai/inference/go/v1/chat/completions",
  modelsUrl: "https://opencode.ai/inference/go/v1/models",
  options: { service: "opencode-go" },
  auth: { envKeys: ["OPENCODE_API_KEY"], key: "required" },
  defaultModel: "kimi-k2.6",
  catalogs: { openrouter: null },
  quirks: [
    "only models Go serves over Chat Completions work here; the others need their own wire and are refused by the host",
    "the listing is authoritative once reachable",
  ],
});
