import { defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:8000/v1/chat/completions";

/** vLLM through the loopback-only `local` service; the key is optional. */
export const vllmProvider = defineChatProvider({
  id: "vllm",
  label: "vLLM (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:8000/v1/models",
  options: {
    service: "local",
    local: {
      endpoint: ENDPOINT,
      capabilities: "functions",
      responseMode: "sse",
      keyed: true,
      usage: true,
    },
  },
  auth: { envKeys: ["VLLM_API_KEY"], key: "optional" },
  defaultModel: "gpt-oss-20b",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "loopback only (explicit port and path); a key is optional and sent as a bearer token only when set (servers started with --api-key)",
    "max_model_len from the listing is reported as the context window",
    "the final usage chunk is requested with stream_options",
  ],
});
