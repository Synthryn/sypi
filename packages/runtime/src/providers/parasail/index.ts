import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const parasailProvider = defineChatProvider({
  id: "parasail",
  label: "Parasail",
  endpoint: "https://api.parasail.io/v1/chat/completions",
  modelsUrl: "https://api.parasail.io/v1/models",
  options: { service: "parasail" },
  auth: { envKeys: ["PARASAIL_API_KEY"], key: "required" },
  models: [builtInModel("parasail-kimi-k2-instruct", { name: "Kimi K2 Instruct" })],
  quirks: ["reasoning streams in delta.reasoning_content"],
});
