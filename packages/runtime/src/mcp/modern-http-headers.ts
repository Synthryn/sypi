import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { headerValue } from "./http-transport-shared.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";

interface HeaderBinding {
  readonly path: readonly string[];
  readonly name: string;
  readonly type: "string" | "integer" | "boolean";
}

const MAX_TOOLS = 500;

export type ModernToolHeaders = ReadonlyMap<string, readonly HeaderBinding[]>;

/** Private descriptor snapshot; invalid definitions must be excluded before factory creation. */
export function captureModernToolHeaders(schemas: ControlObject | undefined): ModernToolHeaders {
  const tools = new Map<string, readonly HeaderBinding[]>();
  if (schemas === undefined) return tools;
  const entries = Object.entries(schemas);
  if (entries.length > MAX_TOOLS)
    throw new RangeError("Modern MCP HTTP schema snapshot exceeded its tool limit");
  let total = 0;
  for (const [name, declared] of entries) {
    // The strict codec rejects proxies, getters and non-JSON values before serialization effects.
    // One tool at a time, so a long list is not held to one frame.
    const frame = encodeRpcRequest("tools/list", 0, { schema: declared });
    total += frame.byteLength;
    if (frame.byteLength > 65_536 || total > 4 * MAX_CONTROL_FRAME_BYTES)
      throw new RangeError("Modern MCP HTTP schema snapshot exceeded its byte limit");
    const snapshot = parseRpcEnvelope(frame);
    const schema =
      snapshot.kind === "request" && isControlObject(snapshot.params)
        ? snapshot.params["schema"]
        : undefined;
    if (!isControlObject(schema))
      throw new TypeError("Modern MCP HTTP tool schema must be an object");
    let nodes = 0;
    const bindings: HeaderBinding[] = [];
    const names = new Set<string>();
    const visit = (
      value: ControlValue | undefined,
      path: readonly string[] | undefined,
      depth: number,
    ) => {
      if (++nodes > 4096 || depth > 24)
        throw new RangeError("Modern MCP HTTP schema exceeded its traversal limit");
      if (Array.isArray(value)) {
        for (const child of value) visit(child, undefined, depth + 1);
        return;
      }
      if (!isControlObject(value)) return;
      if (Object.hasOwn(value, "x-mcp-header")) {
        const header = value["x-mcp-header"];
        const type = value["type"];
        if (
          !path ||
          path.length === 0 ||
          Object.hasOwn(value, "$ref") ||
          typeof header !== "string" ||
          header.length > 128 ||
          !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(header) ||
          (type !== "string" && type !== "integer" && type !== "boolean") ||
          names.has(header.toLowerCase())
        ) {
          throw new TypeError("Modern MCP HTTP tool has an invalid header annotation");
        }
        if (bindings.length >= 32)
          throw new RangeError("Modern MCP HTTP tool exceeded its header binding limit");
        names.add(header.toLowerCase());
        bindings.push({ path: [...path], name: "mcp-param-" + header, type });
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "properties" && isControlObject(child)) {
          for (const [property, definition] of Object.entries(child)) {
            visit(
              definition,
              path === undefined || Object.hasOwn(value, "$ref") ? undefined : [...path, property],
              depth + 1,
            );
          }
        } else if (
          key === "$defs" ||
          key === "definitions" ||
          key === "patternProperties" ||
          key === "dependentSchemas" ||
          key === "dependencies"
        ) {
          if (isControlObject(child)) {
            for (const definition of Object.values(child)) visit(definition, undefined, depth + 1);
          }
        } else if (
          [
            "items",
            "prefixItems",
            "contains",
            "additionalItems",
            "additionalProperties",
            "unevaluatedItems",
            "unevaluatedProperties",
            "propertyNames",
            "oneOf",
            "anyOf",
            "allOf",
            "not",
            "if",
            "then",
            "else",
            "contentSchema",
          ].includes(key)
        ) {
          visit(child, undefined, depth + 1);
        }
      }
    };
    visit(schema, [], 0);
    tools.set(name, bindings);
  }
  return tools;
}

export function projectModernToolHeaders(
  tools: ModernToolHeaders,
  name: string,
  args: ControlValue | undefined,
): Readonly<Record<string, string>> {
  const bindings = tools.get(name);
  if (!bindings) throw new TypeError("Modern MCP HTTP tool has no captured schema");
  const headers: Record<string, string> = {};
  let bytes = 0;
  for (const binding of bindings) {
    let value = args;
    for (const segment of binding.path) {
      if (!isControlObject(value) || !Object.hasOwn(value, segment)) {
        value = undefined;
        break;
      }
      value = value[segment];
    }
    if (value === undefined) continue;
    let text: string;
    if (binding.type === "integer") {
      if (typeof value !== "number" || !Number.isSafeInteger(value))
        throw new TypeError("Modern MCP HTTP annotated argument has an invalid primitive value");
      text = String(value);
    } else if (binding.type === "string") {
      if (typeof value !== "string")
        throw new TypeError("Modern MCP HTTP annotated argument has an invalid primitive value");
      text = value;
    } else {
      if (typeof value !== "boolean")
        throw new TypeError("Modern MCP HTTP annotated argument has an invalid primitive value");
      text = value ? "true" : "false";
    }
    const encoded = headerValue(text);
    bytes += binding.name.length + encoded.length;
    if (bytes > 16_384)
      throw new RangeError("Modern MCP HTTP projected headers exceeded their byte limit");
    headers[binding.name] = encoded;
  }
  return headers;
}
