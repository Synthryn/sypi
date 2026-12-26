import { builtinModules } from "node:module";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { parse } from "acorn";
import { rolldown } from "rolldown";

/** What a plugin's shipped code does that its manifest has to say. */
export interface SourceUse {
  readonly modules: ReadonlySet<string>;
  /** Calls `fetch` or opens a `WebSocket`. */
  readonly fetch: boolean;
  /** Variables read by name, without SyPi's own `SYPI_` ones. */
  readonly variables: ReadonlySet<string>;
  /** The whole environment is read, copied, or indexed by a computed name. */
  readonly wholeEnvironment: boolean;
}

/** The entry files the package's build command bundles. */
export function entryFiles(root: string): readonly string[] {
  const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    readonly scripts?: { readonly build?: string };
  };
  const command = scripts?.build ?? "";
  const lists = [...command.matchAll(/esbuild ([^&]+?) --/gu)].map(([, list]) => list ?? "");
  // A build script states its entries as `entryPoints`.
  const script = /node (\S+\.mjs)/u.exec(command)?.[1];
  if (script !== undefined)
    for (const [, list] of readFileSync(join(root, script), "utf8").matchAll(
      /entryPoints: \[([^\]]*)\]/gu,
    ))
      lists.push((list ?? "").replaceAll(/["',]/gu, " "));
  const files = lists.flatMap((list) => list.split(/\s+/u).filter(Boolean));
  if (files.length === 0) throw new Error(`${root}: no bundled entry file found`);
  return files.map((file) => join(root, file));
}

type Node = { readonly type: string; readonly [key: string]: unknown };
const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";
const literal = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Literal" && typeof node["value"] === "string"
    ? node["value"]
    : undefined;
const named = (node: unknown, name: string): boolean =>
  isNode(node) && node.type === "Identifier" && node["name"] === name;
const member = (node: Node): string | undefined => {
  const property = node["property"] as Node;
  return node["computed"] === true ? literal(property) : (property["name"] as string);
};
/** `process`, including the bundler's renamed import of `node:process`, and `globalThis.process`. */
const isProcess = (node: unknown): boolean =>
  isNode(node) &&
  (node.type === "Identifier"
    ? /^process(\$\d+)?$/u.test(node["name"] as string)
    : node.type === "MemberExpression" &&
      named(node["object"], "globalThis") &&
      member(node) === "process");

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
/** Whether a function or block introduces its own `fetch`, hiding the global one. */
function bindsFetch(node: Node): boolean {
  if (FUNCTIONS.has(node.type))
    return (node["params"] as unknown[]).some(
      (param) =>
        named(param, "fetch") ||
        (isNode(param) && param.type === "AssignmentPattern" && named(param["left"], "fetch")),
    );
  if (node.type !== "BlockStatement" && node.type !== "Program") return false;
  return (node["body"] as Node[]).some(
    (statement) =>
      (statement.type === "VariableDeclaration" &&
        (statement["declarations"] as Node[]).some((item) => named(item["id"], "fetch"))) ||
      (statement.type === "FunctionDeclaration" && named(statement["id"], "fetch")),
  );
}

/**
 * Bundles the entries the way the package ships them, so imports, dynamic imports and re-exports
 * are followed, then reads the syntax tree: text inside strings and comments does not count.
 */
export async function sourceUse(entries: readonly string[]): Promise<SourceUse> {
  const modules = new Set<string>();
  const variables = new Set<string>();
  let fetch = false;
  let wholeEnvironment = false;
  const builtin = new Set(builtinModules);
  const module = (specifier: string | undefined): void => {
    if (specifier === undefined) return;
    const bare = specifier.replace(/^node:/u, "");
    if (builtin.has(bare) || specifier.startsWith("node:")) modules.add(bare);
  };
  const visit = (node: Node, parent: Node | undefined, key: string, local: boolean): void => {
    const shadowed = local || bindsFetch(node);
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ImportExpression" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration"
    )
      module(literal(node["source"]));
    if (node.type === "CallExpression") {
      const callee = node["callee"] as Node;
      const loads =
        named(callee, "require") ||
        named(callee, "__require") ||
        (callee.type === "MemberExpression" && member(callee) === "getBuiltinModule");
      if (loads) module(literal((node["arguments"] as unknown[])[0]));
    }
    if (node.type === "NewExpression" && named(node["callee"], "WebSocket")) fetch = true;
    if (node.type === "MemberExpression" && named(node["object"], "globalThis"))
      if (member(node) === "fetch" || member(node) === "WebSocket") fetch = true;
    if (!shadowed && node.type === "Identifier" && node["name"] === "fetch") {
      const label =
        (parent?.type === "MemberExpression" &&
          key === "property" &&
          parent["computed"] !== true) ||
        (key === "key" && parent?.["shorthand"] !== true && parent?.["computed"] !== true);
      if (!label) fetch = true;
    }
    // `const { env } = process` takes the whole environment with it.
    if (node.type === "VariableDeclarator" && isProcess(node["init"])) wholeEnvironment = true;
    if (node.type === "MemberExpression" && isProcess(node["object"]) && member(node) === "env") {
      const name =
        parent?.type === "MemberExpression" && key === "object" ? member(parent) : undefined;
      if (name === undefined) wholeEnvironment = true;
      else if (!name.startsWith("SYPI_")) variables.add(name);
    }
    for (const [childKey, child] of Object.entries(node))
      for (const item of Array.isArray(child) ? child : [child])
        if (isNode(item)) visit(item, node, childKey, shadowed);
  };
  for (const input of entries) {
    const bundle = await rolldown({
      input,
      platform: "node",
      external: (specifier) => specifier.startsWith("node:") || builtin.has(specifier),
      logLevel: "silent",
    });
    const { output } = await bundle.generate({ format: "esm" });
    await bundle.close();
    for (const chunk of output)
      if (chunk.type === "chunk")
        visit(
          parse(chunk.code, { ecmaVersion: "latest", sourceType: "module" }) as unknown as Node,
          undefined,
          "",
          false,
        );
  }
  return { modules, fetch, variables, wholeEnvironment };
}

const NETWORK = ["http", "https", "http2", "net", "tls", "dgram"];

/**
 * One sentence per thing the code does that the manifest does not say. It cannot tell where a file
 * write goes, so an empty list does not prove `outsideWrites` complete.
 */
export function undeclared(
  use: SourceUse,
  declared: Readonly<Partial<Record<string, readonly string[]>>>,
): readonly string[] {
  const has = (...keys: string[]) => keys.some((key) => (declared[key]?.length ?? 0) > 0);
  const missing: string[] = [];
  const uses = (module: string) => use.modules.has(module);
  if (uses("child_process") && !has("programs"))
    missing.push("starts programs (node:child_process) but declares no machineUse.programs");
  if (NETWORK.some(uses) && !has("network", "listen"))
    missing.push("uses a node network module but declares no machineUse.network or listen");
  if (use.fetch && !has("network"))
    missing.push("calls fetch or WebSocket but declares no machineUse.network");
  if (uses("sqlite") && !has("reads", "workspaceWrites", "outsideWrites"))
    missing.push("opens databases (node:sqlite) but declares no machineUse.reads or writes");
  for (const name of use.variables)
    if (!declared["environment"]?.includes(name))
      missing.push(`reads ${name} but machineUse.environment does not list it`);
  if (use.wholeEnvironment && !has("environment"))
    missing.push("reads its whole environment but declares no machineUse.environment");
  return missing;
}
