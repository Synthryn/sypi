import { defineChatProvider } from "../_shared/chat-provider.ts";

export const xaiProvider = defineChatProvider({
  id: "xai",
  label: "xAI",
  endpoint: "https://api.x.ai/v1/chat/completions",
  modelsUrl: "https://api.x.ai/v1/models",
  options: { service: "xai" },
  auth: { envKeys: ["XAI_API_KEY"], key: "required" },
  defaultModel: "grok-4.7",
  catalogs: { openrouter: "x-ai" },
  quirks: [
    "reasoning streams in delta.reasoning_content and is replayed under the same field",
    "function tools are sent without strict mode; the final usage chunk is requested",
  ],
});
