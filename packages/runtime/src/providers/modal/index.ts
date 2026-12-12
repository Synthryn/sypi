import { defineChatProvider } from "../_shared/chat-provider.ts";
import { scopedChatHost } from "../_shared/scoped-host.ts";

const PLACEHOLDER = "https://modal.invalid/v1/chat/completions";

/** One `<workspace>--<app>-<function>.modal.run` label; any other host is refused. */
const HOST = /^[a-z0-9][a-z0-9-]{0,125}\.modal\.run$/u;

export const modalTransport = scopedChatHost({
  label: "Modal",
  placeholder: PLACEHOLDER,
  settings: { host: HOST },
  chatUrl: ({ host }) => `https://${host}/v1/chat/completions`,
  modelsUrl: ({ host }) => `https://${host}/v1/models`,
});

export const modalProvider = defineChatProvider({
  id: "modal",
  label: "Modal",
  endpoint: PLACEHOLDER,
  options: { service: "modal" },
  requires: ["route.host"],
  auth: { envKeys: ["MODAL_API_KEY", "MODAL_PROXY_TOKEN"], key: "required" },
  defaultModel: "Qwen/Qwen3-Coder-30B-A3B-Instruct",
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "for an OpenAI-compatible server you deployed on Modal: set route.host to its web endpoint host (for example acme--llm-serve.modal.run)",
    "the key is the API key your server checks (for example vLLM's --api-key), not a Modal token",
    "the model list is whatever your server serves; the built-in id is only a starting point",
  ],
});
