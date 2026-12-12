import { defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:1234/v1/chat/completions";

/** Local LM Studio through the loopback-only `local` service: no credential is sent or accepted. */
export const lmStudioProvider = defineChatProvider({
  id: "lm-studio",
  label: "LM Studio (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:1234/v1/models",
  options: {
    service: "local",
    local: { endpoint: ENDPOINT, capabilities: "functions", responseMode: "sse", usage: true },
  },
  auth: { envKeys: [], key: "none" },
  defaultModel: "llama-3-8b",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "loopback only (explicit port and path); requests carry no Authorization header and omit credentials",
    "named tool choice is not used; the final usage chunk is requested with stream_options",
    "the loaded model comes from the listing; the built-in id is only a starting point",
  ],
});
