import { builtInModel, defineChatProvider } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:8000/v1/chat/completions";

/** vLLM through the loopback-only `local` service: no credential is sent, so keyed servers are not reachable. */
export const vllmProvider = defineChatProvider({
  id: "vllm",
  label: "vLLM (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:8000/v1/models",
  options: {
    service: "local",
    local: { endpoint: ENDPOINT, capabilities: "functions", responseMode: "sse" },
  },
  auth: { envKeys: [], key: "none" },
  models: [builtInModel("gpt-oss-20b", { name: "GPT-OSS 20B" })],
  quirks: [
    "loopback only (explicit port and path); a server started with --api-key is not supported",
    "max_model_len from the listing is reported as the context window",
    "no stream_options are sent, so streamed answers may not report usage",
  ],
});
