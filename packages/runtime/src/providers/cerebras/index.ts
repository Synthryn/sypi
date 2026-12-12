import { defineChatProvider } from "../_shared/chat-provider.ts";

export const cerebrasProvider = defineChatProvider({
  id: "cerebras",
  label: "Cerebras",
  endpoint: "https://api.cerebras.ai/v1/chat/completions",
  modelsUrl: "https://api.cerebras.ai/v1/models",
  options: { service: "cerebras" },
  auth: { envKeys: ["CEREBRAS_API_KEY"], key: "required" },
  defaultModel: "gpt-oss-120b",
  catalogs: { openrouter: null },
  quirks: [
    "reasoning_format parsed is always sent for documented models; reasoning streams in delta.reasoning",
    "no stream_options: usage arrives on the final chunk only when the host sends it",
    "empty choices, null role/tool fields and a missing terminal delta are tolerated",
    "Qwen 3.8 tools get a strict-schema projection; other tools are sent as given",
  ],
});
