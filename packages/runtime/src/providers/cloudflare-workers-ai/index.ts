import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";
import { scopedChatHost } from "../_shared/scoped-host.ts";

const PLACEHOLDER = "https://cloudflare-workers-ai.invalid/v1/chat/completions";

/** The 32-hex Cloudflare account id the Workers AI address carries. */
export const cloudflareWorkersAiTransport = scopedChatHost({
  label: "Cloudflare Workers AI",
  placeholder: PLACEHOLDER,
  settings: { account: /^[a-f0-9]{32}$/u },
  chatUrl: ({ account }) =>
    `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`,
});

export const cloudflareWorkersAiProvider = defineChatProvider({
  id: "cloudflare-workers-ai",
  label: "Cloudflare Workers AI",
  endpoint: PLACEHOLDER,
  options: { service: "cloudflare-workers-ai" },
  requires: ["route.account"],
  auth: { envKeys: ["CLOUDFLARE_API_TOKEN"], key: "required" },
  models: [
    builtInModel("@cf/openai/gpt-oss-120b", { name: "GPT-OSS 120B" }),
    builtInModel("@cf/meta/llama-3.3-70b-instruct-fp8-fast", { name: "Llama 3.3 70B" }),
  ],
  quirks: [
    "needs the 32-character Cloudflare account id (route.account); requests go to api.cloudflare.com/client/v4/accounts/<id>/ai/v1",
    "the key is an API token with Workers AI permission",
    "no model listing is read; type the id of a model your account can run",
  ],
});
