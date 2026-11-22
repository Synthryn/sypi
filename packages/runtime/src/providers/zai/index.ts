import { builtInModel } from "../_shared/chat-provider.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Z.AI's GLM Coding Plan over its Anthropic-compatible endpoint. */
export const zaiAnthropicProvider = defineNativeProvider({
  id: "zai-anthropic",
  label: "Z.AI Coding Plan (Anthropic-compatible)",
  wire: "messages",
  endpoint: "https://api.z.ai/api/anthropic/v1/messages",
  route: {
    from: "https://api.anthropic.com/v1/messages",
    to: () => "https://api.z.ai/api/anthropic/v1/messages",
    keyHeader: "bearer",
  },
  auth: { envKeys: ["ZAI_API_KEY"], key: "required" },
  login: "browser-code",
  models: [
    builtInModel("glm-4.6", { name: "GLM 4.6", contextWindow: 200_000 }),
    builtInModel("glm-4.5-air", { name: "GLM 4.5 Air", contextWindow: 128_000 }),
  ],
  quirks: [
    "sign in with the browser, or paste a key: the sign-in provisions a durable key named sypi in your default project",
    "the host's callback is a custom scheme a terminal app cannot register, so paste the address the browser fails to open (or the bare code) back",
    "the key is sent as a bearer token, as the host documents for Anthropic-compatible clients",
    "coding-plan endpoint: the pay-as-you-go platform is a different base and is not registered",
  ],
});
