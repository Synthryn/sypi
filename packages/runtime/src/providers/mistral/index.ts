import { defineChatProvider } from "../_shared/chat-provider.ts";

export const mistralProvider = defineChatProvider({
  id: "mistral",
  label: "Mistral",
  endpoint: "https://api.mistral.ai/v1/chat/completions",
  modelsUrl: "https://api.mistral.ai/v1/models",
  options: { service: "mistral" },
  auth: { envKeys: ["MISTRAL_API_KEY"], key: "required" },
  defaultModel: "devstral-medium-latest",
  catalogs: { openrouter: "mistralai" },
  quirks: [
    "chunks and choices with undocumented fields are refused; null role, tool_call_id, index and metadata are tolerated",
    "tool-call deltas may omit the index: calls are matched by id and a repeated index inside one delta is refused",
    "no reasoning controls; function tools are sent without strict mode",
  ],
});
