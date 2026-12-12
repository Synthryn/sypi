import { defineNativeProvider } from "../_shared/native-provider.ts";
import { parseGeminiModels } from "./models.ts";

/** The Gemini API with a pasted key. */
export const googleGeminiProvider = defineNativeProvider({
  id: "generate-content",
  label: "Google Gemini API",
  wire: "generate-content",
  endpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent",
  modelsUrl: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
  parseModels: parseGeminiModels,
  auth: {
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    key: "required",
    header: "x-goog-api-key",
  },
  defaultModel: "gemini-2.5-pro",
  catalogs: { "models.dev": "google", "pi.dev": "google", openrouter: "google" },
  quirks: [
    "the key goes in x-goog-api-key, never in the URL",
    "thought signatures on function calls are replayed unchanged",
    "an output token limit is an account option",
  ],
});

/** Gemini on Vertex AI: the same dialect, authenticated with a Google Cloud credential. */
export const googleVertexProvider = defineNativeProvider({
  id: "google-vertex",
  label: "Google Vertex AI",
  wire: "generate-content",
  endpoint:
    "https://{location}-aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:streamGenerateContent",
  requires: ["vertex.project", "vertex.location"],
  auth: { envKeys: [], key: "cloud" },
  defaultModel: "gemini-2.5-pro",
  catalogs: { "models.dev": "google-vertex", "pi.dev": "google-vertex", openrouter: "google" },
  quirks: [
    "needs a Google Cloud service-account JSON (or an environment/shared-config source) plus the project and location",
    "requests are sent only to the account's own project and location; a global location uses the global host",
    "no key-scoped model listing; the built-in ids are the offer",
  ],
});
