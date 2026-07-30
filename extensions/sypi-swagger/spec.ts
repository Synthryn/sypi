/**
 * sypi-swagger/spec — parse once to OpenAPI 3.1, then query version-agnostically.
 *
 * Ingest collapses the version matrix: `normalize` (YAML/JSON → object),
 * `upgrade` (2.0 / 3.0 / 3.1 → 3.1), `validate` (surface, don't fail on, spec
 * errors). Because `upgrade` already maps `definitions`→`components.schemas`,
 * body-param→`requestBody`, and `nullable`→type-array, every query below reads a
 * single shape regardless of the source version.
 *
 * The query layer never inlines transitively. List ops emit names + summaries.
 * Detail ops resolve `$ref` exactly ONE level and leave any deeper `$ref` as a
 * link object — which is what makes circular schemas safe: a cycle can only
 * form through a `$ref`, and a link is never followed.
 */
import { DEFAULT_SWAGGER_CONFIG } from "./config.ts";
import { SwaggerError } from "./net.ts";

/** A parsed, normalized OpenAPI 3.1 document plus ingest metadata. */
export interface NormalizedSpec {
  /** The upgraded 3.1 document. */
  doc: Record<string, unknown>;
  /** The source discriminator, e.g. "swagger 2.0" or "openapi 3.0.1". */
  sourceVersion: string;
  /** Non-fatal validation messages (spec still queryable). */
  warnings: string[];
}

// --- narrowing helpers (strict TS, no `any`) ------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

/** First non-empty string among the candidates, else undefined. */
function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const s = asString(value);
    if (s !== undefined && s !== "") return s;
  }
  return undefined;
}

// --- external-ref defense -------------------------------------------------

/** Every `$ref` string anywhere in the document. */
function collectRefs(node: unknown, out: string[]): void {
  const record = asRecord(node);
  if (record !== undefined) {
    const ref = asString(record["$ref"]);
    if (ref !== undefined) out.push(ref);
    for (const key of Object.keys(record)) collectRefs(record[key], out);
    return;
  }
  const array = asArray(node);
  if (array !== undefined) for (const item of array) collectRefs(item, out);
}

/** A `$ref` is internal iff it points inside this document (`#/...`). */
export function isInternalRef(ref: string): boolean {
  return ref.startsWith("#");
}

/**
 * Refuse a document that reaches outside itself unless explicitly opted in.
 * External `$ref`s (other URLs, `file:` paths, sibling files) are the LFI/SSRF
 * surface, so they are blocked by default.
 */
function assertRefsInternal(doc: Record<string, unknown>): void {
  const refs: string[] = [];
  collectRefs(doc, refs);
  const external = [...new Set(refs.filter((ref) => !isInternalRef(ref)))];
  if (external.length > 0) {
    const sample = external.slice(0, 5).join(", ");
    throw new SwaggerError(
      `spec has ${external.length} external/file $ref(s) (${sample}${external.length > 5 ? ", …" : ""}). ` +
        `Refused by default; pass allowExternalRefs:true to opt in.`,
    );
  }
}

// --- ingest ---------------------------------------------------------------

function detectVersion(raw: Record<string, unknown>): string {
  const swagger = asString(raw["swagger"]);
  if (swagger !== undefined) return `swagger ${swagger}`;
  const openapi = asString(raw["openapi"]);
  if (openapi !== undefined) return `openapi ${openapi}`;
  return "unknown";
}

/**
 * Parse spec text into a normalized 3.1 document. `allowExternalRefs` opts into
 * documents that reference outside themselves (still host-pinned at fetch time).
 */
