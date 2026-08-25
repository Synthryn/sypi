/**
 * Provider tool schemas must declare a top-level JSON Schema type.
 *
 * TypeBox unions (Type.Union) serialize to an "anyOf" document with no root
 * "type", which strict validators such as DeepSeek reject with HTTP 400. When
 * every union member is an object schema, annotate the root with
 * "type": "object" is a semantic no-op that satisfies the validator. Schemas
 * that already carry a root type, or unions that mix non-object members (where
 * "object" would be wrong), are returned unchanged. The input is never
 * mutated.
 */
export function normalizeToolParameters(schema: unknown): unknown {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return schema;
  }
  const record = schema as Record<string, unknown>;
  if (record.type !== undefined) return schema;
  const members = record.anyOf ?? record.oneOf;
  if (!Array.isArray(members) || members.length === 0) return schema;
  if (!members.every(isObjectSchemaMember)) return schema;
  return { ...record, type: "object" };
}

function isObjectSchemaMember(member: unknown): boolean {
  if (typeof member !== "object" || member === null || Array.isArray(member)) return false;
  const record = member as Record<string, unknown>;
  return record.type === "object" || (record.type === undefined && record.properties !== undefined);
}
