import { defineChatProvider } from "../_shared/chat-provider.ts";

export const qwenPortalProvider = defineChatProvider({
  id: "qwen-portal",
  label: "Qwen Portal",
  endpoint: "https://portal.qwen.ai/v1/chat/completions",
  modelsUrl: "https://portal.qwen.ai/v1/models",
  options: { service: "qwen-portal" },
  auth: { envKeys: ["QWEN_OAUTH_TOKEN", "QWEN_PORTAL_API_KEY"], key: "required" },
  defaultModel: "coder-model",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "takes a Qwen OAuth token or an API key pasted from chat.qwen.ai; SyPi has no browser sign-in for it",
  ],
});
