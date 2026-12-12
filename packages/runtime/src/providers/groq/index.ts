import { defineChatProvider } from "../_shared/chat-provider.ts";

export const groqProvider = defineChatProvider({
  id: "groq",
  label: "Groq",
  endpoint: "https://api.groq.com/openai/v1/chat/completions",
  modelsUrl: "https://api.groq.com/openai/v1/models",
  options: { service: "groq" },
  auth: { envKeys: ["GROQ_API_KEY"], key: "required" },
  defaultModel: "openai/gpt-oss-120b",
  catalogs: { openrouter: null },
  quirks: [
    "only models with a documented reasoning contract are accepted",
    "reasoning streams in delta.reasoning (null is tolerated); reasoning_format applies to Qwen only",
    "assistant history may carry reasoning; reasoning_content is never sent",
  ],
});
