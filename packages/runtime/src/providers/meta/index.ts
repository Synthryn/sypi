import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Meta's Muse models over the Responses wire; effort and output limits are account options. */
export const metaProvider = defineNativeProvider({
  id: "meta-responses",
  label: "Meta Model API",
  wire: "responses",
  kind: "meta-responses",
  endpoint: "https://api.meta.ai/v1/responses",
  modelsUrl: "https://api.meta.ai/v1/models",
  auth: { envKeys: ["MODEL_API_KEY", "META_API_KEY"], key: "required" },
  defaultModel: "muse-spark-1.1",
  catalogs: { openrouter: null },
  quirks: [
    "Responses wire only: the listing carries bare ids and no capabilities, so no effort control is offered",
    "encrypted reasoning is requested for the Muse Spark models",
    "text-only messages and client function tools; unsupported items are refused rather than dropped",
  ],
});
