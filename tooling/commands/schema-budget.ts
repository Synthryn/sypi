import { createAllToolDefinitions } from "../../packages/coding-agent/src/core/tools/index.ts";

export interface ToolSchemaSize {
  readonly name: string;
  readonly bytes: number;
}

export interface ToolSchemaMeasurement {
  readonly coreToolNames: ReadonlySet<string>;
  readonly schemas: readonly ToolSchemaSize[];
  readonly totalBytes: number;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalize(nested)]),
  );
}

function schemaBytes(definition: {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
}): number {
  const serialized = JSON.stringify(
    canonicalize({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }),
  );
  return Buffer.byteLength(serialized, "utf8");
}

/** Measure the exact provider-independent JSON payload owned by core tools. */
export function measureCoreToolSchemas(cwd: string): ToolSchemaMeasurement {
  const definitions = Object.values(createAllToolDefinitions(cwd)).toSorted((left, right) =>
    left.name.localeCompare(right.name),
  );
  const schemas = definitions.map((definition) => ({
    name: definition.name,
    bytes: schemaBytes(definition),
  }));
  return {
    coreToolNames: new Set(schemas.map((schema) => schema.name)),
    schemas,
    totalBytes: schemas.reduce((total, schema) => total + schema.bytes, 0),
  };
}
