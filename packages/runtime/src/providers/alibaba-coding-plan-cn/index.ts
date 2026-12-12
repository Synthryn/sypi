import { defineChatProvider } from "../_shared/chat-provider.ts";

export const alibabaCodingPlanCnProvider = defineChatProvider({
  id: "alibaba-coding-plan-cn",
  label: "Alibaba Coding Plan (China)",
  endpoint: "https://coding.dashscope.aliyuncs.com/v1/chat/completions",
  modelsUrl: "https://coding.dashscope.aliyuncs.com/v1/models",
  options: { service: "alibaba-coding-plan-cn" },
  auth: { envKeys: ["ALIBABA_CODING_PLAN_CN_API_KEY"], key: "required" },
  defaultModel: "qwen3.7-plus",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "China mainland endpoint; the international console uses a separate provider",
    "the plan's thinking switch is the account option thinking.enabled, sent as enable_thinking; omitted, the model default applies",
  ],
});
