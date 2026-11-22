import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

const ENDPOINT = "http://127.0.0.1:11434/v1/chat/completions";

/** Local Ollama through the loopback-only `local` service: no credential is sent or accepted. */
export const ollamaProvider = defineChatProvider({
  id: "ollama",
  label: "Ollama (local)",
  endpoint: ENDPOINT,
  modelsUrl: "http://127.0.0.1:11434/v1/models",
  options: {
    service: "local",
    local: { endpoint: ENDPOINT, capabilities: "functions", responseMode: "sse" },
  },
  auth: { envKeys: [], key: "none" },
  models: [
    builtInModel("gpt-oss:20b", {
      name: "GPT-OSS 20B",
      reasoning: effortLadder("low", "medium", "high"),
    }),
  ],
  quirks: [
    "loopback only (explicit port and path); requests carry no Authorization header and omit credentials",
    "no stream_options are sent, so streamed answers may not report usage",
    "installed models come from the listing; the built-in id is only a starting point",
  ],
});
