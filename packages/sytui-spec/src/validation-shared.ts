import type { ContractErrorCode } from "./errors.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import type { JsonSchemaNode } from "./schema-documents.ts";

export interface ValidationIssue {
  readonly code: ContractErrorCode;
  readonly path: string;
  readonly expected: string;
  readonly remedy: string;
}

export const UINT64_MAX = 18_446_744_073_709_551_615n;
export const MAX_SCHEMA_DEPTH = 512;
export const MAX_GRAPH_DEPTH = 4096;

export function detectGraphCycle(
  childrenByNode: ReadonlyMap<string, readonly JsonValue[]>,
  path: string,
): ValidationIssue | null {
  const state = new Map<string, "active" | "complete">();
  const visit = (id: string, depth: number): ValidationIssue | null => {
    if (depth > MAX_GRAPH_DEPTH) {
      return issue(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
        path,
        `an ownership graph depth no greater than ${MAX_GRAPH_DEPTH}`,
        "reduce the candidate graph depth before retrying",
      );
    }
    const existing = state.get(id);
    if (existing === "active") {
      return issue(
        "SYTUI_GRAPH_CYCLE",
        path,
        "an acyclic ownership graph",
        "remove the ownership cycle and retain explicit non-owning relationships",
      );
    }
    if (existing === "complete") return null;
    state.set(id, "active");
    for (const child of childrenByNode.get(id) ?? []) {
      if (typeof child !== "string") continue;
      const childIssue = visit(child, depth + 1);
      if (childIssue !== null) return childIssue;
    }
    state.set(id, "complete");
    return null;
  };
  for (const id of childrenByNode.keys()) {
    const graphIssue = visit(id, 0);
    if (graphIssue !== null) return graphIssue;
  }
  return null;
}

export function collectUniqueIds(
  values: readonly JsonValue[],
  path: string,
): Readonly<{ readonly ids: ReadonlySet<string>; readonly issue: ValidationIssue | null }> {
  const ids = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const id = stringField(asJsonObject(values[index]), "id");
    if (id === null) return { ids, issue: internalShapeIssue(`${path}[${index}].id`) };
    if (ids.has(id)) {
      return {
        ids,
        issue: crossReferenceIssue(`${path}[${index}].id`, "a unique abstract 64-bit ID"),
      };
    }
    ids.add(id);
  }
  return { ids, issue: null };
}

export function primitiveKindsAgree(kind: string, propsKind: string): boolean {
  const expected = new Map<string, string>([
    ["CustomSurface", "custom-surface"],
    ["Input", "input"],
    ["Overlay", "overlay"],
    ["Portal", "portal"],
    ["ScrollArea", "scroll-area"],
    ["Text", "text"],
    ["View", "view"],
  ]);
  return expected.get(kind) === propsKind;
}

export function base64ByteLength(value: string): number | null {
  if (value.length === 0) return 0;
  if (value.length % 4 !== 0) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

export function matchesType(type: NonNullable<JsonSchemaNode["type"]>, value: JsonValue): boolean {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value);
    case "null":
      return value === null;
    case "number":
      return typeof value === "number";
    case "object":
      return asJsonObject(value) !== null;
    case "string":
      return typeof value === "string";
  }
}

export function asJsonObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !isJsonArray(value) ? value : null;
}

export function asJsonArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

export function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function stringField(value: JsonObject | null, key: string): string | null {
  const field = value?.[key];
  return typeof field === "string" ? field : null;
}

export function numberField(value: JsonObject | null, key: string): number | null {
  const field = value?.[key];
  return typeof field === "number" ? field : null;
}

export function uint64Field(value: JsonObject | null, key: string): bigint | null {
  const field = stringField(value, key);
  return field === null ? null : BigInt(field);
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function issue(
  code: ContractErrorCode,
  path: string,
  expected: string,
  remedy: string,
): ValidationIssue {
  return { code, path, expected, remedy };
}

export function crossReferenceIssue(path: string, expected: string): ValidationIssue {
  return issue(
    "SYTUI_CROSS_REFERENCE_INVALID",
    path,
    expected,
    "correct the reference against the same complete candidate before retrying",
  );
}

export function resourceIssue(path: string, expected: string): ValidationIssue {
  return issue(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    path,
    expected,
    "reduce the candidate to the negotiated numeric resource profile before retrying",
  );
}

export function orderedIssue(path: string): ValidationIssue {
  return crossReferenceIssue(
    path,
    "strictly ordered sequence values and nondecreasing virtual time",
  );
}

export function internalShapeIssue(path: string): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    "the validated closed-schema shape",
    "restore the exact schema artifact and retry validation",
  );
}

export function lengthIssue(
  path: string,
  kind: "array" | "string",
  limit: number,
  direction: "maximum" | "minimum",
): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    `${direction} ${kind} length ${limit}`,
    `adjust the ${kind} length to the declared resource bound`,
  );
}

export function rangeIssue(
  path: string,
  limit: number,
  direction: "maximum" | "minimum",
): ValidationIssue {
  return issue(
    "SYTUI_SCHEMA_VALIDATION_FAILED",
    path,
    `${direction} numeric value ${limit}`,
    "use a value within the declared safe numeric range",
  );
}

export function appendValidationPath(path: string, key: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(key)) return `${path}.${key}`;
  return `${path}[<key:length=${key.length}>]`;
}

export function appendUnknownValidationPath(path: string, key: string): string {
  return `${path}[<unknown-key:length=${key.length}>]`;
}
