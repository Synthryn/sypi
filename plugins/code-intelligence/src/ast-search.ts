import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type * as TSModule from "typescript";
import { GRAMMAR_NAMES } from "./grammars.ts";
import { DEFAULT_LIMITS, type Limits } from "./limits.ts";
import type { Node, NodeArray, SourceFile } from "typescript";

export type TS = typeof TSModule;

export interface SearchInput {
  pattern?: string;
  language?: string;
  paths?: string[];
  maxResults?: number;
  /** Matches to pass over first, to page past the result cap. */
  skip?: number;
}
export interface Match {
  path: string;
  startLine: number;
  endLine: number;
  text: string;
  captures?: { key: string; value: string }[];
}
interface SearchResult {
  language: string;
  pattern: string;
  count: number;
  files: number;
  truncated: boolean;
  matches: Match[];
  message?: string;
  supported?: string[];
}

export const FAMILIES: Record<string, { name: string; extensions: string[] }> = {
  typescript: { name: "typescript", extensions: [".ts", ".tsx", ".mts", ".cts"] },
  ts: { name: "typescript", extensions: [".ts", ".tsx", ".mts", ".cts"] },
  tsx: { name: "typescript", extensions: [".ts", ".tsx", ".mts", ".cts"] },
  javascript: { name: "javascript", extensions: [".js", ".jsx", ".mjs", ".cjs"] },
  js: { name: "javascript", extensions: [".js", ".jsx", ".mjs", ".cjs"] },
  jsx: { name: "javascript", extensions: [".js", ".jsx", ".mjs", ".cjs"] },
};
export const SUPPORTED = ["typescript", "javascript"];
export const MAX_FILES = 20000;
// The host bounds a result collection to 128 entries.
const MAX_RESULTS = 100;
// The host caps a tool result at 24000 bytes; leave room for the envelope.
const RESULT_BUDGET = 21000;
const SNIPPET_CHARS = 500;
const CAPTURE_CHARS = 100;
export const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git"]);

/** Tells the model how to reach the matches past the cap. */
export const nextPage = (skip: number) =>
  `More matches: repeat the search with skip=${String(skip)}.`;

