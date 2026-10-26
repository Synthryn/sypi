import { isPluginHostId } from "./plugin-host-contract.ts";

/** Derived untrusted data only. The host retains status and the canonical original. */
export interface ResultProjectionInput {
  readonly phase: "tool.after_result";
  readonly producer: "read" | "search" | "command";
  /** Serialized original JSON in chunks below the host's per-string wire limit. */
  readonly result: readonly string[];
  readonly reference: { readonly submissionId: string; readonly effectId: string };
  readonly maxBytes: number;
}
export interface ResultProjectionOutput {
  readonly supported: boolean;
  readonly text: string;
  readonly transform: string;
}

export function isResultProjectionInput(value: unknown): value is ResultProjectionInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const reference = data["reference"];
  return (
    Object.keys(data).length === 5 &&
    data["phase"] === "tool.after_result" &&
    typeof data["producer"] === "string" &&
    ["read", "search", "command"].includes(data["producer"]) &&
    typeof data["maxBytes"] === "number" &&
    Number.isSafeInteger(data["maxBytes"]) &&
    data["maxBytes"] >= 1 &&
    data["maxBytes"] <= 4096 &&
    Array.isArray(data["result"]) &&
    data["result"].length > 0 &&
    data["result"].length <= 128 &&
    data["result"].every(
      (chunk) => typeof chunk === "string" && Buffer.byteLength(chunk) <= 16384,
    ) &&
    reference !== null &&
    typeof reference === "object" &&
    !Array.isArray(reference) &&
    Object.keys(reference).length === 2 &&
    "submissionId" in reference &&
    isPluginHostId(reference.submissionId) &&
    "effectId" in reference &&
    isPluginHostId(reference.effectId)
  );
}

export function isResultProjectionOutput(value: unknown): value is ResultProjectionOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return (
    Object.keys(data).length === 3 &&
    typeof data["supported"] === "boolean" &&
    typeof data["text"] === "string" &&
    Buffer.byteLength(data["text"]) <= 4096 &&
    isPluginHostId(data["transform"]) &&
    data["transform"].length <= 128
  );
}
