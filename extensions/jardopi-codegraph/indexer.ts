/**
 * jardopi-codegraph/indexer — the pure code-graph core.
 *
 * A dependency-free, heuristic TS/JS symbol + reference index. It scans source
 * text (comments/strings stripped) for definitions and call-sites, then answers
 * structural queries (callers/callees/impact/…) over the result. It is NOT a
 * full tree-sitter parse — see the README for the v1 deviation — but it is
 * deterministic and needs no runtime deps or external binary, so it fits L1/L7.
 * Everything here is pure: it takes source strings in, never touches the disk.
 */

export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "const"
  | "variable";

export interface Def {
  name: string;
  kind: SymbolKind;
  file: string;
  /** 1-based line of the declaration. */
  line: number;
  /** 1-based inclusive end of the declaration's span (best-effort). */
  endLine: number;
  /** Trimmed declaration line, capped. */
  signature: string;
  exported: boolean;
}

export interface Ref {
  /** The called identifier. */
  name: string;
  file: string;
  line: number;
}

export interface CodeIndex {
  defs: Def[];
  refs: Ref[];
  files: string[];
  builtAt: number;
}

/** Language reserved words and control forms that look like calls but aren't. */
const KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "function",
  "typeof",
  "await",
  "yield",
  "case",
  "do",
  "else",
  "new",
  "delete",
  "void",
  "in",
  "of",
  "instanceof",
  "super",
  "this",
  "constructor",
  "require",
  "import",
  "as",
  "from",
  "async",
  "and",
  "or",
]);

const METHOD_EXCLUDE = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "function",
  "constructor",
  "else",
  "do",
]);