/** Glob over workspace-relative posix paths: `*`, `**`, `?`, `{a,b}`. */
function globRegExp(glob: string): RegExp {
  let source = "";
  let depth = 0;
  for (let at = 0; at < glob.length; at++) {
    const char = glob[at] as string;
    if (char === "*") {
      if (glob[at + 1] === "*") {
        at++;
        if (glob[at + 1] === "/") {
          at++;
          source += "(?:.*/)?";
        } else source += ".*";
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else if (char === "{") {
      depth++;
      source += "(?:";
    } else if (char === "}" && depth > 0) {
      depth--;
      source += ")";
    } else if (char === "," && depth > 0) source += "|";
    else source += char.replace(/[.+^$()|[\]\\{}]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

/**
 * A glob selects a file when it matches the path or any parent directory; one without a slash is
 * matched against the file name at any depth.
 */
export function globFilter(globs: string[] | undefined): (path: string) => boolean {
  if (!globs || globs.length === 0) return () => true;
  const rules = globs.map((glob) => {
    const clean = glob.replace(/^\.\//u, "").replace(/\/+$/u, "");
    return { expression: globRegExp(clean), basename: !clean.includes("/") };
  });
  return (path) => {
    const parts = path.split("/");
    return rules.some(({ expression, basename }) =>
      basename
        ? parts.some((part) => expression.test(part))
        : parts.some((_, at) => expression.test(parts.slice(0, at + 1).join("/"))),
    );
  };
}

export function* walk(directory: string, budget: { files: number }): Generator<string> {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.toSorted((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    // Symlinks are skipped so a search never leaves the workspace.
    if (entry.isSymbolicLink()) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* walk(full, budget);
    } else if (entry.isFile() && budget.files-- > 0) yield full;
  }
}

const SINGLE = /^\$([A-Z_][A-Z0-9_]*)$/u;
const MULTI = /^\$\$\$([A-Z_][A-Z0-9_]*)?$/u;

interface Meta {
  name: string;
  multi: boolean;
}

export class Matcher {
  captures = new Map<string, string>();
  constructor(private readonly ts: TS) {}

  /** A metavariable, possibly wrapped by the statement/parameter/type node the parser put round it. */
  private meta(node: Node): Meta | undefined {
    const { ts } = this;
    let inner = node;
    if (ts.isExpressionStatement(inner)) inner = inner.expression;
    else if (ts.isParameter(inner) && !inner.type && !inner.initializer) inner = inner.name;
    else if (ts.isTypeReferenceNode(inner) && !inner.typeArguments) inner = inner.typeName;
    if (!ts.isIdentifier(inner)) return undefined;
    const multi = MULTI.exec(inner.text);
    if (multi) return { name: multi[1] ?? "_", multi: true };
    const single = SINGLE.exec(inner.text);
    return single ? { name: single[1] as string, multi: false } : undefined;
  }

  private bind(name: string, text: string): boolean {
    if (name === "_") return true;
    const known = this.captures.get(name);
    if (known !== undefined) return known === text;
    this.captures.set(name, text);
    return true;
  }

  private slots(node: Node): (Node | NodeArray<Node>)[] {
    const slots: (Node | NodeArray<Node>)[] = [];
    this.ts.forEachChild(
      node,
      (child) => {
        slots.push(child);
        return undefined;
      },
      (children) => {
        slots.push(children);
        return undefined;
      },
    );
    return slots;
  }

  node(pattern: Node, target: Node, source: SourceFile): boolean {
    const { ts } = this;
    const meta = this.meta(pattern);
    if (meta) return this.bind(meta.name, target.getText(source));
    if (pattern.kind !== target.kind) return false;
    if (
      ts.isIdentifier(pattern) ||
      ts.isPrivateIdentifier(pattern) ||
      ts.isLiteralExpression(pattern)
    )
      return pattern.text === (target as typeof pattern).text;
    if (ts.isTemplateLiteralToken(pattern)) return pattern.text === (target as typeof pattern).text;
    // Operators and declaration keywords that the tree stores as plain properties.
    // Deliberate: `operator` is an internal property the public Node types do not declare.
    const [left, right] = [pattern, target] as unknown as { operator?: unknown; flags: number }[];
    if (left?.operator !== right?.operator) return false;
    if (ts.isVariableDeclarationList(pattern)) {
      const mask = ts.NodeFlags.BlockScoped;
      if ((pattern.flags & mask) !== (target.flags & mask)) return false;
    }
    // A pattern without modifiers (`export`, `async`, ...) matches declarations that have them.
    const [patternModifiers, targetModifiers] = [pattern, target].map(
      (item) => (item as Node & { modifiers?: NodeArray<Node> }).modifiers,
    );
    const own = this.slots(pattern);
    const other = this.slots(target).filter(
      (slot) => patternModifiers !== undefined || slot !== targetModifiers,
    );
    if (own.length !== other.length) return false;
    return own.every((slot, at) => {
      const peer = other[at] as Node | NodeArray<Node>;
      const [listed, peerListed] = [Array.isArray(slot), Array.isArray(peer)];
      if (listed !== peerListed) return false;
      return listed
        ? this.list(slot as NodeArray<Node>, 0, peer as NodeArray<Node>, 0, source)
        : this.node(slot as Node, peer as Node, source);
    });
  }

  private list(
    patterns: readonly Node[],
    i: number,
    targets: readonly Node[],
    j: number,
    source: SourceFile,
  ): boolean {
    if (i === patterns.length) return j === targets.length;
    const pattern = patterns[i] as Node;
    const meta = this.meta(pattern);
    if (meta?.multi) {
      for (let end = j; end <= targets.length; end++) {
        const saved = new Map(this.captures);
        const text = targets
          .slice(j, end)
          .map((item) => item.getText(source))
          .join(", ");
        if (this.bind(meta.name, text) && this.list(patterns, i + 1, targets, end, source))
          return true;
        this.captures = saved;
      }
      return false;
    }
    const target = targets[j];
    if (!target) return false;
    const saved = new Map(this.captures);
    if (this.node(pattern, target, source) && this.list(patterns, i + 1, targets, j + 1, source))
      return true;
    this.captures = saved;
    return false;
  }
}

/** The single expression or statement the pattern describes. */
export function patternNode(ts: TS, pattern: string): { node: Node; source: SourceFile } {
  const source = ts.createSourceFile(
    "pattern.tsx",
    pattern,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  // Deliberate: `parseDiagnostics` is a private field of the compiler's SourceFile (no public accessor).
  const diagnostics = (source as unknown as { parseDiagnostics: { messageText: unknown }[] })
    .parseDiagnostics;
  if (diagnostics.length > 0)
    throw new Error(
      `Invalid pattern: ${ts.flattenDiagnosticMessageText(diagnostics[0]?.messageText as string, " ")}`,
    );
  const [first, ...rest] = source.statements;
  if (!first || rest.length > 0)
    throw new Error("Invalid pattern: give exactly one statement or expression");
  return { node: ts.isExpressionStatement(first) ? first.expression : first, source };
}

/**
 * Loaded on first use only: the compiler is large and most sessions never work by structure. The
 * CommonJS build is reached through its default export; its named exports are not static.
 */
export async function loadTypescript(): Promise<TS> {
  // Deliberate: the CommonJS module's default export is not typed as a namespace.
  return ((await import("typescript")) as unknown as { default: TS }).default;
}

export async function astSearch(
  workspace: string,
  input: SearchInput,
  signal: AbortSignal,
  limits: Limits = DEFAULT_LIMITS,
): Promise<SearchResult> {
  const requested = input.language ?? "typescript";
  const family = FAMILIES[requested.toLowerCase()];
  const base = { language: requested, pattern: input.pattern ?? "" };
  if (!family)
    return {
      ...base,
      count: 0,
      files: 0,
      truncated: false,
      matches: [],
      supported: SUPPORTED,
      message: `Unsupported language: ${requested}. Structural search supports ${[...SUPPORTED, ...GRAMMAR_NAMES].join(", ")}.`,
    };
  if (!limits.languages.includes(family.name))
    return {
      ...base,
      count: 0,
      files: 0,
      truncated: false,
      matches: [],
      supported: limits.languages,
      message: `${family.name} is not enabled for structural search: add it to the languages setting (enabled: ${limits.languages.join(", ")}).`,
    };
  if (!input.pattern) throw new Error("Pattern required");
  const ts = await loadTypescript();
  const { node: pattern } = patternNode(ts, input.pattern);
  const limit = Math.min(Math.max(input.maxResults ?? 50, 1), MAX_RESULTS);
  const selected = globFilter(input.paths);
  const matches: Match[] = [];
  const matched = new Set<string>();
  let bytes = 0;
  let truncated = false;
  let files = 0;
  let seen = 0;
  const skip = input.skip ?? 0;
  const visit = (matcher: Matcher, source: SourceFile, path: string) => {
    const check = (node: Node): void => {
      if (truncated || signal.aborted) return;
      matcher.captures = new Map();
      if (matcher.node(pattern, node, source) && seen++ >= skip) {
        const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
        const end = source.getLineAndCharacterOfPosition(node.getEnd()).line;
        const lines = node.getText(source).split("\n");
        let text = lines.slice(0, limits.snippetLines).join("\n");
        if (lines.length > limits.snippetLines || text.length > SNIPPET_CHARS)
          text = `${text.slice(0, SNIPPET_CHARS)}…`;
        const captures = [...matcher.captures].map(([key, value]) => ({
          key: key.slice(0, 64),
          value: value.slice(0, CAPTURE_CHARS),
        }));
        const found: Match = {
          path,
          startLine: start + 1,
          endLine: end + 1,
          text,
          ...(captures.length > 0 ? { captures } : {}),
        };
        const size = Buffer.byteLength(JSON.stringify(found)) + 1;
        if (matches.length >= limit || bytes + size > RESULT_BUDGET) {
          truncated = true;
          return;
        }
        bytes += size;
        matches.push(found);
        matched.add(path);
      }
      node.forEachChild(check);
    };
    check(source);
  };
  const matcher = new Matcher(ts);
  const budget = { files: MAX_FILES };
  for (const full of walk(workspace, budget)) {
    if (signal.aborted) throw new Error("Cancelled");
    if (truncated) break;
    const path = relative(workspace, full).split("\\").join("/");
    if (!family.extensions.some((extension) => path.endsWith(extension)) || !selected(path))
      continue;
    if (lstatSync(full).size > limits.maxFileBytes) continue;
    files++;
    const source = ts.createSourceFile(
      path,
      readFileSync(full, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    visit(matcher, source, path);
  }
  return {
    ...base,
    language: family.name,
    count: matches.length,
    files: matched.size,
    truncated: truncated || budget.files < 0,
    ...(truncated ? { message: nextPage(skip + matches.length) } : {}),
    matches,
  };
}
