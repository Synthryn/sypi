/**
 * api-surface — static viewer for the coding-agent extension API barrel.
 *
 * Walks `packages/coding-agent/src/extension-api.ts` plus every module file it
 * re-exports and resolves each export (star and named, direct and via
 * `@synthryn/*` package re-exports) to its declaring source node, so the public
 * surface can be rendered as a generated API reference (`--markdown`), dumped
 * for tooling (`--json`), or summarized with a JSDoc-coverage check (default).
 *
 * Pure syntax walk through the TypeScript compiler API (the pinned 5.9 alias,
 * `typescript-compiler`): no typecheck, no emit, so a full pass over the
 * current tree stays well under a second.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-compiler";

const ROOT = process.env["SYPI_API_SURFACE_ROOT"]
  ? resolve(process.env["SYPI_API_SURFACE_ROOT"])
  : join(dirname(fileURLToPath(import.meta.url)), "..");
const BARREL = join(ROOT, "packages/coding-agent/src/extension-api.ts");
const MODULE_DIR = dirname(BARREL);

export type ApiExportKind = "value" | "type";

export type ApiExport = {
  name: string;
  kind: ApiExportKind;
  declKind: string;
  doc: string | undefined;
  docFirstLine: string | undefined;
  sourceFile: string;
  sourceLine: number;
  declarationName: string;
};

export type ApiModule = {
  name: string;
  exports: ApiExport[];
};

export type ApiSurface = {
  barrel: string;
  modules: ApiModule[];
  total: number;
  documented: number;
  coverage: number;
  missingDoc: string[];
  unresolved: string[];
  warnings: string[];
};

type DeclInfo = {
  file: string;
  line: number;
  declarationName: string;
  declKind: string;
  typeOnly: boolean;
  doc: string | undefined;
};

type NamedHop = {
  local: string;
  target: string | undefined;
  typeOnly: boolean;
  doc: string | undefined;
};

const sourceCache = new Map<string, ts.SourceFile>();
const directCache = new Map<string, Map<string, DeclInfo>>();
const namedCache = new Map<string, Map<string, NamedHop>>();
const starCache = new Map<string, readonly string[]>();
const moduleExportsCache = new Map<string, Map<string, DeclInfo>>();
const moduleExportsInProgress = new Set<string>();
const unresolvedLog = new Set<string>();

function readSource(file: string): ts.SourceFile {
  const cached = sourceCache.get(file);
  if (cached !== undefined) return cached;
  const text = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  sourceCache.set(file, sf);
  return sf;
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return ts.getLineAndCharacterOfPosition(sf, node.getStart(sf)).line + 1;
}

function normalizeDoc(comment: string): string {
  return comment
    .replace(/^\/\*\*+/u, "")
    .replace(/\*+\/$/u, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/u, "").trimEnd())
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** The nearest leading JSDoc block above a node, or undefined. */
function docOf(sf: ts.SourceFile, node: ts.Node): string | undefined {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart());
  if (ranges === undefined || ranges.length === 0) return undefined;
  const last = ranges[ranges.length - 1];
  if (last === undefined) return undefined;
  const text = sf.text.slice(last.pos, last.end);
  if (!text.startsWith("/**")) return undefined;
  return normalizeDoc(text);
}

function firstLineOf(doc: string | undefined): string | undefined {
  if (doc === undefined || doc === "") return undefined;
  return doc.split("\n")[0] ?? undefined;
}

function declKindOf(node: ts.Node): string {
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isModuleDeclaration(node)) return "namespace";
  if (ts.isVariableStatement(node)) return "variable";
  return "unknown";
}

function isTypeDeclaration(node: ts.Node): boolean {
  return ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
}

function hasExportModifier(stmt: ts.Statement): boolean {
  return (
    ts.canHaveModifiers(stmt) &&
    ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
  );
}

/** Declared names of a top-level function/class/type/interface/enum/variable statement. */
function declaredNames(stmt: ts.Statement): string[] {
  if (
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt) ||
    ts.isModuleDeclaration(stmt)
  ) {
    const name = stmt.name?.text;
    return name === undefined ? [] : [name];
  }
  if (ts.isVariableStatement(stmt)) {
    const names: string[] = [];
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) names.push(decl.name.text);
    }
    return names;
  }
  return [];
}

