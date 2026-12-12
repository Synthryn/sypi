import { defineChatProvider } from "../_shared/chat-provider.ts";

export const qianfanProvider = defineChatProvider({
  id: "qianfan",
  label: "Baidu Qianfan",
  endpoint: "https://qianfan.baidubce.com/v2/chat/completions",
  modelsUrl: "https://qianfan.baidubce.com/v2/models",
  options: { service: "qianfan" },
  auth: { envKeys: ["QIANFAN_API_KEY"], key: "required" },
  defaultModel: "deepseek-v3.2",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "endpoint root is /v2, not /v1",
    "a listing may deny a model the key cannot use; reasoning streams in delta.reasoning_content",
  ],
});
