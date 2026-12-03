import { lstatSync, readFileSync } from "node:fs";
import { extname, relative } from "node:path";
import type {
  ClassElement,
  Declaration,
  EnumMember,
  Node,
  SourceFile,
  TypeElement,
} from "typescript";
import { FAMILIES, loadTypescript, type TS } from "./ast-search.ts";
import type { Limits } from "./limits.ts";
import { BUDGET, size, type Obj } from "./shape.ts";
import { plural } from "sypi/sdk/host";

export interface Symbol {
  kind: string;
  name: string;
  /** One-based line of the declaration. */
  line: number;
  /** The declaration up to its body, on one line. */
  signature: string;
  /** Nesting: 0 for top level, 1 for a member or a namespace's contents. */
  depth: number;
  exported: boolean;
}

const SIGNATURE_CHARS = 160;
const EXTENSIONS = new Set(Object.values(FAMILIES).flatMap((family) => family.extensions));

/** Top-level declarations of a file, with the members of classes, interfaces, enums and namespaces. */
export function symbolsOf(ts: TS, source: SourceFile): Symbol[] {
  const out: Symbol[] = [];
  const add = (node: Node, kind: string, name: string, depth: number, end?: number) => {
    const start = node.getStart(source);
    // Without a body to stop at, the first line is the signature.
    const text = source.text.slice(start, end ?? node.getEnd());
    const flat = (end === undefined ? (text.split("\n")[0] ?? "") : text)
      .replace(/\s+/gu, " ")
      .trim()
      .replace(/\s*(?:\{\s*\}?|;)$/u, "");
    out.push({
      kind,
      name,
      line: source.getLineAndCharacterOfPosition(start).line + 1,
      signature: flat.length > SIGNATURE_CHARS ? `${flat.slice(0, SIGNATURE_CHARS)}…` : flat,
      depth,
      exported: (ts.getCombinedModifierFlags(node as Declaration) & ts.ModifierFlags.Export) !== 0,
    });
  };
  const members = (list: readonly (ClassElement | TypeElement | EnumMember)[], depth: number) => {
    for (const member of list) {
      const name = ts.isConstructorDeclaration(member)
        ? "constructor"
        : (member.name?.getText(source) ?? "");
      if (!name) continue;
      const kind = ts.isConstructorDeclaration(member)
        ? "constructor"
        : ts.isMethodDeclaration(member) || ts.isMethodSignature(member)
          ? "method"
          : ts.isGetAccessorDeclaration(member)
            ? "getter"
            : ts.isSetAccessorDeclaration(member)
              ? "setter"
              : ts.isPropertyDeclaration(member) || ts.isPropertySignature(member)
                ? "property"
                : ts.isEnumMember(member)
                  ? "member"
                  : "";
      if (!kind) continue;
      const body =
        ts.isMethodDeclaration(member) ||
        ts.isConstructorDeclaration(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
          ? member.body
          : undefined;
      add(member, kind, name, depth, body?.getStart(source));
    }
  };
  const statements = (list: readonly Node[], depth: number) => {
    for (const node of list) {
      if (ts.isFunctionDeclaration(node))
        add(node, "function", node.name?.text ?? "default", depth, node.body?.getStart(source));
      else if (ts.isClassDeclaration(node)) {
        add(node, "class", node.name?.text ?? "default", depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (ts.isInterfaceDeclaration(node)) {
        add(node, "interface", node.name.text, depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (ts.isEnumDeclaration(node)) {
        add(node, "enum", node.name.text, depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (ts.isTypeAliasDeclaration(node)) add(node, "type", node.name.text, depth);
      else if (ts.isModuleDeclaration(node)) {
        add(node, "namespace", node.name.getText(source), depth, node.body?.getStart(source));
        if (node.body && ts.isModuleBlock(node.body)) statements(node.body.statements, depth + 1);
      } else if (ts.isVariableStatement(node))
        for (const declaration of node.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const init = declaration.initializer;
          const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
          const kind = fn
            ? "function"
            : node.declarationList.flags & ts.NodeFlags.Const
              ? "const"
              : "variable";
          add(
            node.declarationList.declarations.length === 1 ? node : declaration,
            kind,
            declaration.name.text,
            depth,
            fn ? init.body.getStart(source) : undefined,
          );
        }
    }
  };
  statements(source.statements, 0);
  return out;
}

/** A file's declarations as a table (line, kind, signature), read with the bundled parser. */
export async function outline(file: string, workspace: string, limits: Limits): Promise<Obj> {
  const path = relative(workspace, file).split("\\").join("/");
  if (!EXTENSIONS.has(extname(file).toLowerCase()))
    throw new Error(
      `Unsupported: outline reads TypeScript and JavaScript files (${[...EXTENSIONS].join(" ")}), not ${path}`,
    );
  if (lstatSync(file).size > limits.maxFileBytes)
    throw new Error(`${path} is larger than maxFileBytes`);
  const ts = await loadTypescript();
  const all = symbolsOf(
    ts,
    ts.createSourceFile(path, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true),
  );
  const rows: string[][] = [];
  let bytes = 0;
  for (const found of all.slice(0, limits.outlineMaxSymbols)) {
    const row = [String(found.line), found.kind, `${"  ".repeat(found.depth)}${found.signature}`];
    bytes += size(row) + 1;
    if (bytes > BUDGET) break;
    rows.push(row);
  }
  return {
    type: "outline",
    summary:
      all.length === 0
        ? `No declarations in ${path}`
        : `${plural(all.length, "declaration")} in ${path}`,
    count: all.length,
    truncated: rows.length < all.length,
    columns: ["line", "kind", "signature"],
    rows,
  };
}
