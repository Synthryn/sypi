/**
 * Convert TypeBox tool parameter schemas to MCP JSON Schema input schemas.
 *
 * TypeBox emits JSON Schema documents, so this is a shape check plus one fix-up:
 * TypeBox object unions serialize with an `anyOf` root and no `type`, while the
 * MCP protocol requires `type: "object"` on every tool input schema. A union of
 * object branches is re-rooted with that literal and its branches preserved.
 */

import type { TSchema } from "typebox";

export interface McpToolInputSchema {
  readonly type: "object";
  readonly properties?: Record<string, object>;
  readonly required?: string[];
  readonly anyOf?: readonly McpToolInputSchema[];
  readonly description?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSchema(schema: TSchema): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(JSON.stringify(schema));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`MCP tool parameter schema is not JSON-serializable: ${message}`, {
      cause: error,
    });
  }
  if (!isRecord(parsed)) {
    throw new Error("MCP tool parameter schema must serialize to an object");
  }
  return parsed;
}

function toObjectSchema(node: Record<string, unknown>): McpToolInputSchema | undefined {
  if (node["type"] !== "object") return undefined;
  const properties = node["properties"];
  const required = node["required"];
  const propertySchema: Record<string, object> = {};
  if (isRecord(properties)) {
    for (const [key, value] of Object.entries(properties)) {
      if (!isRecord(value)) {
        throw new Error(`MCP tool parameter property "${key}" must be an object schema`);
      }
      propertySchema[key] = value;
    }
  }
  return {
    type: "object",
    ...(Object.keys(propertySchema).length === 0 ? {} : { properties: propertySchema }),
    ...(Array.isArray(required) && required.every((entry) => typeof entry === "string")
      ? { required: [...required] }
      : {}),
  };
}

/** Map one sypi tool parameter schema to the MCP tool input schema contract. */
export function typeboxSchemaToMcpInputSchema(schema: TSchema): McpToolInputSchema {
  const parsed = parseSchema(schema);
  const objectSchema = toObjectSchema(parsed);
  if (objectSchema !== undefined) return objectSchema;

  const anyOf = parsed["anyOf"];
  if (Array.isArray(anyOf)) {
    const branches = anyOf
      .filter((branch): branch is Record<string, unknown> => isRecord(branch))
      .map(toObjectSchema)
      .filter((branch): branch is McpToolInputSchema => branch !== undefined);
    if (branches.length > 0) {
      const description = parsed["description"];
      return {
        type: "object",
        anyOf: branches,
        ...(typeof description === "string" ? { description } : {}),
      };
    }
  }
  throw new Error("MCP tool parameters must declare an object schema");
}
