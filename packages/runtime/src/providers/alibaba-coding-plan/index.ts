import { defineChatProvider } from "../_shared/chat-provider.ts";

export const alibabaCodingPlanProvider = defineChatProvider({
  id: "alibaba-coding-plan",
  label: "Alibaba Coding Plan (International)",
  endpoint: "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions",
  modelsUrl: "https://coding-intl.dashscope.aliyuncs.com/v1/models",
  options: { service: "alibaba-coding-plan" },
  auth: { envKeys: ["ALIBABA_CODING_PLAN_API_KEY"], key: "required" },
  defaultModel: "qwen3.7-plus",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "international endpoint; the China console uses a separate provider",
    "the plan's thinking switch is the account option thinking.enabled, sent as enable_thinking; omitted, the model default applies",
  ],
});
