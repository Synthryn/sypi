import { defineChatProvider } from "../_shared/chat-provider.ts";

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
  defaultModel: "cline-pass/kimi-k3.1-pro",
  catalogs: { "pi.dev": null, openrouter: null },
  quirks: [
    "a Cline API key from app.cline.bot with a ClinePass subscription; the pay-as-you-go Cline models use other ids",
    "model ids carry the cline-pass/ prefix exactly as the host lists them",
    "no model listing is called; the documented roster is the offer",
    "reasoning streams in delta.reasoning",
  ],
});
