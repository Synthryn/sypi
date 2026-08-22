import type {
  JsonSchemaDocument,
  JsonSchemaMap,
  JsonSchemaNode,
  JsonSchemaPrimitive,
} from "./schema-types.ts";

export const MAX_LIST = 65_536;
export const MAX_TEXT = 1_048_576;
export const MAX_DIMENSION = 1_000_000;
export const MAX_SAFE_CONTRACT_INTEGER = Number.MAX_SAFE_INTEGER;
export const UINT64_PATTERN = "^(0|[1-9][0-9]{0,19})$";
export const SHA256_PATTERN = "^[0-9a-f]{64}$";
export const IDENTIFIER_PATTERN = "^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$";
export const REVISION_PATTERN = "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$";
export const BASE64_PATTERN = "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";

export function object(
  properties: JsonSchemaMap,
  required: readonly string[] = Object.keys(properties),
): JsonSchemaNode {
  return { type: "object", properties, required, additionalProperties: false };
}

export function array(
  items: JsonSchemaNode,
  options: Readonly<{
    readonly minItems?: number;
    readonly maxItems?: number;
    readonly uniqueItems?: boolean;
  }> = {},
): JsonSchemaNode {
  return {
    type: "array",
    items,
    minItems: options.minItems ?? 0,
    maxItems: options.maxItems ?? MAX_LIST,
    ...(options.uniqueItems === undefined ? {} : { uniqueItems: options.uniqueItems }),
  };
}

export function string(
  options: Readonly<{
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly pattern?: string;
  }> = {},
): JsonSchemaNode {
  return {
    type: "string",
    minLength: options.minLength ?? 0,
    maxLength: options.maxLength ?? MAX_TEXT,
    ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
  };
}

export function integer(minimum = 0, maximum = MAX_SAFE_CONTRACT_INTEGER): JsonSchemaNode {
  return { type: "integer", minimum, maximum };
}

export function enumeration(...values: readonly string[]): JsonSchemaNode {
  return { type: "string", enum: values };
}

export function literal(value: JsonSchemaPrimitive): JsonSchemaNode {
  return { const: value };
}

export function reference(name: string): JsonSchemaNode {
  return { $ref: `#/$defs/${name}` };
}

export function nullable(value: JsonSchemaNode): JsonSchemaNode {
  return { oneOf: [value, { type: "null" }] };
}

export function document(
  id: string,
  title: string,
  root: string,
  definitions: JsonSchemaMap,
  revision = "0.2",
): JsonSchemaDocument {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://sytui.dev/spec/${revision}/${id}.schema.json`,
    title,
    $ref: `#/$defs/${root}`,
    $defs: definitions,
  };
}

export function deepFreeze<Value extends object>(value: Value): Value {
  if (Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    const child: unknown = descriptor.value;
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  return Object.freeze(value);
}
