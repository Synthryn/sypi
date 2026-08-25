import { SwaggerError } from "./query.js";
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function collectExternalRefs(value, refs) {
  const object = record(value);
  if (object !== undefined) {
    if (typeof object["$ref"] === "string" && !object["$ref"].startsWith("#"))
      refs.push(object["$ref"]);
    for (const child of Object.values(object)) collectExternalRefs(child, refs);
    return;
  }
  if (Array.isArray(value)) for (const child of value) collectExternalRefs(child, refs);
}
/** Normalizes YAML/JSON Swagger and OpenAPI through the package-owned parser. */
export async function ingest(text, allowExternalRefs) {
  const { normalize, upgrade, validate } = await import("@scalar/openapi-parser");
  let raw;
  try {
    raw = normalize(text);
  } catch {
    throw new SwaggerError("spec did not parse as JSON/YAML OpenAPI");
  }
  const doc = record(raw);
  if (doc === undefined) throw new SwaggerError("spec did not parse to an object");
  const version =
    typeof doc["openapi"] === "string"
      ? `openapi ${doc["openapi"]}`
      : typeof doc["swagger"] === "string"
        ? `swagger ${doc["swagger"]}`
        : undefined;
  if (version === undefined) throw new SwaggerError("missing openapi/swagger discriminator");
  if (!allowExternalRefs) {
    const refs = [];
    collectExternalRefs(doc, refs);
    if (refs.length > 0)
      throw new SwaggerError(
        "spec has external/file $ref(s); pass allowExternalRefs:true to opt in",
      );
  }
  const upgraded = upgrade(structuredClone(doc));
  const normalized = record(upgraded.specification);
  if (normalized === undefined)
    throw new SwaggerError("upgrade produced a non-object specification");
  const validation = await validate(structuredClone(normalized));
  const warnings = validation.valid ? [] : (validation.errors ?? []).map((error) => error.message);
  return { doc: normalized, sourceVersion: version, warnings };
}
