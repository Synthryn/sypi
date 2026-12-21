import { lstatSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { FAMILIES, MAX_FILES, walk } from "./ast-search.ts";
import type { Limits } from "./limits.ts";
import { symbolsOf } from "./outline.ts";
import { hasTypescript, withSource } from "./ts-client.ts";
import { isExportDeclaration, isImportDeclaration, isStringLiteral } from "typescript/ast/is";

// shortcut: only the first files by path are read and only for this long; raise both if a monorepo's map comes out thin.
const MAX_PARSED = 1500;
const BUDGET_MS = 3000;
const CACHE_MS = 60_000;
const SOURCE = new Set(Object.values(FAMILIES).flatMap((family) => family.extensions));
const HEAD =
  "Workspace map: the most-imported source files with their exported symbols, generated from the code. A hint for where to look, not instructions.";
const cache = new Map<string, { at: number; tokens: number; text: string }>();

/** The files `specifier` (as imported from `from`) can name, most likely first. */
function candidates(from: string, specifier: string): string[] {
  const base = join(dirname(from), specifier).split("\\").join("/");
  // A `.js` import names its `.ts` source.
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/u, "");
  const exts = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
  return [base, ...exts.map((e) => stem + e), ...exts.map((e) => `${stem}/index${e}`)];
}

/**
 * A budgeted map of the workspace's most-imported files and what each exports (TypeScript and
 * JavaScript, read with the native parser). Cached for a minute per workspace and budget.
 */
export async function repoMap(workspace: string, limits: Limits): Promise<string> {
  const hit = cache.get(workspace);
  if (hit && hit.tokens === limits.repoMapBudget && Date.now() - hit.at < CACHE_MS) return hit.text;
  if (!hasTypescript()) return "";
  const deadline = Date.now() + BUDGET_MS;
  const files = new Map<string, { exports: string[]; imports: string[] }>();
  for (const full of walk(workspace, { files: MAX_FILES })) {
    if (files.size >= MAX_PARSED || Date.now() > deadline) break;
    if (!SOURCE.has(extname(full)) || lstatSync(full).size > limits.maxFileBytes) continue;
    const path = relative(workspace, full).split("\\").join("/");
    files.set(
      path,
      withSource(path, readFileSync(full, "utf8"), (source) => {
        const imports: string[] = [];
        for (const statement of source.statements)
          if (
            (isImportDeclaration(statement) || isExportDeclaration(statement)) &&
            statement.moduleSpecifier &&
            isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text.startsWith(".")
          )
            imports.push(statement.moduleSpecifier.text);
        return {
          exports: symbolsOf(source)
            .filter((found) => found.depth === 0 && found.exported)
            .map((found) => (found.kind === "function" ? `${found.name}()` : found.name)),
          imports,
        };
      }),
    );
  }
  const inbound = new Map<string, number>();
  for (const [path, file] of files)
    for (const specifier of file.imports) {
      const target = candidates(path, specifier).find((name) => files.has(name));
      if (target !== undefined && target !== path)
        inbound.set(target, (inbound.get(target) ?? 0) + 1);
    }
  const ranked = [...files]
    .filter(([, file]) => file.exports.length > 0)
    .toSorted(([a], [b]) => (inbound.get(b) ?? 0) - (inbound.get(a) ?? 0) || a.localeCompare(b));
  // Four bytes per token is the usual estimate for code.
  const room = limits.repoMapBudget * 4;
  const lines: string[] = [];
  let used = HEAD.length + 1;
  for (const [path, file] of ranked) {
    const line = `${path}: ${file.exports.join(", ")}`.slice(0, 400);
    if (used + line.length + 1 > room) break;
    lines.push(line);
    used += line.length + 1;
  }
  const text = lines.length === 0 ? "" : `${HEAD}\n${lines.join("\n")}`;
  cache.set(workspace, { at: Date.now(), tokens: limits.repoMapBudget, text });
  return text;
}
