import { defineChatProvider } from "../_shared/chat-provider.ts";

/** Verda Inference: https://docs.verda.com/inference/openai-compatibility/ */
export const verdaProvider = defineChatProvider({
  id: "verda",
  label: "Verda",
  endpoint: "https://inference.verda.com/v1/chat/completions",
  modelsUrl: "https://inference.verda.com/v1/models",
  options: { service: "verda" },
  auth: { envKeys: ["VERDA_INFERENCE_API_KEY"], key: "required" },
  defaultModel: "kimi-k3-1-pro",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "an inference API key, not a Cloud API credential; a model must be enabled for the project first (403 subscription_required otherwise)",
    "the listing shows only the models the project can call and is authoritative once reachable",
    "a request without streaming times out after 60 seconds; a streamed one may run 20 minutes",
    "reasoning streams in delta.reasoning_content, counted against max_tokens",
  ],
});
