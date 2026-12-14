import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseSync } from "rolldown/utils";
import { expect, it } from "vitest";

const SRC = resolve("packages/runtime/src");
/** The only file a client socket frame enters through: its calls carry no re-entry marker. */
const CLIENT_SOCKET = "service/application/request-dispatch.ts";
/** Where `dispatchCore` is defined, installed on the context and typed. */
const DEFINITIONS = new Set([
  "service/application/dispatch/router.ts",
  "service/application/context.ts",
]);

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

/** `dispatchCore` as an identifier, a `.dispatchCore` member or a `["dispatchCore"]` member. */
function isNamed(node: unknown): boolean {
  if (!isNode(node)) return false;
  if (node.type === "Identifier") return node["name"] === "dispatchCore";
  if (node.type !== "MemberExpression") return false;
  const property = node["property"] as Node;
  return node["computed"] === true
    ? property.type === "Literal" && property["value"] === "dispatchCore"
    : property["name"] === "dispatchCore";
}

/** Every way the source reaches `dispatchCore` that is not a classified call, as `file:line why`. */
function unclassified(path: string, text: string): string[] {
  const parsed = parseSync(path, text);
  if (parsed.errors.length) throw new Error(`${path}: ${parsed.errors[0]?.message}`);
  const out: string[] = [];
  const at = (node: Node, why: string) =>
    out.push(`${path}:${text.slice(0, node["start"] as number).split("\n").length} ${why}`);
  const visit = (node: Node, parent: Node | undefined): void => {
    const callee = parent?.type === "CallExpression" && parent["callee"] === node;
    if (node.type === "CallExpression" && isNamed(node["callee"])) {
      // A re-entry says so with a literal `true` as its fifth argument.
      const marker = (node["arguments"] as Node[])[4];
      if (path !== CLIENT_SOCKET && !(marker?.type === "Literal" && marker["value"] === true))
        at(node, "dispatchCore call is neither the client socket path nor a marked re-entry");
    } else if (
      isNamed(node) &&
      !callee &&
      !(parent?.type === "MemberExpression" && parent["property"] === node)
    ) {
      // Aliasing it, passing it on or renaming it on destructuring would hide calls from this check.
      const destructured =
        node.type === "Identifier" && parent?.type === "Property" && parent["value"] === node;
      const key = parent?.type === "Property" && parent["key"] === node && !parent["computed"];
      if (!(destructured && parent?.type === "Property") && !key)
        at(node, "dispatchCore is used without being called");
    }
    if (node.type === "Property" && isNamed(node["key"]) && !node["computed"]) {
      const inPattern = parent?.type === "ObjectPattern";
      const value = node["value"] as Node;
      if (!inPattern || value.type !== "Identifier" || value["name"] !== "dispatchCore")
        at(node, "dispatchCore is passed on or renamed");
    }
    for (const [name, child] of Object.entries(node)) {
      if (name === "parent") continue;
      for (const item of Array.isArray(child) ? child : [child])
        if (isNode(item)) visit(item, node);
    }
  };
  visit(parsed.program as unknown as Node, undefined);
  return out;
}

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
    .map((name) => join(directory, name));
}

it("every dispatchCore call in the runtime is the client socket path or a marked re-entry", () => {
  const found: string[] = [];
  let files = 0;
  for (const full of sources(SRC)) {
    const path = relative(SRC, full);
    if (DEFINITIONS.has(path)) continue;
    const text = readFileSync(full, "utf8");
    if (!text.includes("dispatchCore")) continue;
    files += 1;
    found.push(...unclassified(path, text));
  }
  expect(files).toBeGreaterThanOrEqual(5);
  expect(found).toEqual([]);
});

it("the check tells a marked re-entry from an unmarked call and from an alias", () => {
  const check = (code: string) => unclassified("service/application/x.ts", code);
  expect(check("ctx.dispatchCore(f, 'user', s, c, true);")).toEqual([]);
  expect(check("const { dispatchCore } = ctx; dispatchCore(f, 'user', s, c, true);")).toEqual([]);
  expect(check("ctx.dispatchCore(f, 'user', s, c);")).toHaveLength(1);
  expect(check("ctx.dispatchCore(f, 'user', s, c, reentry);")).toHaveLength(1);
  expect(check("const { dispatchCore } = ctx; dispatchCore(f, 'user', s, c);")).toHaveLength(1);
  expect(check("const go = ctx.dispatchCore; go(f);")).toHaveLength(1);
  expect(check("const { dispatchCore: go } = ctx; go(f);")).toHaveLength(1);
  expect(check("const { dispatchCore } = ctx; run(dispatchCore);")).toHaveLength(1);
  expect(check("run({ dispatchCore });")).toHaveLength(1);
  expect(check("ctx.dispatchCore.call(ctx, f, 'user', s, c);")).toHaveLength(1);
  expect(check("ctx['dispatchCore'](f, 'user', s, c);")).toHaveLength(1);
  expect(check("ctx.dispatchCore?.(f, 'user', s, c, true);")).toEqual([]);
});
