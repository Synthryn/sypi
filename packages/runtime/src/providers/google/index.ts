import { builtInModel } from "../_shared/chat-provider.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";
import { reasoningLevels } from "../_shared/model-info.ts";
import { parseGeminiModels } from "./models.ts";

const gemini = (id: string, name: string) =>
  builtInModel(id, {
    name,
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    vision: true,
    reasoning: reasoningLevels("generate-content", id),
  });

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
  models: [
    gemini("gemini-2.5-pro", "Gemini 2.5 Pro"),
    gemini("gemini-2.5-flash", "Gemini 2.5 Flash"),
  ],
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
  models: [
    gemini("gemini-2.5-pro", "Gemini 2.5 Pro"),
    gemini("gemini-2.5-flash", "Gemini 2.5 Flash"),
  ],
  quirks: [
    "needs a Google Cloud service-account JSON (or an environment/shared-config source) plus the project and location",
    "requests are sent only to the account's own project and location; a global location uses the global host",
    "no key-scoped model listing; the built-in ids are the offer",
  ],
});