/** Strip comments and string/template contents so braces and calls are real. */
export function stripCode(lines: readonly string[]): string[] {
  const out: string[] = [];
  let inBlock = false;
  let inTemplate = false;
  for (const raw of lines) {
    let result = "";
    let i = 0;
    while (i < raw.length) {
      const ch = raw[i] ?? "";
      const next = raw[i + 1] ?? "";
      if (inBlock) {
        if (ch === "*" && next === "/") {
          inBlock = false;
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }
      if (inTemplate) {
        if (ch === "`") {
          inTemplate = false;
          result += "`";
        }
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlock = true;
        i += 2;
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === '"' || ch === "'") {
        const quote = ch;
        result += quote;
        i += 1;
        while (i < raw.length && raw[i] !== quote) {
          if (raw[i] === "\\") i += 1;
          i += 1;
        }
        result += quote;
        i += 1;
        continue;
      }
      if (ch === "`") {
        inTemplate = true;
        result += "`";
        i += 1;
        continue;
      }
      result += ch;
      i += 1;
    }
    out.push(result);
  }
  return out;
}

interface DefHead {
  name: string;
  kind: SymbolKind;
  exported: boolean;
}

const DEF_MATCHERS: Array<{ kind: SymbolKind; re: RegExp; group: number }> = [
  { kind: "interface", re: /^\s*(export\s+)?interface\s+([A-Za-z_$][\w$]*)/, group: 2 },
  { kind: "type", re: /^\s*(export\s+)?type\s+([A-Za-z_$][\w$]*)/, group: 2 },
  { kind: "enum", re: /^\s*(export\s+)?(const\s+)?enum\s+([A-Za-z_$][\w$]*)/, group: 3 },
  {
    kind: "class",
    re: /^\s*(export\s+)?(default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
    group: 4,
  },
  {
    kind: "function",
    re: /^\s*(export\s+)?(default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    group: 4,
  },
];

const ARROW_RE =
  /^\s*(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(:[^=]+)?=\s*(async\s+)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*(:[^=]+)?=>/;
const FN_EXPR_RE =
  /^\s*(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(:[^=]+)?=\s*(async\s+)?function\b/;
const VAR_RE = /^\s*(export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/;
const METHOD_RE =
  /^\s*(public\s+|private\s+|protected\s+|static\s+|readonly\s+|async\s+|get\s+|set\s+|override\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*(<[^>]*>)?\s*\([^;{]*\)\s*(:[^={]+)?\{/;

function matchDefHead(stripped: string): DefHead | undefined {
  for (const matcher of DEF_MATCHERS) {
    const m = matcher.re.exec(stripped);
    const name = m?.[matcher.group];
    if (name !== undefined) {
      return { name, kind: matcher.kind, exported: m?.[1] !== undefined };
    }
  }
  const arrow = ARROW_RE.exec(stripped) ?? FN_EXPR_RE.exec(stripped);
  if (arrow?.[3] !== undefined) {
    return { name: arrow[3], kind: "function", exported: arrow[1] !== undefined };
  }
  const variable = VAR_RE.exec(stripped);
  if (variable?.[3] !== undefined) {
    const kind: SymbolKind = variable[2] === "const" ? "const" : "variable";
    return { name: variable[3], kind, exported: variable[1] !== undefined };
  }
  const method = METHOD_RE.exec(stripped);
  if (method?.[2] !== undefined && !METHOD_EXCLUDE.has(method[2])) {
    return { name: method[2], kind: "method", exported: false };
  }
  return undefined;
}

/** Forward brace-match from `start` to find a declaration's last line. */
function spanEnd(stripped: readonly string[], start: number): number {
  let depth = 0;
  let opened = false;
  for (let i = start; i < stripped.length; i += 1) {
    const line = stripped[i] ?? "";
    for (const ch of line) {
      if (ch === "{") {
        depth += 1;
        opened = true;
      } else if (ch === "}") {
        depth -= 1;
      }
    }
    if (opened && depth <= 0) return i;
    // A single-line declaration with no block (arrow expr, type alias) ends here.
    if (!opened && (line.includes(";") || i > start)) return i === start ? start : i - 1;
  }
  return stripped.length - 1;
}

const CALL_RE = /\b([A-Za-z_$][\w$]*)\s*\(/g;

/** Extract every definition and call-site from one file's source. */
export function extractFile(file: string, source: string): { defs: Def[]; refs: Ref[] } {
  const lines = source.split("\n");
  const stripped = stripCode(lines);
  const defs: Def[] = [];
  const refs: Ref[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const s = stripped[i] ?? "";
    const head = matchDefHead(s);
    if (head !== undefined) {
      const end = spanEnd(stripped, i);
      defs.push({
        name: head.name,
        kind: head.kind,
        file,
        line: i + 1,
        endLine: Math.max(i, end) + 1,
        signature: (lines[i] ?? "").trim().slice(0, 200),
        exported: head.exported,
      });
    }
    for (const m of s.matchAll(CALL_RE)) {
      const name = m[1];
      if (name !== undefined && !KEYWORDS.has(name)) refs.push({ name, file, line: i + 1 });
    }
  }
  return { defs, refs };
}

/** Build the whole index from a map of repo-relative path → source. */
export function buildIndex(files: ReadonlyMap<string, string>, now: number): CodeIndex {
  const defs: Def[] = [];
  const refs: Ref[] = [];
  for (const [file, source] of files) {
    const extracted = extractFile(file, source);
    defs.push(...extracted.defs);
    refs.push(...extracted.refs);
  }
  return { defs, refs, files: [...files.keys()].toSorted(), builtAt: now };
}

function subsequenceScore(query: string, name: string): number {
  const q = query.toLowerCase();
  const n = name.toLowerCase();
  if (q === n) return 1000;
  if (n.includes(q)) return 500 - (n.length - q.length);
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let i = 0; i < n.length && qi < q.length; i += 1) {
    if (n[i] === q[qi]) {
      streak += 1;
      score += streak;
      qi += 1;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : -1;
}

/** Fuzzy symbol search over definition names. */
export function searchSymbols(index: CodeIndex, query: string, limit: number): Def[] {
  return index.defs
    .map((def) => ({ def, score: subsequenceScore(query, def.name) }))
    .filter((entry) => entry.score >= 0)
    .toSorted((a, b) => b.score - a.score || a.def.name.length - b.def.name.length)
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.def);
}

/** Every definition of `name` (a name can be defined in several places). */
export function getNode(index: CodeIndex, name: string): Def[] {
  return index.defs.filter((def) => def.name === name);
}

/** The definition whose span encloses (file, line), if any. */
export function enclosingSymbol(index: CodeIndex, file: string, line: number): Def | undefined {
  let best: Def | undefined;
  for (const def of index.defs) {
    if (def.file !== file || line < def.line || line > def.endLine) continue;
    if (best === undefined || def.line > best.line) best = def;
  }
  return best;
}

export interface CallSite {
  file: string;
  line: number;
  enclosing: string | undefined;
}

/** Call-sites of `name`, excluding lines inside `name`'s own definition. */
export function findCallers(index: CodeIndex, name: string): CallSite[] {
  const ownSpans = getNode(index, name).map((def) => ({
    file: def.file,
    start: def.line,
    end: def.endLine,
  }));
  const insideOwn = (file: string, line: number): boolean =>
    ownSpans.some((span) => span.file === file && line >= span.start && line <= span.end);
  return index.refs
    .filter((ref) => ref.name === name && !insideOwn(ref.file, ref.line))
    .map((ref) => ({
      file: ref.file,
      line: ref.line,
      enclosing: enclosingSymbol(index, ref.file, ref.line)?.name,
    }));
}

/** Names called within `name`'s definition span that are themselves defined. */
export function findCallees(index: CodeIndex, name: string): string[] {
  const defined = new Set(index.defs.map((def) => def.name));
  const callees = new Set<string>();
  for (const def of getNode(index, name)) {
    for (const ref of index.refs) {
      if (
        ref.file === def.file &&
        ref.line >= def.line &&
        ref.line <= def.endLine &&
        ref.name !== name &&
        defined.has(ref.name)
      ) {
        callees.add(ref.name);
      }
    }
  }
  return [...callees].toSorted();
}

export interface ImpactNode {
  name: string;
  depth: number;
}

/** Transitive callers of `name` up to `maxDepth` (who is affected if it changes). */
export function computeImpact(index: CodeIndex, name: string, maxDepth: number): ImpactNode[] {
  const seen = new Set<string>([name]);
  const out: ImpactNode[] = [];
  let frontier = [name];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth += 1) {
    const nextNames = new Set<string>();
    for (const target of frontier) {
      for (const caller of findCallers(index, target)) {
        if (caller.enclosing !== undefined && !seen.has(caller.enclosing)) {
          seen.add(caller.enclosing);
          nextNames.add(caller.enclosing);
          out.push({ name: caller.enclosing, depth });
        }
      }
    }
    frontier = [...nextNames];
  }
  return out;
}

export interface Neighborhood {
  node: Def[];
  callers: CallSite[];
  callees: string[];
}

/** Immediate structural neighborhood of a symbol. */
export function explore(index: CodeIndex, name: string): Neighborhood {
  return {
    node: getNode(index, name),
    callers: findCallers(index, name),
    callees: findCallees(index, name),
  };
}

export interface FileSummary {
  file: string;
  defs: number;
}

/** Files in the index with their definition counts. */
export function listFiles(index: CodeIndex): FileSummary[] {
  const counts = new Map<string, number>();
  for (const file of index.files) counts.set(file, 0);
  for (const def of index.defs) counts.set(def.file, (counts.get(def.file) ?? 0) + 1);
  return [...counts.entries()]
    .map(([file, defs]) => ({ file, defs }))
    .toSorted((a, b) => b.defs - a.defs || a.file.localeCompare(b.file));
}

export interface DeadSymbol {
  name: string;
  kind: SymbolKind;
  file: string;
  line: number;
}

/**
 * Kinds for which a call-site is the expected form of use, so that an absence
 * of callers is a real dead-code signal. Types/interfaces/consts are excluded:
 * the ref index only records `name(` call-sites, so their non-call usages are
 * invisible and would produce false "dead" flags.
 */
const CALLABLE_KINDS: ReadonlySet<SymbolKind> = new Set<SymbolKind>(["function", "class"]);

/**
 * Exported callable symbols (functions/classes) with no call-site anywhere in
 * the graph — the anti-dead-code signal, off the same index knip would need a
 * dep for. Best-effort: entry points and framework-invoked exports have no
 * in-repo caller and will appear here.
 */
export function findDeadSymbols(index: CodeIndex): DeadSymbol[] {
  const dead: DeadSymbol[] = [];
  for (const def of index.defs) {
    if (!def.exported || !CALLABLE_KINDS.has(def.kind)) continue;
    // findCallers already drops self-references (its insideOwn span filter),
    // so a function that only calls itself is correctly flagged as dead.
    if (findCallers(index, def.name).length === 0) {
      dead.push({ name: def.name, kind: def.kind, file: def.file, line: def.line });
    }
  }
  return dead.toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

interface RankedDef {
  def: Def;
  rank: number;
}

/**
 * PageRank over the symbol call graph. Nodes are defined names; a caller→callee
 * edge is added for each call-site whose enclosing symbol is itself defined, so
 * importance flows to widely-called symbols. `focus` biases the random jump
 * toward symbols defined in files whose path contains one of the fragments
 * (empty, or no match, ⇒ uniform). Highest rank first, name as tie-break.
 */
function pageRankSymbols(index: CodeIndex, focus: readonly string[]): RankedDef[] {
  const repDef = new Map<string, Def>();
  for (const def of index.defs) {
    const cur = repDef.get(def.name);
    if (cur === undefined || (def.exported && !cur.exported)) repDef.set(def.name, def);
  }
  const names = [...repDef.keys()];
  if (names.length === 0) return [];

  const defsByFile = new Map<string, Def[]>();
  for (const def of index.defs) {
    const bucket = defsByFile.get(def.file);
    if (bucket === undefined) defsByFile.set(def.file, [def]);
    else bucket.push(def);
  }
  const enclosing = (file: string, line: number): string | undefined => {
    let best: Def | undefined;
    for (const def of defsByFile.get(file) ?? []) {
      if (line < def.line || line > def.endLine) continue;
      if (best === undefined || def.line > best.line) best = def;
    }
    return best?.name;
  };

  const edges = new Map<string, Map<string, number>>();
  const outdeg = new Map<string, number>();
  for (const ref of index.refs) {
    if (!repDef.has(ref.name)) continue;
    const src = enclosing(ref.file, ref.line);
    if (src === undefined || src === ref.name || !repDef.has(src)) continue;
    let out = edges.get(src);
    if (out === undefined) {
      out = new Map();
      edges.set(src, out);
    }
    out.set(ref.name, (out.get(ref.name) ?? 0) + 1);
    outdeg.set(src, (outdeg.get(src) ?? 0) + 1);
  }

  const fragments = focus.filter((f) => f.length > 0);
  const weights = new Map<string, number>();
  let total = 0;
  for (const name of names) {
    const def = repDef.get(name);
    const focused =
      fragments.length > 0 && def !== undefined && fragments.some((f) => def.file.includes(f));
    if (focused) {
      weights.set(name, 1);
      total += 1;
    }
  }
  if (total === 0) {
    for (const name of names) weights.set(name, 1);
    total = names.length;
  }
  const teleport = new Map<string, number>();
  for (const name of names) teleport.set(name, (weights.get(name) ?? 0) / total);

  const damping = 0.85;
  let rank = new Map<string, number>(names.map((name) => [name, teleport.get(name) ?? 0]));
  for (let iter = 0; iter < 40; iter += 1) {
    let dangling = 0;
    for (const name of names) {
      if ((outdeg.get(name) ?? 0) === 0) dangling += rank.get(name) ?? 0;
    }
    const next = new Map<string, number>();
    for (const name of names) {
      const base = teleport.get(name) ?? 0;
      next.set(name, (1 - damping) * base + damping * dangling * base);
    }
    for (const [src, out] of edges) {
      const share = (rank.get(src) ?? 0) / (outdeg.get(src) ?? 1);
      for (const [dst, weight] of out) {
        next.set(dst, (next.get(dst) ?? 0) + damping * share * weight);
      }
    }
    rank = next;
  }

  const ranked: RankedDef[] = [];
  for (const name of names) {
    const def = repDef.get(name);
    if (def !== undefined) ranked.push({ def, rank: rank.get(name) ?? 0 });
  }
  return ranked.toSorted((a, b) => b.rank - a.rank || a.def.name.localeCompare(b.def.name));
}

/** ~1 token ≈ 4 chars — enough to size a map against a token budget. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Group ranked defs by file (files ordered by their top-ranked symbol). */
function renderMap(defs: readonly Def[]): string {
  const byFile = new Map<string, Def[]>();
  for (const def of defs) {
    const bucket = byFile.get(def.file);
    if (bucket === undefined) byFile.set(def.file, [def]);
    else bucket.push(def);
  }
  const blocks: string[] = [];
  for (const [file, group] of byFile) {
    const lines = group
      .toSorted((a, b) => a.line - b.line)
      .map((d) => `  ${d.line}: ${d.signature}`);
    blocks.push([file, ...lines].join("\n"));
  }
  return blocks.join("\n");
}

export interface RepoMap {
  text: string;
  count: number;
  tokens: number;
}

/**
 * A ranked signature map: PageRank the graph, then binary-search the largest
 * prefix of top signatures whose rendered form fits `budget` tokens. `focus`
 * personalizes toward files in play. On-demand only — never auto-injected.
 */
export function buildRepoMap(index: CodeIndex, focus: readonly string[], budget: number): RepoMap {
  const ranked = pageRankSymbols(index, focus).map((entry) => entry.def);
  let lo = 0;
  let hi = ranked.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(renderMap(ranked.slice(0, mid))) <= budget) lo = mid;
    else hi = mid - 1;
  }
  const text = renderMap(ranked.slice(0, lo));
  return { text, count: lo, tokens: estimateTokens(text) };
}
