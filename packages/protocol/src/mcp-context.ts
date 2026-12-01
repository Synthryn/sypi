import type { ControlObject, ControlValue } from "./session-contract.ts";

type McpContextFamily = "resources" | "prompts";
export interface McpContextEntry {
  readonly reference: string;
  readonly family: McpContextFamily;
  readonly target: string;
  readonly descriptor: ControlObject;
  readonly provenance: {
    readonly serverIdentity: string;
    readonly protocolVersion: string;
    readonly declarationBinding: string;
    readonly generation: string;
  };
}
export interface McpContextPage {
  readonly profileId: string;
  readonly serverId: string;
  readonly binding: string;
  readonly entries: readonly McpContextEntry[];
  readonly nextCursor?: string;
}
export interface McpContextReference {
  readonly operationId: string;
  readonly profileId: string;
}
export interface McpContextRequest extends McpContextReference {
  readonly serverId: string;
  readonly reference: string;
  readonly arguments: Readonly<Record<string, string>>;
}
export interface McpContextResult {
  readonly status: "completed" | "denied" | "unknown" | "unavailable";
  readonly reference: McpContextReference;
  readonly reason?: string;
}
export type McpContextOriginal =
  | { readonly status: "unavailable" | "expired" }
  | {
      readonly status: "available";
      readonly reference: McpContextReference;
      readonly offset: number;
      readonly text: string;
      readonly truncated: boolean;
      readonly totalBytes: number;
      readonly origin: ControlObject;
    };

const hash = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
function object(value: unknown): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function fields(
  value: ControlObject,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  );
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.includes("\0");
}
function identifier(value: unknown): value is string {
  return text(value) && value.length <= 256 && !/[\p{Cc}]/u.test(value);
}
function reference(value: unknown): value is McpContextReference {
  return (
    object(value) &&
    fields(value, ["operationId", "profileId"]) &&
    typeof value["operationId"] === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value["operationId"]) &&
    identifier(value["profileId"])
  );
}
function invalid(): never {
  throw new TypeError("invalid MCP context control value");
}

function assertMcpContextPage(value: unknown): asserts value is McpContextPage {
  if (
    !object(value) ||
    !fields(value, ["profileId", "serverId", "binding", "entries"], ["nextCursor"]) ||
    !identifier(value["profileId"]) ||
    !identifier(value["serverId"]) ||
    !hash(value["binding"]) ||
    !Array.isArray(value["entries"]) ||
    value["entries"].length > 32 ||
    (Object.hasOwn(value, "nextCursor") && !text(value["nextCursor"]))
  )
    invalid();
  for (const entry of value["entries"]) {
    if (
      !object(entry) ||
      !fields(entry, ["reference", "family", "target", "descriptor", "provenance"]) ||
      !hash(entry["reference"]) ||
      (entry["family"] !== "resources" && entry["family"] !== "prompts") ||
      !text(entry["target"]) ||
      !object(entry["descriptor"]) ||
      !object(entry["provenance"])
    )
      invalid();
    if (entry["descriptor"][entry["family"] === "resources" ? "uri" : "name"] !== entry["target"])
      invalid();
    const source = entry["provenance"];
    if (
      !fields(source, ["serverIdentity", "protocolVersion", "declarationBinding", "generation"]) ||
      !text(source["serverIdentity"]) ||
      !text(source["protocolVersion"]) ||
      !hash(source["declarationBinding"]) ||
      !text(source["generation"])
    )
      invalid();
  }
}
export function parseMcpContextPage(value: ControlValue): McpContextPage {
  assertMcpContextPage(value);
  return value;
}

export function parseMcpContextReference(value: ControlValue): McpContextReference {
  if (!reference(value)) invalid();
  return value;
}

function assertMcpContextRequest(value: unknown): asserts value is McpContextRequest {
  if (
    !object(value) ||
    !fields(value, ["operationId", "profileId", "serverId", "reference", "arguments"]) ||
    !reference({ operationId: value["operationId"], profileId: value["profileId"] }) ||
    !identifier(value["serverId"]) ||
    !(
      hash(value["reference"]) ||
      (typeof value["reference"] === "string" &&
        /^command:[a-z][a-z0-9_-]{0,63}$/u.test(value["reference"]))
    ) ||
    !object(value["arguments"]) ||
    Object.entries(value["arguments"]).some(
      ([key, argument]) => !key || typeof argument !== "string",
    )
  )
    invalid();
}
export function parseMcpContextRequest(value: ControlValue): McpContextRequest {
  assertMcpContextRequest(value);
  return value;
}

function assertMcpContextResult(value: unknown): asserts value is McpContextResult {
  if (
    !object(value) ||
    !fields(value, ["status", "reference"], ["reason"]) ||
    typeof value["status"] !== "string" ||
    !["completed", "denied", "unknown", "unavailable"].includes(value["status"]) ||
    !reference(value["reference"]) ||
    (Object.hasOwn(value, "reason") && !text(value["reason"]))
  )
    invalid();
}
export function parseMcpContextResult(value: ControlValue): McpContextResult {
  assertMcpContextResult(value);
  return value;
}

function assertMcpContextOriginal(value: unknown): asserts value is McpContextOriginal {
  if (!object(value)) invalid();
  if (
    (value["status"] === "unavailable" || value["status"] === "expired") &&
    fields(value, ["status"])
  )
    return;
  if (
    !fields(value, [
      "status",
      "reference",
      "offset",
      "text",
      "truncated",
      "totalBytes",
      "origin",
    ]) ||
    value["status"] !== "available" ||
    !reference(value["reference"]) ||
    !object(value["origin"]) ||
    typeof value["offset"] !== "number" ||
    !Number.isSafeInteger(value["offset"]) ||
    value["offset"] < 0 ||
    typeof value["text"] !== "string" ||
    Buffer.byteLength(value["text"], "utf8") > 8192 ||
    typeof value["totalBytes"] !== "number" ||
    !Number.isSafeInteger(value["totalBytes"]) ||
    value["totalBytes"] < value["offset"] + Buffer.byteLength(value["text"], "utf8") ||
    value["truncated"] !==
      value["offset"] + Buffer.byteLength(value["text"], "utf8") < value["totalBytes"]
  )
    invalid();
}
export function parseMcpContextOriginal(value: ControlValue): McpContextOriginal {
  assertMcpContextOriginal(value);
  return value;
}
