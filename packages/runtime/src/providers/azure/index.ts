import { defineNativeProvider } from "../_shared/native-provider.ts";

/** Azure OpenAI v1 Responses on the account's own resource host. */
export const azureResponsesProvider = defineNativeProvider({
  id: "azure-responses",
  label: "Azure OpenAI (Responses)",
  wire: "responses",
  kind: "azure-responses",
  endpoint: "https://{resourceHost}/openai/v1/responses",
  options: undefined,
  requires: ["resourceHost"],
  auth: { envKeys: ["AZURE_OPENAI_API_KEY"], key: "required" },
  defaultModel: "",
  catalogs: { "models.dev": "azure", "pi.dev": "azure", openrouter: null },
  quirks: [
    "the model is the deployment name; Azure has no key-scoped model listing, so none is offered",
    "the key goes in the api-key header; an Entra client credential is also accepted",
    "the resource host must be <resource>.openai.azure.com and is fixed per account",
  ],
});
