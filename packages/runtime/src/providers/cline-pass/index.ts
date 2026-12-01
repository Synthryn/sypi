import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

/** ClinePass through the Cline API: https://docs.cline.bot/getting-started/clinepass */
export const clinePassProvider = defineChatProvider({
  id: "cline-pass",
  label: "ClinePass",
  endpoint: "https://api.cline.bot/api/v1/chat/completions",
  modelsUrl: null,
  options: { service: "cline-pass" },
  auth: { envKeys: ["CLINE_API_KEY"], key: "required" },
  // The documented answer-shape switch for OpenAI clients; it names no other client.
  headers: () => ({ "x-response-format": "openai" }),
  models: [
    builtInModel("cline-pass/kimi-k3.1-pro", { name: "Kimi K3.1 Pro" }),
    builtInModel("cline-pass/kimi-k3", { name: "Kimi K3" }),
    builtInModel("cline-pass/glm-5.3", { name: "GLM 5.3" }),
    builtInModel("cline-pass/glm-5.3-flash", { name: "GLM 5.3 Flash" }),
    builtInModel("cline-pass/deepseek-v4.1-flash", { name: "DeepSeek V4.1 Flash" }),
    builtInModel("cline-pass/deepseek-v4.1-flash-1017", { name: "DeepSeek V4.1 Flash 1017" }),
    builtInModel("cline-pass/deepseek-v4-pro", { name: "DeepSeek V4 Pro" }),
    builtInModel("cline-pass/minimax-m3.1-flash", { name: "MiniMax M3.1 Flash" }),
    builtInModel("cline-pass/minimax-m3", { name: "MiniMax M3" }),
    builtInModel("cline-pass/mimo-v2.6-pro", { name: "MiMo V2.6 Pro" }),
    builtInModel("cline-pass/mimo-v2.6-flash", { name: "MiMo V2.6 Flash" }),
    builtInModel("cline-pass/qwen3.8-max", { name: "Qwen3.8 Max" }),
    builtInModel("cline-pass/qwen3.7-max", { name: "Qwen3.7 Max" }),
    builtInModel("cline-pass/qwen3.7-plus", { name: "Qwen3.7 Plus" }),
  ],
  quirks: [
    "a Cline API key from app.cline.bot with a ClinePass subscription; the pay-as-you-go Cline models use other ids",
    "model ids carry the cline-pass/ prefix exactly as the host lists them",
    "no model listing is called; the documented roster is the offer",
    "reasoning streams in delta.reasoning",
  ],
});
