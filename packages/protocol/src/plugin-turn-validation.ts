import { isPluginHostJson } from "./plugin-host-guards.ts";
import type {
  PluginTurnEffectSpec,
  TurnMessage,
  ToolTarget,
} from "./plugin-customization-contract.ts";
import { keys, object } from "./plugin-contribution-guards.ts";

const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 65536;
export function isToolTarget(value: unknown): value is ToolTarget {
  if (!object(value)) return false;
  if (value["kind"] === "core") return keys(value, ["kind", "id"]) && text(value["id"]);
  if (value["kind"] === "mcp")
    return (
      keys(value, ["kind", "selectionId", "toolId"]) &&
      text(value["selectionId"]) &&
      text(value["toolId"])
    );
  const reference = value["reference"];
  return (
    value["kind"] === "extension" &&
    keys(value, ["kind", "reference"]) &&
    object(reference) &&
    keys(reference, ["registrationId", "expectedRevision"]) &&
    text(reference["registrationId"]) &&
    text(reference["expectedRevision"])
  );
}
export function isTurnMessage(value: unknown): value is TurnMessage {
  if (!object(value)) return false;
  if (["user", "assistant", "system"].includes(String(value["kind"])))
    return keys(value, ["kind", "text"]) && typeof value["text"] === "string";
  if (value["kind"] === "tool-call")
    return (
      keys(value, ["kind", "callId", "tool", "arguments"]) &&
      text(value["callId"]) &&
      isToolTarget(value["tool"]) &&
      isPluginHostJson(value["arguments"])
    );
  const result = value["result"];
  return (
    value["kind"] === "tool-result" &&
    keys(value, ["kind", "callId", "result"]) &&
    text(value["callId"]) &&
    object(result) &&
    keys(result, ["status", "text", "artifacts"]) &&
    ["completed", "refused", "failed", "cancelled", "unknown"].includes(String(result["status"])) &&
    typeof result["text"] === "string" &&
    Array.isArray(result["artifacts"]) &&
    result["artifacts"].every(text)
  );
}
export function isModelOptions(value: unknown): boolean {
  return (
    object(value) &&
    keys(value, ["effort", "maxOutputTokens"]) &&
    (value["effort"] === null || text(value["effort"])) &&
    Number.isSafeInteger(value["maxOutputTokens"]) &&
    Number(value["maxOutputTokens"]) > 0
  );
}
export function isPluginTurnEffectSpec(value: unknown): value is PluginTurnEffectSpec {
  if (!object(value) || !text(value["turnId"])) return false;
  if (value["kind"] === "tool.call")
    return (
      keys(value, ["kind", "turnId", "callId", "tool", "arguments"]) &&
      text(value["callId"]) &&
      isToolTarget(value["tool"]) &&
      isPluginHostJson(value["arguments"])
    );
  return (
    value["kind"] === "model.request" &&
    keys(value, ["kind", "turnId", "contextRevision", "messages", "tools", "options"]) &&
    text(value["contextRevision"]) &&
    Array.isArray(value["messages"]) &&
    value["messages"].length <= 128 &&
    value["messages"].every(isTurnMessage) &&
    Array.isArray(value["tools"]) &&
    value["tools"].length <= 128 &&
    value["tools"].every(isToolTarget) &&
    isModelOptions(value["options"])
  );
}
