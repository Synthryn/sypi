import { defineChatProvider } from "../_shared/chat-provider.ts";

export const zhipuCodingPlanProvider = defineChatProvider({
  id: "zhipu-coding-plan",
  label: "Zhipu Coding Plan",
  endpoint: "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
  options: { service: "zhipu-coding-plan" },
  auth: { envKeys: ["ZHIPU_API_KEY"], key: "required" },
  defaultModel: "glm-4.6",
  catalogs: { "models.dev": "zhipuai-coding-plan", "pi.dev": "zai-coding-cn", openrouter: "z-ai" },
  quirks: [
    "the mainland GLM coding plan endpoint; the host has no model listing, so the built-in roster is used",
  ],
});
