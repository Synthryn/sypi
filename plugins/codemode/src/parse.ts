import { parse } from "acorn";
import { Fatal, type N } from "./values.ts";

/** Node types the interpreter runs. Everything else is refused with its name, before anything runs. */
const ALLOWED = new Set([
  "Program",
  "ExpressionStatement",
  "VariableDeclaration",
  "VariableDeclarator",
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ReturnStatement",
  "IfStatement",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
  "WhileStatement",
  "DoWhileStatement",
  "BreakStatement",
  "ContinueStatement",
  "ThrowStatement",
  "TryStatement",
  "CatchClause",
  "BlockStatement",
  "SwitchStatement",
  "SwitchCase",
  "EmptyStatement",
  "Identifier",
  "Literal",
  "TemplateLiteral",
  "TemplateElement",
  "ArrayExpression",
  "ObjectExpression",
  "Property",
  "SpreadElement",
  "MemberExpression",
  "ChainExpression",
  "CallExpression",
  "NewExpression",
  "UnaryExpression",
  "UpdateExpression",
  "BinaryExpression",
  "LogicalExpression",
  "AssignmentExpression",
  "ConditionalExpression",
  "SequenceExpression",
  "AwaitExpression",
  "ObjectPattern",
  "ArrayPattern",
  "RestElement",
  "AssignmentPattern",
]);
const HINTS: Record<string, string> = {
  ClassDeclaration: "classes are not available; use plain objects and functions",
  ClassExpression: "classes are not available; use plain objects and functions",
  ImportDeclaration: "imports are not available; call tools through `tools`",
  ImportExpression: "dynamic import is not available; call tools through `tools`",
  ExportNamedDeclaration: "exports are not available; `return` the result",
  ThisExpression: "`this` is not available; pass values as arguments",
  TaggedTemplateExpression: "tagged templates are not available",
  YieldExpression: "generators are not available",
  LabeledStatement: "labels are not available",
  WithStatement: "`with` is not available",
  DebuggerStatement: "`debugger` is not available",
  MetaProperty: "`new.target` and `import.meta` are not available",
  Super: "classes are not available",
};
/** Names with host meaning; a program cannot reach them, and saying so beats a bare "not defined". */
const GLOBALS = new Set([
  "eval",
  "Function",
  "globalThis",
  "global",
  "window",
  "self",
  "process",
  "require",
  "module",
  "exports",
  "Reflect",
  "Proxy",
  "Symbol",
  "WeakMap",
  "WeakSet",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
  "fetch",
  "Buffer",
  "Atomics",
  "SharedArrayBuffer",
]);
const BINARY = new Set(["instanceof"]);

const refuse = (node: N, message: string, hint?: string): never => {
  throw new Fatal("unsupported-syntax", message, {
    line: lineOf(node),
    column: columnOf(node),
    ...(hint ? { hint } : {}),
  });
};
let source = "";
const position = (offset: number): { line: number; column: number } => {
  const before = source.slice(0, offset);
  return { line: before.split("\n").length, column: offset - before.lastIndexOf("\n") };
};
const lineOf = (node: N) => position(node.start).line;
const columnOf = (node: N) => position(node.start).column;

function check(node: N, parent: N | undefined): void {
  if (!ALLOWED.has(node.type))
    refuse(
      node,
      `${node.type.replace(/([a-z])([A-Z])/gu, "$1 $2").toLowerCase()} is not supported`,
      HINTS[node.type],
    );
  switch (node.type) {
    case "Identifier":
      if (GLOBALS.has(node["name"] as string))
        refuse(
          node,
          `\`${node["name"] as string}\` is not available`,
          "the program only has `tools`, the standard data helpers and `$codemode.search`",
        );
      break;
    case "VariableDeclaration":
      if (node["kind"] === "var") refuse(node, "`var` is not supported", "use `let` or `const`");
      break;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      if (node["generator"]) refuse(node, "generators are not supported", HINTS["YieldExpression"]);
      break;
    case "Property":
      if (node["kind"] !== "init") refuse(node, "getters and setters are not supported");
      break;
    case "UnaryExpression":
      if (node["operator"] === "delete")
        refuse(node, "`delete` is not supported", "build a new object without the key");
      break;
    case "BinaryExpression":
      if (BINARY.has(node["operator"] as string))
        refuse(
          node,
          `\`${node["operator"] as string}\` is not supported`,
          "use `Array.isArray` or compare fields",
        );
      break;
    case "Literal":
      if (typeof node["value"] === "bigint") refuse(node, "BigInt is not supported");
      break;
    case "MemberExpression":
      if (
        !node["computed"] &&
        ["constructor", "__proto__", "prototype"].includes(
          (node["property"] as N)["name"] as string,
        )
      )
        refuse(
          node,
          `\`${(node["property"] as N)["name"] as string}\` is not available`,
          "the language has no prototypes or constructors",
        );
      break;
    case "NewExpression":
      if ((node["callee"] as N).type !== "Identifier")
        refuse(node, "`new` needs a name such as Map, Set, Date, Error or Promise");
      break;
  }
  void parent;
}

/** Walks every child node (arrays and single nodes) without knowing the shape of each type. */
function walk(node: N, parent: N | undefined): void {
  check(node, parent);
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
    for (const child of Array.isArray(value) ? value : [value])
      if (child && typeof child === "object" && typeof (child as N).type === "string")
        walk(child as N, node);
  }
}

/** Parses a program (top-level `await` and `return` allowed) and refuses anything outside the supported subset. */
export function parseProgram(code: string): N[] {
  source = code;
  let program: N;
  try {
    program = parse(code, {
      ecmaVersion: 2022,
      sourceType: "script",
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      locations: false,
      // Deliberate: acorn's own node type is looser than the subset type `N` checked below.
    }) as unknown as N;
  } catch (error) {
    const raised = error as { message: string; pos?: number };
    const at = position(raised.pos ?? 0);
    throw new Fatal("parse", raised.message.replace(/ \(\d+:\d+\)$/u, ""), at);
  }
  walk(program, undefined);
  return program["body"] as N[];
}
