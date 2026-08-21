import { serializeCanonicalJson, type JsonValue } from "./json.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-documents.ts";
import {
  appendUnknownValidationPath,
  appendValidationPath,
  asJsonObject,
  codePointLength,
  isJsonArray,
  MAX_SCHEMA_DEPTH,
  UINT64_MAX,
  issue,
  lengthIssue,
  matchesType,
  rangeIssue,
  type ValidationIssue,
} from "./validation-shared.ts";

export function validateSchemaNode(
  schema: JsonSchemaNode,
  value: JsonValue,
  documentValue: JsonSchemaDocument,
  path: string,
  depth: number,
): ValidationIssue | null {
  if (depth > MAX_SCHEMA_DEPTH) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "bounded schema depth",
      "reduce nested contract depth",
    );
  }
  if (schema.$ref !== undefined) {
    const prefix = "#/$defs/";
    if (!schema.$ref.startsWith(prefix)) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a local closed-schema reference",
        "use a declared local schema definition",
      );
    }
    const name = schema.$ref.slice(prefix.length);
    const referenced = Object.hasOwn(documentValue.$defs, name)
      ? documentValue.$defs[name]
      : undefined;
    if (referenced === undefined) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "an existing schema definition",
        "restore the versioned schema artifact",
      );
    }
    const referencedIssue = validateSchemaNode(referenced, value, documentValue, path, depth + 1);
    if (referencedIssue !== null) return referencedIssue;
    if (name === "Uint64" && typeof value === "string" && BigInt(value) > UINT64_MAX) {
      return issue(
        "SYTUI_ID_OUT_OF_RANGE",
        path,
        "an unsigned 64-bit decimal string",
        "use a value from 0 through 18446744073709551615",
      );
    }
    return null;
  }
  if (schema.oneOf !== undefined) {
    let matches = 0;
    for (const candidate of schema.oneOf) {
      if (validateSchemaNode(candidate, value, documentValue, path, depth + 1) === null)
        matches += 1;
    }
    if (matches !== 1) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "exactly one closed schema variant",
        "select one declared discriminator and remove fields from other variants",
      );
    }
  }
  if (schema.const !== undefined && value !== schema.const) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `the required literal ${String(schema.const)}`,
      "use the exact contract discriminator",
    );
  }
  if (schema.enum !== undefined && !schema.enum.some((candidate) => candidate === value)) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      "a declared closed-enum value",
      "use one of the values declared by the exact schema revision",
    );
  }
  if (schema.type !== undefined && !matchesType(schema.type, value)) {
    return issue(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
      path,
      `JSON type ${schema.type}`,
      "send the field using its declared JSON representation",
    );
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && codePointLength(value) < schema.minLength) {
      return lengthIssue(path, "string", schema.minLength, "minimum");
    }
    if (schema.maxLength !== undefined && codePointLength(value) > schema.maxLength) {
      return lengthIssue(path, "string", schema.maxLength, "maximum");
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        "a string matching the declared bounded grammar",
        "use the canonical string grammar from the schema",
      );
    }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      return rangeIssue(path, schema.minimum, "minimum");
    if (schema.maximum !== undefined && value > schema.maximum)
      return rangeIssue(path, schema.maximum, "maximum");
  }
  if (isJsonArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return lengthIssue(path, "array", schema.minItems, "minimum");
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      return lengthIssue(path, "array", schema.maxItems, "maximum");
    }
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (const candidate of value) {
        const identity = serializeCanonicalJson(candidate);
        if (seen.has(identity)) {
          return issue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            path,
            "unique array entries",
            "remove the duplicate array entry",
          );
        }
        seen.add(identity);
      }
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const candidate = value[index];
        if (candidate === undefined) continue;
        const candidateIssue = validateSchemaNode(
          schema.items,
          candidate,
          documentValue,
          `${path}[${index}]`,
          depth + 1,
        );
        if (candidateIssue !== null) return candidateIssue;
      }
    }
  }
  const objectValue = asJsonObject(value);
  if (objectValue !== null && schema.properties !== undefined) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(objectValue, key)) {
        return issue(
          "SYTUI_SCHEMA_VALIDATION_FAILED",
          appendValidationPath(path, key),
          "a required closed-schema field",
          "provide every required field for this exact schema revision",
        );
      }
    }
    for (const key of Object.keys(objectValue)) {
      const propertySchema = Object.hasOwn(schema.properties, key)
        ? schema.properties[key]
        : undefined;
      if (propertySchema === undefined) {
        if (schema.additionalProperties === false) {
          return issue(
            "SYTUI_SCHEMA_VALIDATION_FAILED",
            appendUnknownValidationPath(path, key),
            "only declared closed-schema fields",
            "remove the unknown field or negotiate a schema revision that declares it",
          );
        }
        continue;
      }
      const propertyValue = objectValue[key];
      if (propertyValue === undefined) continue;
      const propertyIssue = validateSchemaNode(
        propertySchema,
        propertyValue,
        documentValue,
        appendValidationPath(path, key),
        depth + 1,
      );
      if (propertyIssue !== null) return propertyIssue;
    }
  }
  return null;
}
