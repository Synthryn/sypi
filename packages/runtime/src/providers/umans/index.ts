import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

/** code by Umans, OpenAI endpoint: https://app.umans.ai/offers/code/docs */
export const umansProvider = defineChatProvider({
  id: "umans",
  label: "Umans",
  endpoint: "https://api.code.umans.ai/v1/chat/completions",
  modelsUrl: "https://api.code.umans.ai/v1/models",
  options: { service: "umans" },
  auth: { envKeys: ["UMANS_AI_CODING_PLAN_API_KEY", "UMANS_API_KEY"], key: "required" },
  models: [
    builtInModel("umans-coder", { name: "Umans Coder" }),
    builtInModel("umans-kimi-k3.1-pro", {
      name: "Kimi K3.1 Pro",
      contextWindow: 1_000_000,
      vision: true,
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("umans-glm-5.3", {
      name: "GLM 5.3",
      contextWindow: 1_000_000,
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("umans-deepseek-v4.1-flash", {
      name: "DeepSeek V4.1 Flash",
      contextWindow: 1_000_000,
      vision: true,
      reasoning: effortLadder("low", "high", "max"),
    }),
    builtInModel("umans-flash", { name: "Umans Flash" }),
  ],
  quirks: [
    "reasoning streams in delta.reasoning_content",
    "pay-per-token wallet key; umans-coder and umans-flash route to a pick the host changes over time",
    "a model id that is one character off answers 400 with the valid ids",
  ],
});
