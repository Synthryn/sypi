import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

/** Served over the Responses wire, so the Chat Completions dialect does not route it. */
export const sakanaProvider = defineChatProvider({
  id: "sakana",
  label: "Sakana AI",
  wire: "responses",
  endpoint: "https://api.sakana.ai/v1",
  modelsUrl: "https://api.sakana.ai/v1/models",
  options: null,
  auth: { envKeys: ["SAKANA_API_KEY", "FUGU_API_KEY"], key: "required" },
  models: [
    builtInModel("fugu", {
      name: "Fugu",
      contextWindow: 1_000_000,
      reasoning: effortLadder("high", "max"),
      pricing: { input: 0, output: 0 },
    }),
    builtInModel("fugu-ultra", {
      name: "Fugu Ultra",
      contextWindow: 1_000_000,
      reasoning: effortLadder("high", "max"),
      pricing: { input: 5, output: 30 },
    }),
  ],
  quirks: [
    "Responses wire only; the gateway returns no encrypted reasoning",
    "long reasoning turns stream without keepalives, so no idle timeout applies",
    "once the live listing answers it is authoritative and stale built-in ids are dropped",
  ],
});
