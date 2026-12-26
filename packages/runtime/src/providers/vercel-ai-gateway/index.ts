import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Vercel AI Gateway through its Anthropic Messages endpoint, which reaches every tool-capable model. */
export const vercelAiGatewayProvider = defineNativeProvider({
  id: "vercel-ai-gateway",
  label: "Vercel AI Gateway",
  wire: "messages",
  endpoint: "https://ai-gateway.vercel.sh/v1/messages",
  route: {
    from: "https://api.anthropic.com/v1/messages",
    to: () => "https://ai-gateway.vercel.sh/v1/messages",
    keyHeader: "x-api-key",
  },
  modelsUrl: "https://ai-gateway.vercel.sh/v1/models",
  auth: { envKeys: ["AI_GATEWAY_API_KEY"], key: "required" },
  defaultModel: "anthropic/claude-opus-5.6",
  catalogs: { "models.dev": "vercel", "pi.dev": "vercel-ai-gateway", openrouter: null },
  quirks: [
    "model ids are <vendor>/<model>; the listing is public and carries every model, tool-capable or not",
    "gateway-side routing and fallbacks are not configurable from here",
  ],
});
