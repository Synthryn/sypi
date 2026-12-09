import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import type * as TreeSitter from "web-tree-sitter";
import type { Language, Node, Parser as ParserType } from "web-tree-sitter";
import {
  MAX_FILES,
  globFilter,
  nextPage,
  walk,
  type Match,
  type SearchInput,
} from "./ast-search.ts";
import { diffOf, type Edit } from "./edits.ts";
import {
  GRAMMAR_NAMES,
  grammarBytes,
  grammarOf,
  type Grammar,
  type GrammarStore,
} from "./grammars.ts";
import type { Limits } from "./limits.ts";
import {
  digest,
  readText,
  type FileProposal,
  type Proposal,
  type RewriteInput,
} from "./rewrite.ts";
import { Source } from "./shape.ts";

export interface ErrorRange {
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  /** A token the parser inserted to recover (`missing`) or text it could not read (`error`). */
  kind: "error" | "missing";
}

// One runtime and one parser per language for the whole process; loading a grammar is the slow part.
let runtime: Promise<typeof TreeSitter> | undefined;
const parsers = new Map<string, Promise<ParserType>>();

function loadRuntime() {
  runtime ??= (async () => {
    let module: typeof TreeSitter;
    try {
      // Deliberate: the runtime is an optional package-local dependency, so it cannot be a static import.
      module = await import("web-tree-sitter");
    } catch {
      throw new Error(
        "Unavailable: the web-tree-sitter runtime is not installed with this package; structural search beyond TypeScript and JavaScript needs it",
      );
    }
    await module.Parser.init();
    return module;
  })();
  runtime.catch(() => (runtime = undefined));
  return runtime;
}

async function parserFor(
  grammar: Grammar,
  store: GrammarStore,
  signal?: AbortSignal,
): Promise<ParserType> {
  const known = parsers.get(grammar.name);
  if (known) return known;
  const made = (async () => {
    const { Parser, Language: Lang } = await loadRuntime();
    const language: Language = await Lang.load(await grammarBytes(grammar, store, signal));
    const parser = new Parser();
    parser.setLanguage(language);
    return parser;
  })();
  parsers.set(grammar.name, made);
  made.catch(() => parsers.delete(grammar.name));
  return made;
}

/** Parses `text`; the tree is the caller's to delete. */
async function parse(grammar: Grammar, store: GrammarStore, text: string, signal?: AbortSignal) {
  const tree = (await parserFor(grammar, store, signal)).parse(text);
  if (!tree) throw new Error(`The ${grammar.name} parser gave no tree`);
  return tree;
}

function errorsIn(root: Node): ErrorRange[] {
  const found: ErrorRange[] = [];
  const visit = (node: Node) => {
    if (node.isError || node.isMissing) {
      found.push({
        start: node.startIndex,
        end: node.endIndex,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
        kind: node.isMissing ? "missing" : "error",
      });
      return;
    }
    if (!node.hasError) return;
    for (const child of node.children) if (child) visit(child);
  };
  if (root.hasError) visit(root);
  return found;
}

/**
 * Whether `text` is valid `language`; when it is not, where the parser found trouble (offsets in
 * UTF-16 units, lines one-based). Item 9's repair step uses it before and after an edit.
 */
export async function parses(
  language: string,
  text: string,
  store: GrammarStore,
): Promise<{ ok: boolean; errorRanges: ErrorRange[] }> {
  const grammar = grammarOf(language);
  if (!grammar)
    throw new Error(`Unsupported language: ${language}; use ${GRAMMAR_NAMES.join(", ")}`);
  const tree = await parse(grammar, store, text);
  try {
    const errorRanges = errorsIn(tree.rootNode);
    return { ok: errorRanges.length === 0, errorRanges };
  } finally {
    tree.delete();
  }
}

// Metavariables are rewritten to plain identifiers before parsing: `$` is not valid in most grammars.
const NAME = /\$\$\$([A-Z_][A-Z0-9_]*)?|\$([A-Z_][A-Z0-9_]*)/gu;
const PLACEHOLDER = /^__MV_([SM])_([A-Z0-9_]+)__$/u;
const placeholders = (pattern: string) =>
  pattern.replace(NAME, (_, multi?: string, single?: string) =>
    multi !== undefined || single === undefined ? `__MV_M_${multi ?? "_"}__` : `__MV_S_${single}__`,
  );
