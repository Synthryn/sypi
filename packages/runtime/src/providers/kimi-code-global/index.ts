import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { kimiCodeHeaders } from "../kimi-code/index.ts";

/** Kimi Code overseas deployment: https://www.kimi.ai/help/kimi-code/models (Base URLs). */
export const kimiCodeGlobalProvider = defineChatProvider({
  id: "kimi-code-global",
  label: "Kimi Code (Global)",
  endpoint: "https://api.kimi.ai/coding/v1/chat/completions",
  modelsUrl: "https://api.kimi.ai/coding/v1/models",
  options: { service: "kimi-code-global" },
  auth: { envKeys: ["KIMI_CODE_GLOBAL_API_KEY"], key: "required" },
  headers: kimiCodeHeaders,
  models: [
    builtInModel("k3", { name: "Kimi K3", contextWindow: 1_048_576, vision: true }),
    builtInModel("k3-256k", { name: "Kimi K3 (256K)", contextWindow: 262_144, vision: true }),
    builtInModel("kimi-for-coding", {
      name: "Kimi for Coding",
      contextWindow: 1_048_576,
      vision: true,
    }),
    builtInModel("kimi-for-coding-highspeed", {
      name: "Kimi for Coding HighSpeed",
      contextWindow: 262_144,
      vision: true,
    }),
  ],
  quirks: [
    "the overseas Kimi Code plan; a key from the Kimi Code console (kimi.ai/code/console), not interchangeable with the China key of kimi-code",
    "paste the API key; the device code sign-in belongs to the China deployment only",
    "a model above your plan's entitlement answers 401, not 403",
  ],
});
