import { builtInModel, defineChatProvider, effortLadder } from "../_shared/chat-provider.ts";

const muse = (id: string, name: string) =>
  builtInModel(id, {
    name,
    contextWindow: 1_048_576,
    maxOutputTokens: 131_072,
    vision: true,
    reasoning: effortLadder("minimal", "low", "medium", "high", "xhigh"),
    pricing: { input: 1.25, output: 4.25 },
  });

/** Served over the Responses wire, so the Chat Completions dialect does not route it. */
export const metaProvider = defineChatProvider({
  id: "meta",
  label: "Meta Model API",
  wire: "responses",
  endpoint: "https://api.meta.ai/v1",
  modelsUrl: "https://api.meta.ai/v1/models",
  options: null,
  auth: { envKeys: ["MODEL_API_KEY", "META_API_KEY"], key: "required" },
  models: [muse("muse-spark-1.1", "Muse Spark 1.1"), muse("muse-spark-1.2", "Muse Spark 1.2")],
  quirks: [
    "Responses wire only: the listing carries bare ids, so capabilities come from the built-in table",
    "encrypted reasoning is requested for the Muse Spark models",
  ],
});