export async function ingest(
  text: string,
  options: { allowExternalRefs: boolean },
): Promise<NormalizedSpec> {
  // The parser is ~28ms to evaluate and only op:load reaches it, so it loads on
  // first use rather than on every session start.
  const { normalize, upgrade, validate } = await import("@scalar/openapi-parser");
  const normalized = normalize(text);
  const raw = asRecord(normalized);
  if (raw === undefined) {
    throw new SwaggerError("spec did not parse to an object (not valid JSON/YAML OpenAPI?)");
  }
  const sourceVersion = detectVersion(raw);
  if (!("swagger" in raw) && !("openapi" in raw)) {
    throw new SwaggerError("missing `swagger`/`openapi` discriminator — not an OpenAPI document");
  }

  const upgraded = upgrade(structuredClone(raw));
  const doc = asRecord(upgraded.specification);
  if (doc === undefined) throw new SwaggerError("upgrade produced a non-object specification");

  if (!options.allowExternalRefs) assertRefsInternal(doc);

  const warnings: string[] = [];
  const result = await validate(structuredClone(doc));
  if (!result.valid) {
    for (const err of result.errors ?? []) {
      const where = errorLocation(err.path);
      warnings.push(where !== undefined ? `${where}: ${err.message}` : err.message);
    }
  }
  return { doc, sourceVersion, warnings };
}

/**
 * Where a validation error sits. The parser reports a JSON-pointer string; its
 * declared type says segment array. Accept either — guessing wrong turns every
 * invalid spec into a TypeError instead of the warning it should be.
 */
function errorLocation(path: unknown): string | undefined {
  const text = typeof path === "string" ? path : Array.isArray(path) ? path.join("/") : "";
  return text === "" ? undefined : text;
}

// --- one-level ref resolution (circular-safe) -----------------------------

function resolvePointer(doc: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = doc;
  for (const rawPart of ref.slice(2).split("/")) {
    const part = rawPart.replace(/~1/g, "/").replace(/~0/g, "~");
    const record = asRecord(node);
    if (record === undefined) return undefined;
    node = record[part];
  }
  return node;
}

/**
 * Copy `node`, following `$ref` at most `follow` more hops; every `$ref` beyond
 * that budget is preserved verbatim as a link. `depth` is a hard backstop so a
 * pathologically nested inline object can never blow the stack or the budget.
 */
function project(
  node: unknown,
  doc: Record<string, unknown>,
  follow: number,
  depth: number,
  maxDepth: number,
): unknown {
  if (depth > maxDepth) return "…(depth budget reached)";
  const record = asRecord(node);
  if (record !== undefined) {
    const ref = asString(record["$ref"]);
    if (ref !== undefined) {
      // Deeper than one level, unresolvable, or external → keep as a link.
      if (follow <= 0 || !isInternalRef(ref)) return { $ref: ref };
      const target = resolvePointer(doc, ref);
      if (target === undefined) return { $ref: ref, $note: "unresolved" };
      return project(target, doc, follow - 1, depth + 1, maxDepth);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      out[key] = project(record[key], doc, follow, depth + 1, maxDepth);
    }
    return out;
  }
  const array = asArray(node);
  if (array !== undefined) {
    return array.map((item) => project(item, doc, follow, depth + 1, maxDepth));
  }
  return node;
}

/** Resolve `node` one ref-level deep; nested refs become link objects. */
export function resolveOneLevel(
  node: unknown,
  doc: Record<string, unknown>,
  maxDepth: number = DEFAULT_SWAGGER_CONFIG.maxDepth,
): unknown {
  return project(node, doc, 1, 0, maxDepth);
}

// --- query layer ----------------------------------------------------------

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** One line in a list-endpoints result. */
export interface EndpointSummary {
  method: string;
  path: string;
  summary?: string;
  tags?: string[];
  operationId?: string;
}

function pathsOf(doc: Record<string, unknown>): Record<string, unknown> {
  return asRecord(doc["paths"]) ?? {};
}

function componentsSchemas(doc: Record<string, unknown>): Record<string, unknown> {
  return asRecord(asRecord(doc["components"])?.["schemas"]) ?? {};
}

