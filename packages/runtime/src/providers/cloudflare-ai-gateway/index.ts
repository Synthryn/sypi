import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Cloudflare AI Gateway's Anthropic pass-through for one account and gateway. */
export const cloudflareAiGatewayProvider = defineNativeProvider({
  id: "cloudflare-ai-gateway",
  label: "Cloudflare AI Gateway",
  wire: "messages",
  endpoint: "https://gateway.ai.cloudflare.com/v1/{account}/{gateway}/anthropic/v1/messages",
  route: {
    from: "https://api.anthropic.com/v1/messages",
    to: ({ account, gateway }) =>
      `https://gateway.ai.cloudflare.com/v1/${account}/${gateway}/anthropic/v1/messages`,
    keyHeader: "x-api-key",
  },
  routeSettings: { account: /^[a-f0-9]{32}$/u, gateway: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u },
  requires: ["account", "gateway"],
  auth: { envKeys: ["CLOUDFLARE_AI_GATEWAY_API_KEY"], key: "required" },
  defaultModel: "claude-opus-4-6",
  catalogs: {
    "models.dev": "cloudflare-ai-gateway",
    "pi.dev": "cloudflare-ai-gateway",
    openrouter: null,
  },
  quirks: [
    "needs the Cloudflare account id and gateway name; they are fixed per account",
    "the key is the Anthropic key the gateway forwards; a gateway-token-only setup is not covered",
    "no model listing through the gateway; the built-in ids are the offer",
  ],
});
