import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const mistralProvider = defineChatProvider({
  id: "mistral",
  label: "Mistral",
  endpoint: "https://api.mistral.ai/v1/chat/completions",
  modelsUrl: "https://api.mistral.ai/v1/models",
  options: { service: "mistral" },
  auth: { envKeys: ["MISTRAL_API_KEY"], key: "required" },
  models: [
    builtInModel("devstral-medium-latest", { name: "Devstral Medium" }),
    builtInModel("mistral-large-latest", { name: "Mistral Large", vision: true }),
    builtInModel("mistral-large-4", {
      name: "Mistral Large 4",
      contextWindow: 1_000_000,
      vision: true,
    }),
  ],
  quirks: [
    "chunks and choices with undocumented fields are refused; null role, tool_call_id, index and metadata are tolerated",
    "tool-call deltas may omit the index: calls are matched by id and a repeated index inside one delta is refused",
    "no reasoning controls; function tools are sent without strict mode",
  ],
});
