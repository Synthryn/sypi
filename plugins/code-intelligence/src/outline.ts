import { lstatSync, readFileSync } from "node:fs";
import { extname, relative } from "node:path";
import {
  ModifierFlags,
  NodeFlags,
  type ClassElement,
  type Declaration,
  type EnumMember,
  type Node,
  type SourceFile,
  type TypeElement,
} from "typescript/ast";
import {
  isArrowFunction,
  isClassDeclaration,
  isConstructorDeclaration,
  isEnumDeclaration,
  isEnumMember,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isMethodSignatureDeclaration,
  isModuleBlock,
  isModuleDeclaration,
  isPropertyDeclaration,
  isPropertySignatureDeclaration,
  isSetAccessorDeclaration,
  isTypeAliasDeclaration,
  isVariableStatement,
} from "typescript/ast/is";
import { getCombinedModifierFlags, getNameOfDeclaration } from "typescript/ast/utils";
import { FAMILIES } from "./ast-search.ts";
import { withSource } from "./ts-client.ts";
import type { Limits } from "./limits.ts";
import { BUDGET, size, type Obj } from "./shape.ts";
import { plural } from "@synthryn/sypi/sdk/host";
import { SCANNED, scanSymbols, type Symbol } from "./scan.ts";

export type { Symbol };

const SIGNATURE_CHARS = 160;
const BY_EXTENSION: Record<string, string> = {};
for (const [language, extensions] of Object.entries({
  typescript: FAMILIES["typescript"]?.extensions ?? [],
  javascript: FAMILIES["javascript"]?.extensions ?? [],
  ...SCANNED,
}))
  for (const extension of extensions) BY_EXTENSION[extension] = language;

/** Top-level declarations of a file, with the members of classes, interfaces, enums and namespaces. */
export function symbolsOf(source: SourceFile): Symbol[] {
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
      exported: (getCombinedModifierFlags(node as Declaration) & ModifierFlags.Export) !== 0,
    });
  };
  const members = (list: readonly (ClassElement | TypeElement | EnumMember)[], depth: number) => {
    for (const member of list) {
      const name = isConstructorDeclaration(member)
        ? "constructor"
        : (getNameOfDeclaration(member)?.getText(source) ?? "");
      if (!name) continue;
      const kind = isConstructorDeclaration(member)
        ? "constructor"
        : isMethodDeclaration(member) || isMethodSignatureDeclaration(member)
          ? "method"
          : isGetAccessorDeclaration(member)
            ? "getter"
            : isSetAccessorDeclaration(member)
              ? "setter"
              : isPropertyDeclaration(member) || isPropertySignatureDeclaration(member)
                ? "property"
                : isEnumMember(member)
                  ? "member"
                  : "";
      if (!kind) continue;
      const body =
        isMethodDeclaration(member) ||
        isConstructorDeclaration(member) ||
        isGetAccessorDeclaration(member) ||
        isSetAccessorDeclaration(member)
          ? member.body
          : undefined;
      add(member, kind, name, depth, body?.getStart(source));
    }
  };
  const statements = (list: readonly Node[], depth: number) => {
    for (const node of list) {
      if (isFunctionDeclaration(node))
        add(node, "function", node.name?.text ?? "default", depth, node.body?.getStart(source));
      else if (isClassDeclaration(node)) {
        add(node, "class", node.name?.text ?? "default", depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (isInterfaceDeclaration(node)) {
        add(node, "interface", node.name.text, depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (isEnumDeclaration(node)) {
        add(node, "enum", node.name.text, depth, node.members.pos - 1);
        members(node.members, depth + 1);
      } else if (isTypeAliasDeclaration(node)) add(node, "type", node.name.text, depth);
      else if (isModuleDeclaration(node)) {
        add(node, "namespace", node.name.getText(source), depth, node.body?.getStart(source));
        if (node.body && isModuleBlock(node.body)) statements(node.body.statements, depth + 1);
      } else if (isVariableStatement(node))
        for (const declaration of node.declarationList.declarations) {
          if (!isIdentifier(declaration.name)) continue;
          const init = declaration.initializer;
          const fn = init && (isArrowFunction(init) || isFunctionExpression(init));
          const kind = fn
            ? "function"
            : node.declarationList.flags & NodeFlags.Const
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

/** A file's declarations as a table (line, kind, signature): the native parser for TypeScript and JavaScript, the declaration scanners for the rest. */
export async function outline(file: string, workspace: string, limits: Limits): Promise<Obj> {
  const path = relative(workspace, file).split("\\").join("/");
  const language = BY_EXTENSION[extname(file).toLowerCase()];
  if (language === undefined || !limits.outlineLanguages.includes(language))
    throw new Error(
      `Unsupported: outline reads ${limits.outlineLanguages.join(", ")} files, not ${path}`,
    );
  if (lstatSync(file).size > limits.maxFileBytes)
    throw new Error(`${path} is larger than maxFileBytes`);
  const text = readFileSync(file, "utf8");
  const all =
    language === "typescript" || language === "javascript"
      ? withSource(path, text, symbolsOf)
      : scanSymbols(language, text);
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
