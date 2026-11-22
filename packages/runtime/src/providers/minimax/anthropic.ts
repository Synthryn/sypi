import { builtInModel } from "../_shared/chat-provider.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

/** MiniMax's Anthropic-compatible endpoint, which streams the model's thinking as thinking blocks. */
export const minimaxAnthropicProvider = defineNativeProvider({
  id: "minimax-anthropic",
  label: "MiniMax (Anthropic-compatible)",
  wire: "messages",
  endpoint: "https://api.minimax.io/anthropic/v1/messages",
  route: {
    from: "https://api.anthropic.com/v1/messages",
    to: () => "https://api.minimax.io/anthropic/v1/messages",
    keyHeader: "x-api-key",
  },
  auth: { envKeys: ["MINIMAX_API_KEY"], key: "required" },
  models: [
    builtInModel("MiniMax-M3", { name: "MiniMax M3" }),
    builtInModel("MiniMax-M2", { name: "MiniMax M2" }),
  ],
  quirks: [
    "no model listing on this endpoint; the built-in ids are the offer",
    "international endpoint; the China platform uses a different host and is not registered",
  ],
});
