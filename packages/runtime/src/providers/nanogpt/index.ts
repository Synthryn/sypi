import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const nanogptProvider = defineChatProvider({
  id: "nanogpt",
  label: "NanoGPT",
  endpoint: "https://nano-gpt.com/api/v1/chat/completions",
  modelsUrl: "https://nano-gpt.com/api/v1/models",
  options: { service: "nanogpt" },
  auth: { envKeys: ["NANO_GPT_API_KEY", "NANOGPT_API_KEY"], key: "required" },
  models: [
    builtInModel("openai/gpt-5.5", { name: "GPT-5.5" }),
    builtInModel("moonshotai/kimi-k2.6:thinking", { name: "Kimi K2.6 Thinking" }),
  ],
  quirks: [
    "base path is /api/v1; a :thinking model suffix selects the reasoning variant",
    "reasoning arrives as reasoning_content or reasoning; both are accepted",
    "long reasoning turns can idle for minutes between chunks",
  ],
});
