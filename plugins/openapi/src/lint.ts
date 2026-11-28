import { isObj, pointer, unescape, type Obj, type Spec } from "./spec.ts";

export type Severity = "error" | "warning";
export interface Issue {
  readonly severity: Severity;
  readonly code: string;
  readonly where: string;
  readonly message: string;
}
export const RULES = [
  "missing-operation-id",
  "duplicate-operation-id",
  "unresolved-ref",
  "external-ref",
  "unused-schema",
  "undeclared-path-param",
  "unused-path-param",
  "no-responses",
] as const;

interface Ref {
  readonly ref: string;
  readonly where: string;
}

/** Every `$ref` (and discriminator mapping target) in the document, with where it stands. */
function refsIn(node: unknown, where: string, out: Ref[]): Ref[] {
  if (Array.isArray(node)) node.forEach((item, at) => refsIn(item, `${where}[${at}]`, out));
  else if (isObj(node)) {
    for (const [key, value] of Object.entries(node)) {
      const here = where === "" ? key : `${where}.${key}`;
      if (key === "$ref" && typeof value === "string") out.push({ ref: value, where });
      else if (key === "mapping" && isObj(value))
        for (const target of Object.values(value))
          if (typeof target === "string")
            out.push({
              ref: target.includes("#") ? target : `#/components/schemas/${target}`,
              where: here,
            });
      if (key !== "$ref") refsIn(value, here, out);
    }
  }
  return out;
}

function schemaTable(root: Obj): { prefix: string; table: Obj } | undefined {
  const components = root["components"];
  if (isObj(components) && isObj(components["schemas"]))
    return { prefix: "#/components/schemas/", table: components["schemas"] };
  if (isObj(root["definitions"])) return { prefix: "#/definitions/", table: root["definitions"] };
  return undefined;
}

/** Schema names nothing reachable from the paths and other components refers to. */
function unusedSchemas(root: Obj): string[] {
  const found = schemaTable(root);
  if (!found) return [];
  const { prefix, table } = found;
  const outside: Obj = { ...root };
  if (isObj(outside["components"]))
    outside["components"] = { ...outside["components"], schemas: {} };
  delete outside["definitions"];
  const wanted = new Set<string>();
  const queue = refsIn(outside, "", []).map((item) => item.ref);
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    if (!ref.startsWith(prefix)) continue;
    const name = unescape(ref.slice(prefix.length).split("/")[0] ?? "");
    if (wanted.has(name) || !Object.hasOwn(table, name)) continue;
    wanted.add(name);
    queue.push(...refsIn(table[name], "", []).map((item) => item.ref));
  }
  return Object.keys(table).filter((name) => !wanted.has(name));
}

/** Problems in the document itself; `ignore` names rules the person turned off. */
export function lint(spec: Spec, ignore: readonly string[] = []): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Severity, code: string, where: string, message: string) => {
    if (!ignore.includes(code)) issues.push({ severity, code, where, message });
  };
  const seen = new Map<string, string>();
  for (const op of spec.operations) {
    if (!op.named) add("warning", "missing-operation-id", op.key, "has no operationId");
    else {
      const first = seen.get(op.id);
      if (first !== undefined)
        add(
          "error",
          "duplicate-operation-id",
          op.key,
          `operationId ${op.id} is also used by ${first}`,
        );
      else seen.set(op.id, op.key);
    }
    if (op.replies.length === 0) add("error", "no-responses", op.key, "declares no responses");
    const declared = new Set(
      op.params.filter((param) => param.in === "path").map((param) => param.name),
    );
    const templated = new Set(
      [...op.path.matchAll(/\{([^}]+)\}/gu)].map((match) => match[1] ?? ""),
    );
    for (const name of templated)
      if (!declared.has(name))
        add(
          "error",
          "undeclared-path-param",
          op.key,
          `the path has {${name}} but no path parameter ${name}`,
        );
    for (const name of declared)
      if (!templated.has(name))
        add("warning", "unused-path-param", op.key, `path parameter ${name} is not in the path`);
  }
  for (const { ref, where } of refsIn(spec.root, "", [])) {
    if (!ref.startsWith("#"))
      add("warning", "external-ref", where, `${ref} is in another document and is not followed`);
    else if (pointer(spec.root, ref) === undefined)
      add("error", "unresolved-ref", where, `${ref} does not exist`);
  }
  const place = schemaTable(spec.root)?.prefix.slice(2) ?? "";
  for (const name of unusedSchemas(spec.root))
    add("warning", "unused-schema", `${place}${name}`, `schema ${name} is never referenced`);
  return issues;
}

export const summary = (issues: readonly Issue[]): { errors: number; warnings: number } => ({
  errors: issues.filter((issue) => issue.severity === "error").length,
  warnings: issues.filter((issue) => issue.severity === "warning").length,
});
