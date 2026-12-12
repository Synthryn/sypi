import { defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:4000/v1/chat/completions";

/** A LiteLLM proxy on the loopback interface; the key is the proxy's virtual key, when it has one. */
export const litellmProvider = defineChatProvider({
  id: "litellm",
  label: "LiteLLM proxy (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:4000/v1/models",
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
  auth: { envKeys: ["LITELLM_API_KEY"], key: "optional" },
  defaultModel: "gpt-4o",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "loopback only (explicit port and path); a remote proxy is not reachable from here",
    "model ids are the proxy's own aliases; the listing is the authorised roster",
  ],
});
