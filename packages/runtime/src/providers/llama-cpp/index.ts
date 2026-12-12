import { defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:8080/v1/chat/completions";

/** llama.cpp's server through the loopback-only `local` service; the key is optional. */
export const llamaCppProvider = defineChatProvider({
  id: "llama-cpp",
  label: "llama.cpp (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:8080/v1/models",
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
  auth: { envKeys: ["LLAMA_API_KEY", "LLAMA_CPP_API_KEY"], key: "optional" },
  defaultModel: "default",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "loopback only (explicit port and path); a key is optional and sent as a bearer token only when set (llama-server --api-key)",
    "tool calls need the server started with --jinja; the loaded model comes from the listing",
    "the final usage chunk is requested with stream_options",
  ],
});