/** Every top-level named declaration in a file (exported or not, for local re-exports). */
function directDecls(file: string): Map<string, DeclInfo> {
  const cached = directCache.get(file);
  if (cached !== undefined) return cached;
  const sf = readSource(file);
  const out = new Map<string, DeclInfo>();
  for (const stmt of sf.statements) {
    for (const name of declaredNames(stmt)) {
      if (out.has(name)) continue;
      out.set(name, {
        file,
        line: lineOf(sf, stmt),
        declarationName: name,
        declKind: declKindOf(stmt),
        typeOnly: isTypeDeclaration(stmt),
        doc: docOf(sf, stmt),
      });
    }
  }
  directCache.set(file, out);
  return out;
}

function moduleSpecifierText(specifier: ts.Expression | undefined): string | undefined {
  return specifier !== undefined && ts.isStringLiteral(specifier) ? specifier.text : undefined;
}

/** Named re-export hops of a file: exported name -> local name (+ optional target). */
function namedReExports(file: string): Map<string, NamedHop> {
  const cached = namedCache.get(file);
  if (cached !== undefined) return cached;
  const sf = readSource(file);
  const out = new Map<string, NamedHop>();
  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt)) continue;
    if (stmt.exportClause === undefined || ts.isNamespaceExport(stmt.exportClause)) continue;
    const clause = stmt.exportClause;
    const target = moduleSpecifierText(stmt.moduleSpecifier);
    const doc = docOf(sf, stmt);
    for (const element of clause.elements) {
      // In the TS AST, `propertyName` is the pre-`as` name (what the target
      // module declares) and `name` is the post-`as` exported name.
      const local = element.propertyName?.text ?? element.name.text;
      const exported = element.name.text;
      if (out.has(exported)) continue;
      out.set(exported, {
        local,
        target,
        typeOnly: stmt.isTypeOnly || element.isTypeOnly,
        doc,
      });
    }
  }
  namedCache.set(file, out);
  return out;
}

/** Star re-export targets of a file, resolved to existing files. */
function starTargets(file: string): readonly string[] {
  const cached = starCache.get(file);
  if (cached !== undefined) return cached;
  const sf = readSource(file);
  const targets: string[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isExportDeclaration(stmt)) continue;
    if (stmt.exportClause !== undefined || stmt.moduleSpecifier === undefined) continue;
    const spec = moduleSpecifierText(stmt.moduleSpecifier);
    if (spec === undefined) continue;
    const target = resolveFile(spec, file);
    if (target !== undefined) targets.push(target);
  }
  starCache.set(file, targets);
  return targets;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Candidate files for one base path, in resolution order (tsgo emits .ts specifiers into .d.ts files). */
function candidates(base: string): string[] {
  const out: string[] = [];
  const push = (path: string): void => {
    if (!out.includes(path)) out.push(path);
  };
  push(base);
  push(`${base}.ts`);
  push(`${base}.tsx`);
  push(`${base}.d.ts`);
  const trailing = extname(base);
  if (
    trailing === ".ts" ||
    trailing === ".tsx" ||
    trailing === ".js" ||
    trailing === ".mjs" ||
    trailing === ".cjs"
  ) {
    const stem = base.slice(0, base.length - trailing.length);
    push(`${stem}.d.ts`);
    push(`${stem}.ts`);
    push(`${stem}.tsx`);
  }
  push(`${base}/index.ts`);
  push(`${base}/index.tsx`);
  push(`${base}/index.d.ts`);
  return out;
}

function firstExisting(paths: readonly string[]): string | undefined {
  for (const path of paths) {
    if (isFile(path)) return path;
  }
  return undefined;
}

function splitPackage(specifier: string): { name: string; subpath: string | undefined } {
  if (specifier.startsWith("@")) {
    const slash = specifier.indexOf("/", 1);
    if (slash === -1) return { name: specifier, subpath: undefined };
    const next = specifier.indexOf("/", slash + 1);
    return {
      name: specifier.slice(0, next === -1 ? specifier.length : next),
      subpath: next === -1 ? undefined : specifier.slice(next + 1),
    };
  }
  const slash = specifier.indexOf("/");
  return slash === -1
    ? { name: specifier, subpath: undefined }
    : { name: specifier.slice(0, slash), subpath: specifier.slice(slash + 1) };
}

