import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { defineNativeProvider } from "../_shared/native-provider.ts";

const OPENAI_RESPONSES = "https://api.openai.com/v1/responses";

/** The gateway returns no encrypted reasoning and does not accept any back. */
function withoutEncryptedReasoning(json: string): string {
  const body = parseJsonObject(json, "Sakana request body");
  delete body["include"];
  if (Array.isArray(body["input"]))
    body["input"] = body["input"].filter(
      (item: unknown) =>
        !(isRecord(item) && item["type"] === "reasoning" && "encrypted_content" in item),
    );
  return JSON.stringify(body);
}

/** Sakana's Fugu models: the plain Responses dialect, rerouted to the gateway by the account. */
export const sakanaProvider = defineNativeProvider({
  id: "sakana",
  label: "Sakana AI",
  wire: "responses",
  endpoint: "https://api.sakana.ai/v1/responses",
  route: {
    from: OPENAI_RESPONSES,
    to: () => "https://api.sakana.ai/v1/responses",
    keyHeader: "bearer",
    body: withoutEncryptedReasoning,
  },
  modelsUrl: "https://api.sakana.ai/v1/models",
  auth: { envKeys: ["SAKANA_API_KEY", "FUGU_API_KEY"], key: "required" },
  defaultModel: "fugu",
  catalogs: { "pi.dev": null },
  quirks: [
    "the gateway returns no encrypted reasoning: the include request and any replayed encrypted reasoning items are dropped",
    "long reasoning turns stream without keepalives, so no idle timeout applies",
    "once the live listing answers it is authoritative and stale built-in ids are dropped",
  ],
});
