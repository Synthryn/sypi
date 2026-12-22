import { isRecord } from "./value-guards.ts";
import { isPluginHostId } from "./plugin-host-guards.ts";

/** Derived untrusted data only. The host retains status and the canonical original. */
export interface ResultProjectionInput {
  readonly phase: "tool.after_result";
  readonly producer: "read" | "search" | "command";
  /** Serialized original JSON in chunks below the host's per-string wire limit. */
  readonly result: readonly string[];
  readonly reference: { readonly submissionId: string; readonly effectId: string };
  readonly maxBytes: number;
  /**
   * Command results only: the command as a shell would read it (a shell `-c` script as written; a
   * direct run as its program name and quoted arguments). Absent when longer than 2048 characters.
   */
  readonly commandLine?: string;
}
export interface ResultProjectionOutput {
  readonly supported: boolean;
  readonly text: string;
  readonly transform: string;
}

export function isResultProjectionInput(value: unknown): value is ResultProjectionInput {
  if (!isRecord(value)) return false;
  const reference = value["reference"];
  return (
    Object.keys(value).length === ("commandLine" in value ? 6 : 5) &&
    (!("commandLine" in value) ||
      (value["producer"] === "command" &&
        typeof value["commandLine"] === "string" &&
        value["commandLine"].length > 0 &&
        value["commandLine"].length <= 2048)) &&
    value["phase"] === "tool.after_result" &&
    typeof value["producer"] === "string" &&
    ["read", "search", "command"].includes(value["producer"]) &&
    typeof value["maxBytes"] === "number" &&
    Number.isSafeInteger(value["maxBytes"]) &&
    value["maxBytes"] >= 1 &&
    value["maxBytes"] <= 4096 &&
    Array.isArray(value["result"]) &&
    value["result"].length > 0 &&
    value["result"].length <= 128 &&
    value["result"].every(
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
  if (!isRecord(value)) return false;
  return (
    Object.keys(value).length === 3 &&
    typeof value["supported"] === "boolean" &&
    typeof value["text"] === "string" &&
    Buffer.byteLength(value["text"]) <= 4096 &&
    isPluginHostId(value["transform"]) &&
    value["transform"].length <= 128
  );
}
