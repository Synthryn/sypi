export class SwaggerError extends Error {}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function listEndpoints(doc: Record<string, unknown>): readonly Record<string, unknown>[] {
  const paths = record(doc["paths"]) ?? {};
  const out: Record<string, unknown>[] = [];
  for (const [path, value] of Object.entries(paths)) {
    const item = record(value);
    if (item === undefined) continue;
    for (const method of ["get", "put", "post", "delete", "options", "head", "patch", "trace"]) {
      const operation = record(item[method]);
      if (operation !== undefined)
        out.push({
          method: method.toUpperCase(),
          path,
          ...(typeof operation["summary"] === "string" ? { summary: operation["summary"] } : {}),
          ...(Array.isArray(operation["tags"])
            ? { tags: operation["tags"].filter((tag): tag is string => typeof tag === "string") }
            : {}),
        });
    }
  }
  return out;
}

export function listSchemas(doc: Record<string, unknown>): readonly string[] {
  const schemas = record(record(doc["components"])?.["schemas"]) ?? {};
  return Object.keys(schemas).toSorted();
}

function pointer(doc: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    const value = record(node);
    if (value === undefined) return undefined;
    node = value[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return node;
}

function project(
  node: unknown,
  doc: Record<string, unknown>,
  follows: number,
  depth: number,
  maxDepth: number,
): unknown {
  if (depth > maxDepth) return "…(depth budget reached)";
  const value = record(node);
  if (value === undefined)
    return Array.isArray(node)
      ? node.map((item) => project(item, doc, follows, depth + 1, maxDepth))
      : node;
  const ref = value["$ref"];
  if (typeof ref === "string") {
    const target = follows > 0 ? pointer(doc, ref) : undefined;
    return target === undefined
      ? { $ref: ref }
      : project(target, doc, follows - 1, depth + 1, maxDepth);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      project(child, doc, follows, depth + 1, maxDepth),
    ]),
  );
}

export function schema(doc: Record<string, unknown>, name: string, maxDepth = 8): unknown {
  const value = record(record(doc["components"])?.["schemas"])?.[name];
  return value === undefined ? undefined : project(value, doc, 1, 0, maxDepth);
}

export function endpoint(
  doc: Record<string, unknown>,
  method: string,
  path: string,
  maxDepth = 8,
): unknown {
  const value = record(record(doc["paths"])?.[path])?.[method.toLowerCase()];
  return value === undefined
    ? undefined
    : project({ method: method.toUpperCase(), path, ...record(value) }, doc, 1, 0, maxDepth);
}

export function listSecurity(doc: Record<string, unknown>): Record<string, unknown> {
  return {
    schemes: record(record(doc["components"])?.["securitySchemes"]) ?? {},
    global: doc["security"] ?? [],
  };
}

export function search(
  doc: Record<string, unknown>,
  needle: string,
  scope: "endpoints" | "schemas" | "all",
): readonly Record<string, unknown>[] {
  const query = needle.toLowerCase();
  const hits: Record<string, unknown>[] = [];
  if (scope !== "schemas")
    for (const item of listEndpoints(doc)) {
      const method = item["method"];
      const path = item["path"];
      if (
        typeof method === "string" &&
        typeof path === "string" &&
        JSON.stringify(item).toLowerCase().includes(query)
      )
        hits.push({
          kind: "endpoint",
          ref: `${method} ${path}`,
          ...(typeof item["summary"] === "string" ? { summary: item["summary"] } : {}),
        });
    }
  if (scope !== "endpoints")
    for (const name of listSchemas(doc))
      if (name.toLowerCase().includes(query)) hits.push({ kind: "schema", ref: name });
  return hits;
}
