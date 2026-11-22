import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

export const huggingfaceProvider = defineChatProvider({
  id: "huggingface",
  label: "Hugging Face Inference",
  endpoint: "https://router.huggingface.co/v1/chat/completions",
  modelsUrl: "https://router.huggingface.co/v1/models",
  options: { service: "huggingface" },
  auth: { envKeys: ["HUGGINGFACE_HUB_TOKEN", "HF_TOKEN"], key: "required" },
  models: [
    builtInModel("deepseek-ai/DeepSeek-R1", { name: "DeepSeek R1" }),
    builtInModel("openai/gpt-oss-120b", { name: "GPT-OSS 120B", contextWindow: 131_072 }),
    builtInModel("Qwen/Qwen3-235B-A22B-Thinking-2507", { name: "Qwen3 235B Thinking" }),
  ],
  quirks: [
    "a router: the upstream is picked by the host (a :provider suffix on the model id pins one)",
    "reasoning arrives as reasoning_content or reasoning depending on the upstream; both are accepted",
    "listing entries report per-upstream context, tool support and pricing; the first upstream is shown",
  ],
});