// JSON and TOML have no bare words, so a metavariable there is written as a string: "$VALUE".
const QUOTED = new Set(["json", "toml"]);

interface Meta {
  name: string;
  multi: boolean;
}

class TreeMatcher {
  captures = new Map<string, string>();
  constructor(
    private readonly source: string,
    private readonly language: string,
  ) {}

  private meta(node: Node): Meta | undefined {
    let text = node.text;
    if (QUOTED.has(this.language) && /^(["']).*\1$/su.test(text)) text = text.slice(1, -1);
    const found = PLACEHOLDER.exec(text);
    return found ? { name: found[2] as string, multi: found[1] === "M" } : undefined;
  }

  private bind(name: string, text: string): boolean {
    if (name === "_") return true;
    const known = this.captures.get(name);
    if (known !== undefined) return known === text;
    this.captures.set(name, text);
    return true;
  }

  /** Children that carry meaning: comments, separators and unnamed punctuation commas are left out. */
  private kids(node: Node): Node[] {
    return node.children.filter(
      (child): child is Node =>
        child !== null &&
        !child.isExtra &&
        !(!child.isNamed && (child.type === "," || child.type === ";")),
    );
  }

  node(pattern: Node, target: Node, targetSource = this.source): boolean {
    const meta = this.meta(pattern);
    if (meta) return this.bind(meta.name, target.text);
    if (pattern.type !== target.type || pattern.isNamed !== target.isNamed) return false;
    if (pattern.childCount === 0) return pattern.text === target.text;
    return this.list(this.kids(pattern), 0, this.kids(target), 0, targetSource);
  }

  private list(patterns: Node[], i: number, targets: Node[], j: number, source: string): boolean {
    if (i === patterns.length) return j === targets.length;
    const pattern = patterns[i] as Node;
    const meta = this.meta(pattern);
    if (meta?.multi) {
      for (let end = j; end <= targets.length; end++) {
        const saved = new Map(this.captures);
        const text =
          end === j
            ? ""
            : source.slice((targets[j] as Node).startIndex, (targets[end - 1] as Node).endIndex);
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

/** The one construct the pattern describes: wrappers (module, expression statement) that cover exactly its text are skipped. */
async function patternNode(grammar: Grammar, store: GrammarStore, pattern: string) {
  const text = placeholders(pattern);
  const tree = await parse(grammar, store, text);
  const errors = errorsIn(tree.rootNode);
  if (errors.length > 0) {
    tree.delete();
    const hint = QUOTED.has(grammar.name) ? ' (write a metavariable as a string: "$NAME")' : "";
    throw new Error(
      `Invalid pattern: ${grammar.name} does not parse it (line ${errors[0]?.startLine})${hint}`,
    );
  }
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  let node = tree.rootNode;
  for (;;) {
    const kids = node.namedChildren.filter((child): child is Node => !!child && !child.isExtra);
    const only = kids[0];
    if (kids.length === 1 && only && only.startIndex === start && only.endIndex === end)
      node = only;
    else break;
  }
  if (node.id === tree.rootNode.id && tree.rootNode.namedChildCount > 1) {
    tree.delete();
    throw new Error("Invalid pattern: give exactly one statement or expression");
  }
  return { node, tree, text };
}

/** Walks every node of `root` in order; `outermost` stops descending below a match. */
function matches(
  root: Node,
  pattern: Node,
  matcher: TreeMatcher,
  source: string,
  outermost: boolean,
): { node: Node; captures: Map<string, string> }[] {
  const found: { node: Node; captures: Map<string, string> }[] = [];
  const visit = (node: Node): void => {
    matcher.captures = new Map();
    if (matcher.node(pattern, node, source)) {
      found.push({ node, captures: matcher.captures });
      if (outermost) return;
    }
    for (const child of node.children) if (child) visit(child);
  };
  visit(root);
  return found;
}

const MAX_RESULTS = 100;
const RESULT_BUDGET = 21000;
const SNIPPET_CHARS = 500;
const CAPTURE_CHARS = 100;

/** Resolves the requested language when it is one of the tree-sitter grammars; `undefined` for TypeScript, JavaScript and unknown names. */
export const treeLanguage = (name: string | undefined) => grammarOf(name);

const notEnabled = (grammar: Grammar, limits: Limits, verb: string) =>
  `${grammar.name} is not enabled for structural ${verb}: add it to the languages setting (enabled: ${limits.languages.join(", ")}).`;

function relativePath(workspace: string, full: string) {
  return relative(workspace, full).split("\\").join("/");
}

export async function treeSearch(
  workspace: string,
  grammar: Grammar,
  input: SearchInput,
  signal: AbortSignal,
  limits: Limits,
  store: GrammarStore,
) {
  const base = { language: grammar.name, pattern: input.pattern ?? "" };
  if (!limits.languages.includes(grammar.name))
    return {
      ...base,
      count: 0,
      files: 0,
      truncated: false,
      matches: [] as Match[],
      supported: limits.languages,
      message: notEnabled(grammar, limits, "search"),
    };
  if (!input.pattern) throw new Error("Pattern required");
  const { node: pattern, tree: patternTree } = await patternNode(grammar, store, input.pattern);
  try {
    const limit = Math.min(Math.max(input.maxResults ?? 50, 1), MAX_RESULTS);
    const selected = globFilter(input.paths);
    const found: Match[] = [];
    const matched = new Set<string>();
    let bytes = 0;
    let truncated = false;
    let seen = 0;
    const skip = input.skip ?? 0;
    const budget = { files: MAX_FILES };
    for (const full of walk(workspace, budget)) {
      if (signal.aborted) throw new Error("Cancelled");
      if (truncated) break;
      const path = relativePath(workspace, full);
      if (!grammar.extensions.some((extension) => path.endsWith(extension)) || !selected(path))
        continue;
      if (lstatSync(full).size > limits.maxFileBytes) continue;
      const text = readFileSync(full, "utf8");
      const tree = await parse(grammar, store, text, signal);
      try {
        const matcher = new TreeMatcher(text, grammar.name);
        for (const { node, captures } of matches(tree.rootNode, pattern, matcher, text, false)) {
          if (seen++ < skip) continue;
          const lines = node.text.split("\n");
          let snippet = lines.slice(0, limits.snippetLines).join("\n");
          if (lines.length > limits.snippetLines || snippet.length > SNIPPET_CHARS)
            snippet = `${snippet.slice(0, SNIPPET_CHARS)}…`;
          const list = [...captures].map(([key, value]) => ({
            key: key.slice(0, 64),
            value: value.slice(0, CAPTURE_CHARS),
          }));
          const hit: Match = {
            path,
            startLine: node.startPosition.row + 1,
            endLine: node.endPosition.row + 1,
            text: snippet,
            ...(list.length > 0 ? { captures: list } : {}),
          };
          const size = Buffer.byteLength(JSON.stringify(hit)) + 1;
          if (found.length >= limit || bytes + size > RESULT_BUDGET) {
            truncated = true;
            break;
          }
          bytes += size;
          found.push(hit);
          matched.add(path);
        }
      } finally {
        tree.delete();
      }
    }
    return {
      ...base,
      count: found.length,
      files: matched.size,
      truncated: truncated || budget.files < 0,
      ...(truncated ? { message: nextPage(skip + found.length) } : {}),
      matches: found,
    };
  } finally {
    patternTree.delete();
  }
}

const SINGLE_NAMES = /\$\$\$([A-Z_][A-Z0-9_]*)?|\$([A-Z_][A-Z0-9_]*)/gu;
const namesOf = (text: string) =>
  new Set([...text.matchAll(SINGLE_NAMES)].map((m) => m[1] ?? m[2] ?? "_"));

/** The replacement with its metavariables filled in; an empty `$$$NAME` takes a neighbouring comma. */
function fill(template: string, captures: Map<string, string>): string {
  return template.replace(
    /(,\s*)?\$\$\$([A-Z_][A-Z0-9_]*)?(,\s*)?|\$([A-Z_][A-Z0-9_]*)/gu,
    (_, lead = "", multi?: string, trail = "", single?: string) => {
      if (single !== undefined) return captures.get(single) ?? "";
      const text = captures.get(multi ?? "_") ?? "";
      return text === "" ? (lead && trail ? trail : "") : lead + text + trail;
    },
  );
}

const apply = (text: string, edits: readonly Edit[]) =>
  edits
    .toSorted((a, b) => b.start - a.start)
    .reduce((out, e) => out.slice(0, e.start) + e.newText + out.slice(e.start + e.length), text);

const FILE_DIFF_CHARS = 1500;
const MAX_SKIPPED = 20;

/** Stages a structural rewrite for a tree-sitter language; the writes go through the same approval as TypeScript's. */
export async function treePropose(
  workspace: string,
  grammar: Grammar,
  input: RewriteInput,
  limits: Limits,
  signal: AbortSignal,
  store: GrammarStore,
): Promise<Proposal> {
  const base = {
    id: randomBytes(6).toString("hex"),
    language: grammar.name,
    pattern: input.pattern ?? "",
    replacement: input.replacement ?? "",
    files: [] as FileProposal[],
    skipped: [] as Proposal["skipped"],
    applied: new Set<string>(),
  };
  if (!limits.languages.includes(grammar.name))
    return { ...base, message: notEnabled(grammar, limits, "rewrite") };
  if (!input.pattern) throw new Error("Pattern required");
  if (input.replacement === undefined) throw new Error("Replacement required");
  const bound = namesOf(input.pattern);
  for (const name of namesOf(input.replacement))
    if (name === "_" || !bound.has(name))
      throw new Error(
        `Replacement uses $${name === "_" ? "_ or a bare $$$" : name}, which the pattern does not capture by name.`,
      );
  const { node: pattern, tree: patternTree } = await patternNode(grammar, store, input.pattern);
  try {
    const selected = globFilter(input.paths);
    const budget = { files: MAX_FILES };
    let count = 0;
    for (const full of walk(workspace, budget)) {
      if (signal.aborted) throw new Error("Cancelled");
      const path = relativePath(workspace, full);
      if (!grammar.extensions.some((extension) => path.endsWith(extension)) || !selected(path))
        continue;
      const read = readText(full, limits.maxFileBytes);
      if ("reason" in read) {
        if (base.skipped.length < MAX_SKIPPED) base.skipped.push({ path, reason: read.reason });
        continue;
      }
      const tree = await parse(grammar, store, read.text, signal);
      let edits: Edit[];
      let before: number;
      try {
        before = errorsIn(tree.rootNode).length;
        const matcher = new TreeMatcher(read.text, grammar.name);
        edits = matches(tree.rootNode, pattern, matcher, read.text, true).flatMap(
          ({ node, captures }) => {
            const oldText = node.text;
            const newText = fill(input.replacement as string, captures);
            return newText === oldText
              ? []
              : [{ path, start: node.startIndex, length: oldText.length, oldText, newText }];
          },
        );
      } finally {
        tree.delete();
      }
      if (edits.length === 0) continue;
      const after = await parses(grammar.name, apply(read.text, edits), store);
      if (after.errorRanges.length > before) {
        if (base.skipped.length < MAX_SKIPPED)
          base.skipped.push({ path, reason: "the rewrite would not parse" });
        continue;
      }
      count += edits.length;
      if (count > limits.maxMatches)
        throw new Error(
          `More than ${limits.maxMatches} matches (setting maxMatches); narrow the pattern or paths.`,
        );
      if (base.files.length >= limits.maxFiles)
        throw new Error(
          `More than ${limits.maxFiles} files match (setting maxFiles); narrow the pattern or paths.`,
        );
      const source = new Source(read.text);
      const diff = diffOf(edits, () => source, FILE_DIFF_CHARS);
      base.files.push({ path, digest: digest(read.text), edits, diff: diff.text, cut: diff.cut });
    }
    return base;
  } finally {
    patternTree.delete();
  }
}
