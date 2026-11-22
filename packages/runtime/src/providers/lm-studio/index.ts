import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:1234/v1/chat/completions";

/** Local LM Studio through the loopback-only `local` service: no credential is sent or accepted. */
export const lmStudioProvider = defineChatProvider({
  id: "lm-studio",
  label: "LM Studio (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:1234/v1/models",
  options: {
    service: "local",
    local: { endpoint: ENDPOINT, capabilities: "functions", responseMode: "sse" },
  },
  auth: { envKeys: [], key: "none" },
  models: [builtInModel("llama-3-8b", { name: "Llama 3 8B" })],
  quirks: [
    "loopback only (explicit port and path); requests carry no Authorization header and omit credentials",
    "named tool choice is not used; no stream_options are sent, so streamed answers may not report usage",
    "the loaded model comes from the listing; the built-in id is only a starting point",
  ],
});
