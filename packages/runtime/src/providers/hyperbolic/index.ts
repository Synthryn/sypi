import { defineChatProvider } from "../_shared/chat-provider.ts";

export const hyperbolicProvider = defineChatProvider({
  id: "hyperbolic",
  label: "Hyperbolic",
  endpoint: "https://api.hyperbolic.xyz/v1/chat/completions",
  modelsUrl: "https://api.hyperbolic.xyz/v1/models",
  options: { service: "hyperbolic" },
  auth: { envKeys: ["HYPERBOLIC_API_KEY"], key: "required" },
  defaultModel: "Qwen/Qwen3-Coder-480B-A35B-Instruct",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: ["reasoning streams in delta.reasoning_content"],
});