function findPackageDir(name: string, fromFile: string): string | undefined {
  let dir = dirname(fromFile);
  for (;;) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function exportEntryValue(value: unknown, depth: number): string | undefined {
  if (typeof value === "string") return value.startsWith("./") ? value : `./${value}`;
  if (typeof value !== "object" || value === null || depth > 4) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["types", "import", "default"]) {
    const nested = exportEntryValue(record[key], depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** Resolve a bare package specifier to a file (package.json exports/types/main, then .ts/.d.ts candidates). */
function resolvePackageFile(specifier: string, fromFile: string): string | undefined {
  const { name, subpath } = splitPackage(specifier);
  const packageDir = findPackageDir(name, fromFile);
  if (packageDir === undefined) return undefined;
  let entry: string | undefined;
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    const exports = manifest["exports"];
    const key = subpath === undefined ? "." : `./${subpath}`;
    if (exports !== undefined && typeof exports === "object" && exports !== null) {
      const record = exports as Record<string, unknown>;
      const match = record[key];
      entry = exportEntryValue(match, 0);
    }
    if (entry === undefined && subpath === undefined) {
      const types = manifest["types"];
      entry =
        typeof types === "string" ? (types.startsWith("./") ? types : `./${types}`) : undefined;
      if (entry === undefined) {
        const mainEntry = manifest["main"];
        entry =
          typeof mainEntry === "string"
            ? mainEntry.startsWith("./")
              ? mainEntry
              : `./${mainEntry}`
            : undefined;
      }
    }
  } catch {
    return undefined;
  }
  if (entry === undefined) return undefined;
  return firstExisting(candidates(resolve(packageDir, entry)));
}

/** Resolve an import/re-export specifier from a source file to an existing file. */
function resolveFile(specifier: string, fromFile: string): string | undefined {
  if (specifier.startsWith(".")) {
    return firstExisting(candidates(resolve(dirname(fromFile), specifier)));
  }
  return resolvePackageFile(specifier, fromFile);
}

/**
 * Resolve one exported name to its declaring node. `outerDoc` is the nearest
 * consumer-facing re-export comment seen so far; it wins over the source
 * declaration's own doc (module files write API docs on the re-export line).
 */
function findExportName(
  file: string,
  name: string,
  visited: Set<string>,
  outerDoc: string | undefined,
): DeclInfo | undefined {
  if (visited.has(file)) return undefined;
  visited.add(file);

  const direct = directDecls(file).get(name);
  if (direct !== undefined) {
    return { ...direct, doc: outerDoc ?? direct.doc };
  }

  const hop = namedReExports(file).get(name);
  if (hop !== undefined) {
    const hopDoc = outerDoc ?? hop.doc;
    if (hop.target === undefined) {
      const local = directDecls(file).get(hop.local);
      return local === undefined ? undefined : { ...local, doc: hopDoc ?? local.doc };
    }
    const target = resolveFile(hop.target, file);
    if (target === undefined) {
      unresolvedLog.add(`${relative(ROOT, file)}::${name} (cannot resolve ${hop.target})`);
      return undefined;
    }
    return findExportName(target, hop.local, visited, hopDoc);
  }

  for (const target of starTargets(file)) {
    const found = findExportName(target, name, visited, outerDoc);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Add the exports of one statement to a map (named re-exports and direct declarations). */
function collectStatementExports(
  stmt: ts.Statement,
  file: string,
  out: Map<string, DeclInfo>,
): void {
  if (ts.isExportDeclaration(stmt)) {
    if (stmt.exportClause === undefined || ts.isNamespaceExport(stmt.exportClause)) return;
    const clause = stmt.exportClause;
    const target = moduleSpecifierText(stmt.moduleSpecifier);
    const doc = docOf(readSource(file), stmt);
    for (const element of clause.elements) {
      // In the TS AST, `propertyName` is the pre-`as` name (what the target
      // module declares) and `name` is the post-`as` exported name.
      const local = element.propertyName?.text ?? element.name.text;
      const exported = element.name.text;
      if (out.has(exported)) continue;
      const visited = new Set<string>();
      const found =
        target === undefined
          ? findExportName(file, local, visited, doc)
          : (() => {
              const resolved = resolveFile(target, file);
              if (resolved === undefined) {
                unresolvedLog.add(
                  `${relative(ROOT, file)}::${exported} (cannot resolve ${target})`,
                );
                return undefined;
              }
              return findExportName(resolved, local, visited, doc);
            })();
      if (found === undefined) {
        unresolvedLog.add(`${relative(ROOT, file)}::${exported}`);
        continue;
      }
      out.set(exported, {
        ...found,
        typeOnly: stmt.isTypeOnly || element.isTypeOnly || found.typeOnly,
        doc: doc ?? found.doc,
      });
    }
    return;
  }
  if (!hasExportModifier(stmt)) return;
  const sf = readSource(file);
  for (const name of declaredNames(stmt)) {
    if (out.has(name)) continue;
    out.set(name, {
      file,
      line: lineOf(sf, stmt),
      declarationName: name,
      declKind: declKindOf(stmt),
      typeOnly: isTypeDeclaration(stmt),
      doc: docOf(sf, stmt),
    });
  }
}

/** Every export of a file (star groups, named re-exports, direct declarations), in source order. */
function moduleExports(file: string): Map<string, DeclInfo> {
  const cached = moduleExportsCache.get(file);
  if (cached !== undefined) return cached;
  if (moduleExportsInProgress.has(file)) return new Map();
  moduleExportsInProgress.add(file);
  const out = new Map<string, DeclInfo>();
  try {
    const sf = readSource(file);
    for (const stmt of sf.statements) {
      if (!ts.isExportDeclaration(stmt) || stmt.exportClause !== undefined) {
        collectStatementExports(stmt, file, out);
        continue;
      }
      if (stmt.moduleSpecifier === undefined) continue;
      const spec = moduleSpecifierText(stmt.moduleSpecifier);
      if (spec === undefined) continue;
      const target = resolveFile(spec, file);
      if (target === undefined) {
        unresolvedLog.add(`${relative(ROOT, file)}: star export of unresolved ${spec}`);
        continue;
      }
      for (const [name, info] of moduleExports(target)) {
        if (!out.has(name)) out.set(name, info);
      }
    }
  } finally {
    moduleExportsInProgress.delete(file);
  }
  moduleExportsCache.set(file, out);
  return out;
}

function moduleNameOf(specifier: string): string {
  const base = specifier.split("/").pop() ?? specifier;
  return base.endsWith(".ts") ? base.slice(0, -3) : base;
}

function toApiExports(info: Map<string, DeclInfo>): ApiExport[] {
  const out: ApiExport[] = [];
  for (const [name, decl] of info) {
    out.push({
      name,
      kind: decl.typeOnly ? "type" : "value",
      declKind: decl.declKind,
      doc: decl.doc,
      docFirstLine: firstLineOf(decl.doc),
      sourceFile: relative(ROOT, decl.file),
      sourceLine: decl.line,
      declarationName: decl.declarationName,
    });
  }
  return out;
}

export function walkApiSurface(): ApiSurface {
  const barrel = readSource(BARREL);
  const modules: ApiModule[] = [];
  const referenced = new Set<string>();
  const extras = new Map<string, DeclInfo>();

  for (const stmt of barrel.statements) {
    if (!ts.isExportDeclaration(stmt)) {
      collectStatementExports(stmt, BARREL, extras);
      continue;
    }
    if (stmt.exportClause !== undefined || stmt.moduleSpecifier === undefined) {
      collectStatementExports(stmt, BARREL, extras);
      continue;
    }
    const spec = moduleSpecifierText(stmt.moduleSpecifier);
    if (spec === undefined) continue;
    referenced.add(spec);
    const target = resolveFile(spec, BARREL);
    if (target === undefined) {
      unresolvedLog.add(`${relative(ROOT, BARREL)}: star export of unresolved ${spec}`);
      continue;
    }
    modules.push({
      name: moduleNameOf(spec),
      exports: toApiExports(moduleExports(target)),
    });
  }

  if (extras.size > 0) {
    modules.push({ name: "barrel", exports: toApiExports(extras) });
  }

  const warnings: string[] = [];
  for (const entry of readdirSync(MODULE_DIR)) {
    // Source modules only: transient build artifacts (.d.ts/.js/.map) can land
    // in the dir during a build and are not part of the API surface.
    if (!entry.endsWith(".ts") || entry.endsWith(".d.ts")) continue;
    const spec = `./extension-api/${entry}`;
    if (referenced.has(spec)) continue;
    warnings.push(`${spec} exists but is not re-exported by the barrel`);
  }

  const total = modules.reduce((sum, module) => sum + module.exports.length, 0);
  const documented = modules.reduce(
    (sum, module) =>
      sum + module.exports.filter((exp) => exp.doc !== undefined && exp.doc !== "").length,
    0,
  );
  const coverage = total === 0 ? 1 : documented / total;
  const missingDoc: string[] = [];
  for (const module of modules) {
    for (const exp of module.exports) {
      if (exp.doc === undefined || exp.doc === "") missingDoc.push(`${module.name}::${exp.name}`);
    }
  }

  return {
    barrel: relative(ROOT, BARREL),
    modules,
    total,
    documented,
    coverage,
    missingDoc,
    unresolved: [...unresolvedLog].toSorted(),
    warnings,
  };
}

function pct(coverage: number): string {
  return `${(coverage * 100).toFixed(1)}%`;
}

function renderSummary(surface: ApiSurface): string {
  const lines: string[] = [
    `api-surface: ${surface.total} exports across ${surface.modules.length} module group(s)`,
    `  documented: ${surface.documented} (${pct(surface.coverage)}) · missing doc: ${surface.missingDoc.length}`,
    "  per module:",
  ];
  for (const module of surface.modules) {
    const documented = module.exports.filter((exp) => exp.doc !== undefined).length;
    lines.push(
      `    ${module.name.padEnd(16)} ${String(module.exports.length).padStart(4)} exports · ${documented} documented`,
    );
  }
  if (surface.missingDoc.length > 0) {
    lines.push("  missing doc:");
    for (const entry of surface.missingDoc) lines.push(`    ${entry}`);
  }
  if (surface.unresolved.length > 0) {
    lines.push("  unresolved (dangling):");
    for (const entry of surface.unresolved) lines.push(`    ${entry}`);
    lines.push(
      "  fix: correct the dangling specifier to name an existing module, or drop the re-export from the barrel",
    );
  }
  if (surface.warnings.length > 0) {
    lines.push("  warnings:");
    for (const entry of surface.warnings) lines.push(`    ${entry}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderMarkdown(surface: ApiSurface): string {
  const lines: string[] = [
    "# Coding-agent extension API surface",
    "",
    `Barrel: \`${surface.barrel}\` · ${surface.total} exports · ${surface.modules.length} module group(s) · JSDoc coverage ${pct(surface.coverage)}`,
    "",
    "Generated by `scripts/api-surface.ts --markdown`; do not hand-edit.",
    "",
  ];
  for (const module of surface.modules) {
    lines.push(`## ${module.name}`, "");
    for (const exp of module.exports) {
      const prefix = exp.kind === "type" ? "type " : "";
      const doc = exp.docFirstLine ?? "_no doc_";
      lines.push(`- \`${prefix}${exp.name}\` — ${doc}`);
    }
    lines.push("");
  }
  if (surface.unresolved.length > 0) {
    lines.push("## Unresolved (dangling)", "");
    for (const entry of surface.unresolved) lines.push(`- \`${entry}\``);
    lines.push(
      "- fix: correct the dangling specifier to name an existing module, or drop the re-export from the barrel",
    );
    lines.push("");
  }
  if (surface.warnings.length > 0) {
    lines.push("## Warnings", "");
    for (const entry of surface.warnings) lines.push(`- ${entry}`);
    lines.push("");
  }
  return lines.join("\n");
}

function renderJson(surface: ApiSurface): string {
  return `${JSON.stringify(surface, null, 2)}\n`;
}

const USAGE = `usage:
  api-surface [--markdown | --json] [--out <file>]
  default      compact surface summary + missing-doc list
  --markdown   generated API reference grouped by module
  --json       grouped surface as JSON for the site docs tooling
  --out <file> write the report there instead of stdout

exits 1 when a barrel export fails to resolve to a declaration (dangling)`;

function main(): void {
  const args = process.argv.slice(2);
  let mode: "summary" | "markdown" | "json" = "summary";
  let out: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--markdown") mode = "markdown";
    else if (arg === "--json") mode = "json";
    else if (arg === "--out") {
      out = args[i + 1];
      i += 1;
    } else {
      console.error(`api-surface: unknown option: ${arg}`);
      console.error(USAGE);
      process.exit(2);
    }
  }
  const surface = walkApiSurface();
  const report =
    mode === "markdown"
      ? renderMarkdown(surface)
      : mode === "json"
        ? renderJson(surface)
        : renderSummary(surface);
  if (out !== undefined) {
    writeFileSync(out, report);
  } else {
    process.stdout.write(report);
  }
  if (surface.unresolved.length > 0) process.exit(1);
}

// The drift test imports the walker; only run the CLI when executed directly.
if (import.meta.main) {
  main();
}
