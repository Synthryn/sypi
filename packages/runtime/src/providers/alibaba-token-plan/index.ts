import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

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
  models: [
    builtInModel("qwen3.8-max", { name: "Qwen3.8 Max", vision: true }),
    builtInModel("qwen3.8-flash", { name: "Qwen3.8 Flash", vision: true }),
    builtInModel("qwen3.7-plus", { name: "Qwen3.7 Plus", vision: true }),
    builtInModel("qwen3.7-max", { name: "Qwen3.7 Max" }),
    builtInModel("qwen3.6-flash", { name: "Qwen3.6 Flash", vision: true }),
    builtInModel("glm-5.3", { name: "GLM 5.3" }),
    builtInModel("deepseek-v4.1-flash", { name: "DeepSeek V4.1 Flash", vision: true }),
    builtInModel("deepseek-v4-pro", { name: "DeepSeek V4 Pro" }),
  ],
  quirks: [
    "a Token Plan key (sk-sp-), not a pay-as-you-go key; the plan is for interactive use in coding tools",
    "the plan's thinking switch is the account option thinking.enabled, sent as enable_thinking; omitted, the model default applies",
    "the model listing follows your subscribed edition and is authoritative once reachable",
  ],
});
