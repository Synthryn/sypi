import { defineNativeProvider } from "../_shared/native-provider.ts";

/** The MiniMax Token Plan over its Anthropic-compatible endpoint; plan keys differ from pay-as-you-go keys. */
export const minimaxCodeProvider = defineNativeProvider({
  id: "minimax-code",
  label: "MiniMax Token Plan (International)",
  wire: "messages",
  endpoint: "https://api.minimax.io/anthropic/v1/messages",
  route: {
    from: "https://api.anthropic.com/v1/messages",
    to: () => "https://api.minimax.io/anthropic/v1/messages",
    keyHeader: "x-api-key",
  },
  auth: { envKeys: ["MINIMAX_CODE_API_KEY"], key: "required" },
  defaultModel: "MiniMax-M3",
  catalogs: { "models.dev": "minimax-coding-plan", "pi.dev": "minimax", openrouter: "minimax" },
  quirks: [
    "no model listing on this endpoint; the built-in id is the offer",
    "Token Plan key from the host's subscribe page, not a pay-as-you-go key",
  ],
});
