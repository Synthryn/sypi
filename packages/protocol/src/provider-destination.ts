import { keys, object } from "./plugin-contribution-guards.ts";

type PrivateProviderFamily =
  | "responses"
  | "messages"
  | "generate-content"
  | "chat-completions"
  | "bedrock-converse"
  | "acp";

export type PrivateNextDestination =
  | {
      readonly profileId: string;
      readonly status: "configured";
      readonly family: PrivateProviderFamily;
      readonly model: string;
    }
  | { readonly profileId: string; readonly status: "unavailable" | "unknown" };

const safeModelIdentifier = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/u;

export function parsePrivateNextDestination(
  value: unknown,
  profileId: string,
): PrivateNextDestination | undefined {
  if (!object(value) || value["profileId"] !== profileId) return undefined;
  if (value["status"] === "unavailable" && keys(value, ["profileId", "status"])) {
    return { profileId, status: "unavailable" };
  }
  if (value["status"] === "unknown" && keys(value, ["profileId", "status"])) {
    return { profileId, status: "unknown" };
  }

  const family = value["family"];
  const model = value["model"];
  if (
    value["status"] !== "configured" ||
    !keys(value, ["profileId", "status", "family", "model"]) ||
    (family !== "responses" &&
      family !== "messages" &&
      family !== "generate-content" &&
      family !== "chat-completions" &&
      family !== "bedrock-converse" &&
      family !== "acp") ||
    typeof model !== "string" ||
    !safeModelIdentifier.test(model)
  ) {
    return undefined;
  }
  return { profileId, status: "configured", family, model };
}

export function isDisplayableProviderModelIdentifier(value: unknown): value is string {
  return typeof value === "string" && safeModelIdentifier.test(value);
}
