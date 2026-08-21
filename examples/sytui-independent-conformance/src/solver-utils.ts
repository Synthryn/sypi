import { asObject, required, stringValue, type JsonObject, type JsonValue } from "./json.js";

export const UINT64 = /^(0|[1-9][0-9]{0,19})$/u;
export const HASH = /^[a-f0-9]{64}$/u;
export const IDENTIFIER = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
export const LAYOUT_KINDS = new Set(["cells", "percent", "fraction", "auto"]);
export const DIRECTIONS = new Set(["row", "column"]);
export const RECOVERY_OUTCOMES = new Set([
  "closed",
  "completed",
  "desynchronized",
  "failed",
  "unavailable",
]);

export function asEnvelope(value: JsonValue, label: string, expectedKind: string): JsonObject {
  const root = asObject(value, label);
  if (stringValue(required(root, "format", label), `${label} format`) !== "sytui-independent-v0") {
    throw new Error("SYTUI_FIXTURE_FORMAT_UNSUPPORTED");
  }
  if (stringValue(required(root, "kind", label), `${label} kind`) !== expectedKind) {
    throw new Error("SYTUI_FIXTURE_KIND_UNSUPPORTED");
  }
  return root;
}

export function decimalId(value: JsonValue, label: string): string {
  const id = stringValue(value, label);
  if (!UINT64.test(id)) throw new Error(`SYTUI_UINT64_INVALID:${label}`);
  return id;
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function uniqueIds(values: readonly JsonValue[], label: string): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [index, entry] of values.entries()) {
    const object = asObject(entry, `${label} ${index}`);
    const id = decimalId(required(object, "id", `${label} ${index}`), `${label} id`);
    if (ids.has(id)) throw new Error("SYTUI_DUPLICATE_ID");
    ids.add(id);
  }
  return ids;
}