/** Flat list of every operation, compact (no bodies). */
export function listEndpoints(doc: Record<string, unknown>): EndpointSummary[] {
  const out: EndpointSummary[] = [];
  const paths = pathsOf(doc);
  for (const path of Object.keys(paths)) {
    const item = asRecord(paths[path]);
    if (item === undefined) continue;
    for (const method of HTTP_METHODS) {
      const op = asRecord(item[method]);
      if (op === undefined) continue;
      const summary: EndpointSummary = { method: method.toUpperCase(), path };
      const text = firstString(op["summary"], op["description"]);
      if (text !== undefined) summary.summary = text;
      const tags = asArray(op["tags"])?.filter((t): t is string => typeof t === "string");
      if (tags !== undefined && tags.length > 0) summary.tags = tags;
      const operationId = asString(op["operationId"]);
      if (operationId !== undefined) summary.operationId = operationId;
      out.push(summary);
    }
  }
  return out;
}

/** A single operation, refs resolved one level. `undefined` if not found. */
export function describeEndpoint(
  doc: Record<string, unknown>,
  method: string,
  path: string,
  maxDepth?: number,
): unknown {
  const item = asRecord(pathsOf(doc)[path]);
  if (item === undefined) return undefined;
  const op = asRecord(item[method.toLowerCase()]);
  if (op === undefined) return undefined;
  // Path-level shared parameters apply to every operation; surface them too.
  const merged: Record<string, unknown> = { method: method.toUpperCase(), path, ...op };
  const shared = asArray(item["parameters"]);
  if (shared !== undefined && !("parameters" in op)) merged["parameters"] = shared;
  return resolveOneLevel(merged, doc, maxDepth);
}

/** A named schema from components, refs resolved one level. */
export function getSchema(doc: Record<string, unknown>, name: string, maxDepth?: number): unknown {
  const schema = componentsSchemas(doc)[name];
  if (schema === undefined) return undefined;
  return resolveOneLevel(schema, doc, maxDepth);
}

/** Schema names with a one-line hint each (compact). */
export function listSchemas(
  doc: Record<string, unknown>,
): Array<{ name: string; summary?: string }> {
  const schemas = componentsSchemas(doc);
  return Object.keys(schemas).map((name) => {
    const schema = asRecord(schemas[name]);
    const summary =
      schema !== undefined ? firstString(schema["title"], schema["description"]) : undefined;
    return summary !== undefined ? { name, summary } : { name };
  });
}

/** Security schemes plus the document-level security requirement. */
export function listSecurity(doc: Record<string, unknown>): {
  schemes: Record<string, unknown>;
  global: unknown;
} {
  const schemes = asRecord(asRecord(doc["components"])?.["securitySchemes"]) ?? {};
  return {
    schemes: resolveOneLevel(schemes, doc) as Record<string, unknown>,
    global: doc["security"] ?? [],
  };
}

/** Where a `search` looks. */
export type SearchScope = "endpoints" | "schemas" | "all";

/** One search hit. */
export interface SearchHit {
  kind: "endpoint" | "schema";
  ref: string;
  summary?: string;
}

/** Case-insensitive substring search over endpoint + schema names/summaries. */
export function search(
  doc: Record<string, unknown>,
  query: string,
  scope: SearchScope,
): SearchHit[] {
  const needle = query.toLowerCase();
  const hits: SearchHit[] = [];
  if (scope === "endpoints" || scope === "all") {
    for (const ep of listEndpoints(doc)) {
      const hay = [ep.method, ep.path, ep.summary ?? "", ep.operationId ?? "", ...(ep.tags ?? [])]
        .join(" ")
        .toLowerCase();
      if (hay.includes(needle)) {
        const hit: SearchHit = { kind: "endpoint", ref: `${ep.method} ${ep.path}` };
        if (ep.summary !== undefined) hit.summary = ep.summary;
        hits.push(hit);
      }
    }
  }
  if (scope === "schemas" || scope === "all") {
    for (const s of listSchemas(doc)) {
      if (`${s.name} ${s.summary ?? ""}`.toLowerCase().includes(needle)) {
        const hit: SearchHit = { kind: "schema", ref: s.name };
        if (s.summary !== undefined) hit.summary = s.summary;
        hits.push(hit);
      }
    }
  }
  return hits;
}
