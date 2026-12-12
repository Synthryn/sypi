import { defineChatProvider } from "../_shared/chat-provider.ts";

/** QwenCloud Token Plan (Singapore only): https://docs.qwencloud.com/developer-guides/clients-and-developer-tools/other-tools */
export const alibabaTokenPlanProvider = defineChatProvider({
  id: "alibaba-token-plan",
  label: "Alibaba Token Plan",
  endpoint: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions",
  modelsUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/models",
  options: { service: "alibaba-token-plan" },
  auth: {
    envKeys: [
      "ALIBABA_TOKEN_PLAN_API_KEY",
      "BAILIAN_TOKEN_PLAN_API_KEY",
      "QWENCLOUD_TOKEN_PLAN_API_KEY",
    ],
    key: "required",
  },
  defaultModel: "qwen3.8-max",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "a Token Plan key (sk-sp-), not a pay-as-you-go key; the plan is for interactive use in coding tools",
    "the plan's thinking switch is the account option thinking.enabled, sent as enable_thinking; omitted, the model default applies",
    "the model listing follows your subscribed edition and is authoritative once reachable",
  ],
});
