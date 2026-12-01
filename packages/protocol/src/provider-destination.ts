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

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}

export function parsePrivateNextDestination(
  value: unknown,
  profileId: string,
): PrivateNextDestination | undefined {
  if (!record(value) || value["profileId"] !== profileId) return undefined;
  if (value["status"] === "unavailable" && exactKeys(value, ["profileId", "status"])) {
    return { profileId, status: "unavailable" };
  }
  if (value["status"] === "unknown" && exactKeys(value, ["profileId", "status"])) {
    return { profileId, status: "unknown" };
  }

  const family = value["family"];
  const model = value["model"];
  if (
    value["status"] !== "configured" ||
    !exactKeys(value, ["profileId", "status", "family", "model"]) ||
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
