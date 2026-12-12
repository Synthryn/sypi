import { defineChatProvider } from "../_shared/chat-provider.ts";

/** code by Umans, OpenAI endpoint: https://app.umans.ai/offers/code/docs */
export const umansProvider = defineChatProvider({
  id: "umans",
  label: "Umans",
  endpoint: "https://api.code.umans.ai/v1/chat/completions",
  modelsUrl: "https://api.code.umans.ai/v1/models",
  options: { service: "umans" },
  auth: { envKeys: ["UMANS_AI_CODING_PLAN_API_KEY", "UMANS_API_KEY"], key: "required" },
  defaultModel: "umans-coder",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "reasoning streams in delta.reasoning_content",
    "pay-per-token wallet key; umans-coder and umans-flash route to a pick the host changes over time",
    "a model id that is one character off answers 400 with the valid ids",
  ],
});
