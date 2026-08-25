import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { Type } from "typebox";
import { projectStateDir } from "@synthryn/sypi-coding-agent/extension-api";

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  "vendor",
]);
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_OUTPUT_BUDGET = 1000;
const MAX_OUTPUT_BUDGET = 5000;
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
const CALLABLE_KINDS = new Set(["function", "class"]);
const cache = new Map();
let analysisCache = new WeakMap();
const EXPORTED_DEFINITION = /^\s*export\b/;
const DEFINITION_PATTERNS = [
  ["interface", /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/],
  ["type", /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/],
  ["enum", /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/],
  ["class", /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/],
  ["function", /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/],
  [
    "function",
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
  ],
  [
    "function",
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/,
  ],
  ["const", /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*[:=]/],
  ["variable", /^\s*(?:export\s+)?(?:let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/],
];
const METHOD_DEFINITION =
  /^\s*(?:(?:public|private|protected|static|readonly|async|get|set|override)\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^;{]*\)\s*(?::[^={]+)?\{/;

function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot);
}

/**
 * Walk the same bounded TS/JS source set `readRepoFiles` and `statRepoFiles`
 * both need, handing each file to `visit` (relative posix path, full path).
 * The result records files omitted by scan bounds or transient filesystem
 * failures so callers can label an index as partial.
 */
function walkRepoFiles(root, visit) {
  const stack = [root];
  let count = 0;
  let skipped = 0;
  let truncated = false;
  while (stack.length > 0 && count < MAX_FILES) {
    const directory = stack.pop();
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      skipped += 1;
      continue;
    }
    for (const entry of entries) {
      if (count >= MAX_FILES) {
        truncated = true;
        break;
      }
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !IGNORED_DIRECTORIES.has(entry.name)) stack.push(full);
        continue;
      }
      if (!entry.isFile() || !SOURCE_EXTENSIONS.has(extensionOf(entry.name))) continue;
      if (visit(relative(root, full).split(sep).join("/"), full)) count += 1;
      else skipped += 1;
    }
  }
  if (count >= MAX_FILES && stack.length > 0) truncated = true;
  return { skipped, truncated };
}

/** Read bounded TS/JS source set. Ignore generated, dependency, hidden paths. */
function readRepoFiles(root, selected) {
  const files = new Map();
  let skipped = 0;
  if (selected !== undefined) {
    for (const relativePath of selected.keys()) {
      const source = readRepoFile(root, relativePath);
      if (source !== undefined) files.set(relativePath, source);
      else skipped += 1;
    }
    return { files, skipped, truncated: false };
  }
  const scan = walkRepoFiles(root, (relativePath, full) => {
    try {
      if (statSync(full).size > MAX_FILE_BYTES) return false;
      files.set(relativePath, readFileSync(full, "utf8"));
      return true;
    } catch {
      // A concurrent change only makes this file absent from this snapshot.
      return false;
    }
  });
  return { files, skipped: skipped + scan.skipped, truncated: scan.truncated };
}

function readRepoFile(root, relativePath) {
  try {
    const full = join(root, relativePath);
    if (statSync(full).size > MAX_FILE_BYTES) return undefined;
    return readFileSync(full, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Same walk as `readRepoFiles`, but `stat` only — no file content is read.
 * The staleness check (`stale`, below) only ever needs size/mtime, so this is
 * what keeps a cache hit a cache hit: reusing the parsed index without paying
 * to re-read every source file's bytes on every query.
 */
function statRepoFiles(root) {
  const files = new Map();
  const scan = walkRepoFiles(root, (relativePath, full) => {
    try {
      const info = statSync(full);
      if (info.size > MAX_FILE_BYTES) return false;
      files.set(relativePath, { size: info.size, mtimeMs: info.mtimeMs });
      return true;
    } catch {
      return false;
    }
  });
  return { files, skipped: scan.skipped, truncated: scan.truncated };
}

function stripCode(lines) {
  let block = false;
  return lines.map((raw) => {
    let text = "";
    let at = 0;
    while (at < raw.length) {
      const character = raw[at] ?? "";
      const next = raw[at + 1] ?? "";
      if (block) {
        if (character === "*" && next === "/") {
          block = false;
          at += 2;
        } else at += 1;
        continue;
      }
      if (character === "/" && next === "*") {
        block = true;
        at += 2;
        continue;
      }
      if (character === "/" && next === "/") break;
      if (character === "'" || character === '"' || character === "`") {
        const quote = character;
        text += quote;
        at += 1;
        while (at < raw.length && raw[at] !== quote) {
          if (raw[at] === "\\") at += 1;
          at += 1;
        }
        text += quote;
        at += 1;
        continue;
      }
      text += character;
      at += 1;
    }
    return text;
  });
}

function definitionHead(line) {
  const exported = EXPORTED_DEFINITION.test(line);
  for (const [kind, pattern] of DEFINITION_PATTERNS) {
    const name = pattern.exec(line)?.[1];
    if (name !== undefined) return { name, kind, exported };
  }
  const method = METHOD_DEFINITION.exec(line)?.[1];
  if (method !== undefined && !KEYWORDS.has(method))
    return { name: method, kind: "method", exported: false };
  return undefined;
}

function spanEnd(lines, start) {
  let depth = 0;
  let opened = false;
  for (let index = start; index < lines.length; index += 1) {
    for (const character of lines[index] ?? "") {
      if (character === "{") {
        depth += 1;
        opened = true;
      } else if (character === "}") depth -= 1;
    }
    if (opened && depth <= 0) return index;
    if (!opened && ((lines[index] ?? "").includes(";") || index > start))
      return index === start ? start : index - 1;
  }
  return Math.max(0, lines.length - 1);
}

function extractFile(file, source) {
  const lines = source.split("\n");
  const clean = stripCode(lines);
  const defs = [];
  const refs = [];
  const call = /\b([A-Za-z_$][\w$]*)\s*\(/g;
  for (let index = 0; index < clean.length; index += 1) {
    const line = clean[index] ?? "";
    const head = definitionHead(line);
    if (head !== undefined) {
      defs.push({
        ...head,
        file,
        line: index + 1,
        endLine: Math.max(index, spanEnd(clean, index)) + 1,
        signature: (lines[index] ?? "").trim().slice(0, 200),
      });
    }
    for (const match of line.matchAll(call)) {
      const name = match[1];
      if (name !== undefined && !KEYWORDS.has(name)) refs.push({ name, file, line: index + 1 });
    }
  }
  return { defs, refs };
}

function createIndex(parts, fileStats, now, partial = false, skippedFiles = 0) {
  const defs = [];
  const refs = [];
  for (const extracted of parts.values()) {
    defs.push(...extracted.defs);
    refs.push(...extracted.refs);
  }
  const files = [...parts.keys()].toSorted((left, right) => left.localeCompare(right));
  const stats = files.flatMap((file) => {
    const info = fileStats?.get(file);
    return info === undefined ? [] : [{ file, size: info.size, mtimeMs: info.mtimeMs }];
  });
  return {
    defs,
    refs,
    files,
    fileStats: stats,
    builtAt: now,
    partial,
    skippedFiles,
  };
}

export function buildIndex(files, now, fileStats, partial = false, skippedFiles = 0) {
  const parts = new Map();
  for (const [file, source] of files) parts.set(file, extractFile(file, source));
  return createIndex(parts, fileStats, now, partial, skippedFiles);
}

function snapshotPath(cwd) {
  return join(projectStateDir("codegraph", cwd), "index.json");
}

function isIndex(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray(value.defs) &&
    Array.isArray(value.refs) &&
    Array.isArray(value.files) &&
    typeof value.builtAt === "number" &&
    (value.partial === undefined || typeof value.partial === "boolean") &&
    (value.skippedFiles === undefined ||
      (Number.isSafeInteger(value.skippedFiles) && value.skippedFiles >= 0))
  );
}

function indexStats(index) {
  if (!Array.isArray(index.fileStats)) return undefined;
  const stats = new Map();
  for (const value of index.fileStats) {
    if (
      typeof value !== "object" ||
      value === null ||
      typeof value.file !== "string" ||
      !Number.isFinite(value.size) ||
      !Number.isFinite(value.mtimeMs)
    )
      return undefined;
    stats.set(value.file, { size: value.size, mtimeMs: value.mtimeMs });
  }
  return stats.size === index.fileStats.length ? stats : undefined;
}

function matchesFiles(index, current) {
  const previous = indexStats(index);
  if (previous === undefined || previous.size !== current.size) return false;
  for (const [file, info] of current) {
    const cached = previous.get(file);
    if (cached === undefined || cached.size !== info.size || cached.mtimeMs !== info.mtimeMs)
      return false;
  }
  return true;
}

function incrementalIndex(root, current, previous, now, partial, skippedFiles) {
  const previousStats = indexStats(previous);
  if (previousStats === undefined) {
    const loaded = readRepoFiles(root, current);
    return buildIndex(
      loaded.files,
      now,
      current,
      partial || loaded.truncated || loaded.skipped > 0,
      skippedFiles + loaded.skipped,
    );
  }
  const defsByFile = new Map();
  const refsByFile = new Map();
  for (const definition of previous.defs) appendLookup(defsByFile, definition.file, definition);
  for (const reference of previous.refs) appendLookup(refsByFile, reference.file, reference);

  const parts = new Map();
  for (const [file, info] of current) {
    const cached = previousStats.get(file);
    if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      parts.set(file, {
        defs: defsByFile.get(file) ?? [],
        refs: refsByFile.get(file) ?? [],
      });
      continue;
    }
    const source = readRepoFile(root, file);
    if (source !== undefined) parts.set(file, extractFile(file, source));
  }
  const indexedStats = new Map([...current].filter(([file]) => parts.has(file)));
  const failedReads = [...current.keys()].filter((file) => !parts.has(file)).length;
  return createIndex(
    parts,
    indexedStats,
    now,
    partial || failedReads > 0,
    skippedFiles + failedReads,
  );
}

export function getIndex(cwd, now, refresh) {
  const scan = statRepoFiles(cwd);
  const current = scan.files;
  let previous;
  if (!refresh) {
    const memory = cache.get(cwd);
    if (memory !== undefined) {
      if (
        Boolean(memory.partial) === (scan.truncated || scan.skipped > 0) &&
        matchesFiles(memory, current)
      )
        return memory;
      previous = memory;
    }
    try {
      const disk = JSON.parse(readFileSync(snapshotPath(cwd), "utf8"));
      if (isIndex(disk)) {
        if (
          Boolean(disk.partial) === (scan.truncated || scan.skipped > 0) &&
          matchesFiles(disk, current)
        ) {
          cache.set(cwd, disk);
          return disk;
        }
        previous ??= disk;
      }
    } catch {
      // No reusable snapshot; build below.
    }
  }
  const index = (() => {
    if (previous === undefined) {
      const loaded = readRepoFiles(cwd, current);
      return buildIndex(
        loaded.files,
        now,
        current,
        scan.truncated || scan.skipped > 0 || loaded.truncated || loaded.skipped > 0,
        scan.skipped + loaded.skipped,
      );
    }
    return incrementalIndex(
      cwd,
      current,
      previous,
      now,
      scan.truncated || scan.skipped > 0,
      scan.skipped,
    );
  })();
  cache.set(cwd, index);
  try {
    writeFileSync(snapshotPath(cwd), JSON.stringify(index));
  } catch {
    index.snapshotError = "codegraph: index snapshot could not be persisted";
  }
  return index;
}

export function clearIndexCache() {
  cache.clear();
  analysisCache = new WeakMap();
}

function appendLookup(lookup, key, value) {
  const current = lookup.get(key);
  if (current === undefined) lookup.set(key, [value]);
  else current.push(value);
}

function analyzeIndex(index) {
  const cached = analysisCache.get(index);
  if (cached !== undefined) return cached;
  const defsByName = new Map();
  const defsByFile = new Map();
  const definitionCounts = new Map();
  for (const definition of index.defs) {
    appendLookup(defsByName, definition.name, definition);
    appendLookup(defsByFile, definition.file, definition);
    definitionCounts.set(definition.file, (definitionCounts.get(definition.file) ?? 0) + 1);
  }
  const analysis = {
    defsByName,
    defsByFile,
    definitionCounts,
    knownNames: new Set(defsByName.keys()),
    callersByName: new Map(),
    references: undefined,
  };
  analysisCache.set(index, analysis);
  return analysis;
}

function analyzeReferences(index, analysis) {
  if (analysis.references !== undefined) return analysis.references;
  const refsByName = new Map();
  const refsByFile = new Map();
  for (const reference of index.refs) {
    appendLookup(refsByName, reference.name, reference);
    appendLookup(refsByFile, reference.file, reference);
  }
  const references = { refsByName, refsByFile };
  analysis.references = references;
  return references;
}

function score(wanted, name) {
  const actual = name.toLowerCase();
  if (wanted === actual) return 1000;
  if (actual.includes(wanted)) return 500 - (actual.length - wanted.length);
  let at = 0;
  let streak = 0;
  let scoreValue = 0;
  for (const character of actual) {
    if (character === wanted[at]) {
      streak += 1;
      scoreValue += streak;
      at += 1;
    } else streak = 0;
  }
  return at === wanted.length ? scoreValue : -1;
}

export function searchSymbols(index, query, limit) {
  const wanted = query.toLowerCase();
  return index.defs
    .map((definition) => ({ definition, score: score(wanted, definition.name) }))
    .filter((entry) => entry.score >= 0)
    .toSorted(
      (left, right) =>
        right.score - left.score || left.definition.name.length - right.definition.name.length,
    )
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.definition);
}

export function getNode(index, name) {
  return [...(analyzeIndex(index).defsByName.get(name) ?? [])];
}

function callers(index, name) {
  const analysis = analyzeIndex(index);
  const cached = analysis.callersByName.get(name);
  if (cached !== undefined) return cached;
  const references = analyzeReferences(index, analysis);
  const own = analysis.defsByName.get(name) ?? [];
  const found = [];
  for (const reference of references.refsByName.get(name) ?? []) {
    if (
      own.some(
        (definition) =>
          definition.file === reference.file &&
          reference.line >= definition.line &&
          reference.line <= definition.endLine,
      )
    )
      continue;
    let enclosing;
    for (const definition of analysis.defsByFile.get(reference.file) ?? []) {
      if (
        reference.line >= definition.line &&
        reference.line <= definition.endLine &&
        (enclosing === undefined || definition.line > enclosing.line)
      )
        enclosing = definition;
    }
    found.push({ ...reference, enclosing: enclosing?.name });
  }
  analysis.callersByName.set(name, found);
  return found;
}

function callees(index, name) {
  const analysis = analyzeIndex(index);
  const references = analyzeReferences(index, analysis);
  const found = new Set();
  for (const definition of getNode(index, name)) {
    for (const reference of references.refsByFile.get(definition.file) ?? []) {
      if (
        reference.line >= definition.line &&
        reference.line <= definition.endLine &&
        reference.name !== name &&
        analysis.knownNames.has(reference.name)
      )
        found.add(reference.name);
    }
  }
  return [...found].toSorted((left, right) => left.localeCompare(right));
}

function impact(index, name, depth) {
  const seen = new Set([name]);
  const impacted = [];
  let frontier = [name];
  for (let level = 1; level <= depth && frontier.length > 0; level += 1) {
    const next = new Set();
    for (const item of frontier)
      for (const caller of callers(index, item)) {
        if (caller.enclosing !== undefined && !seen.has(caller.enclosing)) {
          seen.add(caller.enclosing);
          next.add(caller.enclosing);
          impacted.push({ name: caller.enclosing, depth: level });
        }
      }
    frontier = [...next];
  }
  return impacted;
}

function deadSymbols(index) {
  return index.defs
    .filter(
      (definition) =>
        definition.exported &&
        CALLABLE_KINDS.has(definition.kind) &&
        callers(index, definition.name).length === 0,
    )
    .toSorted((left, right) => left.file.localeCompare(right.file) || left.line - right.line);
}

function listFiles(index) {
  const definitionCounts = analyzeIndex(index).definitionCounts;
  return index.files
    .map((file) => ({
      file,
      defs: definitionCounts.get(file) ?? 0,
    }))
    .toSorted((left, right) => right.defs - left.defs || left.file.localeCompare(right.file));
}

function estimateTokens(characters) {
  return Math.ceil(characters / 4);
}

function normalizeOutputBudget(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_OUTPUT_BUDGET;
  return Math.min(MAX_OUTPUT_BUDGET, Math.max(1, Math.floor(value)));
}

function budgetLines(lines, budget) {
  const selected = [];
  let length = 0;
  for (const line of lines) {
    const next = selected.length === 0 ? line.length : length + 1 + line.length;
    if (estimateTokens(next) > budget) break;
    selected.push(line);
    length = next;
  }
  const truncated = selected.length < lines.length;
  if (truncated && selected.length === 0)
    return { text: "output exceeds budget; raise budget", truncated };
  if (truncated) selected.push("... truncated; raise budget to see more");
  return { text: selected.join("\n"), truncated };
}

export function repoMap(index, focus, budget) {
  const outputBudget = normalizeOutputBudget(budget);
  const fragments = focus.filter((value) => value.length > 0);
  const callerCounts = new Map();
  for (const definition of index.defs) {
    if (!callerCounts.has(definition.name)) {
      callerCounts.set(definition.name, callers(index, definition.name).length);
    }
  }
  const ranked = [...index.defs].toSorted((left, right) => {
    const leftFocus = fragments.some((fragment) => left.file.includes(fragment)) ? 1 : 0;
    const rightFocus = fragments.some((fragment) => right.file.includes(fragment)) ? 1 : 0;
    return (
      rightFocus - leftFocus ||
      callerCounts.get(right.name) - callerCounts.get(left.name) ||
      left.file.localeCompare(right.file)
    );
  });
  const lines = [];
  // Running length rather than re-joining the accumulated lines per candidate:
  // the join is what the estimate reads, and redoing it each round is
  // quadratic in the output size on an index with tens of thousands of defs.
  let length = 0;
  for (const definition of ranked) {
    const line = `${definition.file}:${definition.line}  ${definition.signature}`;
    const next = lines.length === 0 ? line.length : length + 1 + line.length;
    if (estimateTokens(next) > outputBudget) continue;
    lines.push(line);
    length = next;
  }
  return { text: lines.join("\n"), count: lines.length, truncated: lines.length < ranked.length };
}

export function autoIndexEnabled(ctx) {
  const settings = ctx.readScopedSettings("codegraph");
  return typeof settings === "object" && settings !== null && settings.autoIndex === true;
}

const parameters = Type.Object({
  op: Type.Union(
    [
      "search",
      "node",
      "callers",
      "callees",
      "impact",
      "explore",
      "dead-symbol",
      "repo-map",
      "files",
      "status",
    ].map((op) => Type.Literal(op)),
  ),
  query: Type.Optional(Type.String({ description: "fuzzy symbol query for op:search" })),
  symbol: Type.Optional(
    Type.String({ description: "symbol for node, callers, callees, impact, or explore" }),
  ),
  limit: Type.Optional(Type.Number({ description: "maximum search results, default 20" })),
  depth: Type.Optional(Type.Number({ description: "impact depth, default 3" })),
  focus: Type.Optional(Type.Array(Type.String({ description: "repo-map file path fragment" }))),
  budget: Type.Optional(
    Type.Number({ description: "maximum output tokens, default 1000, capped at 5000" }),
  ),
  refresh: Type.Optional(Type.Boolean({ description: "rebuild index before query" })),
});

function indexWarning(index) {
  const warnings = [];
  if (index?.partial) {
    const count = Number.isSafeInteger(index.skippedFiles) ? index.skippedFiles : 0;
    const files = `${count} file${count === 1 ? "" : "s"}`;
    warnings.push(
      `codegraph: partial index; ${files} omitted by scan bounds or filesystem changes`,
    );
  }
  if (typeof index?.snapshotError === "string") warnings.push(index.snapshotError);
  return warnings.length === 0 ? undefined : warnings.join("\n");
}

function result(text, op, count, isError = false, truncated = false, index) {
  const warning = indexWarning(index);
  return {
    content: [{ type: "text", text: warning === undefined ? text : `${text}\n${warning}` }],
    details: isError
      ? undefined
      : {
          op,
          count,
          ...(truncated ? { truncated: true } : {}),
          ...(index?.partial === true ? { partial: true } : {}),
          ...(warning === undefined ? {} : { warning }),
        },
    ...(isError ? { isError: true } : {}),
  };
}

function budgetedResult(lines, op, count, budget, index) {
  const output = budgetLines(lines, budget);
  return result(output.text, op, count, false, output.truncated, index);
}

function callLineItems(items) {
  return items.map(
    (item) =>
      `${item.file}:${item.line}${item.enclosing === undefined ? "" : `  in ${item.enclosing}`}`,
  );
}

export default function codegraph(api) {
  api.registerTool({
    name: "codegraph",
    label: "Code Graph",
    description:
      "Structural queries over a local TS/JS index. op:search, node, callers, callees, impact, explore, dead-symbol, repo-map, files, or status.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const index = getIndex(ctx.cwd, Date.now(), params.refresh === true);
      const respond = (text, op, count, isError = false, truncated = false) =>
        result(text, op, count, isError, truncated, index);
      const respondBudgeted = (lines, op, count, budget) =>
        budgetedResult(lines, op, count, budget, index);
      const symbolOperation = new Set(["node", "callers", "callees", "impact", "explore"]);
      if (
        symbolOperation.has(params.op) &&
        (typeof params.symbol !== "string" || params.symbol === "")
      )
        return respond(`op:${params.op} requires a symbol`, params.op, 0, true);
      const symbol = params.symbol ?? "";
      const budget = normalizeOutputBudget(params.budget);
      if (params.op === "search") {
        if (typeof params.query !== "string" || params.query === "")
          return respond("op:search requires a query", "search", 0, true);
        const found = searchSymbols(index, params.query, params.limit ?? 20);
        if (found.length === 0) return respond("no matching symbols", "search", 0);
        return respondBudgeted(
          found.map(
            (definition) =>
              `${definition.kind} ${definition.name}  ${definition.file}:${definition.line}`,
          ),
          "search",
          found.length,
          budget,
        );
      }
      if (params.op === "node") {
        const found = getNode(index, symbol);
        if (found.length === 0) return respond(`no symbol named ${symbol}`, "node", 0);
        return respondBudgeted(
          found.map(
            (definition) =>
              `${definition.kind} ${definition.name}  ${definition.file}:${definition.line}-${definition.endLine}\n  ${definition.signature}`,
          ),
          "node",
          found.length,
          budget,
        );
      }
      if (params.op === "callers") {
        const found = callers(index, symbol);
        if (found.length === 0) return respond(`no callers of ${symbol}`, "callers", 0);
        return respondBudgeted(callLineItems(found), "callers", found.length, budget);
      }
      if (params.op === "callees") {
        const found = callees(index, symbol);
        if (found.length === 0) return respond(`${symbol} calls nothing indexed`, "callees", 0);
        return respondBudgeted(found, "callees", found.length, budget);
      }
      if (params.op === "impact") {
        const found = impact(index, symbol, params.depth ?? 3);
        if (found.length === 0) return respond(`nothing depends on ${symbol}`, "impact", 0);
        return respondBudgeted(
          found.map((item) => `${"  ".repeat(item.depth - 1)}${item.name} (depth ${item.depth})`),
          "impact",
          found.length,
          budget,
        );
      }
      if (params.op === "explore") {
        const node = getNode(index, symbol);
        if (node.length === 0) return respond(`no symbol named ${symbol}`, "explore", 0, true);
        const foundCallers = callers(index, symbol);
        const foundCallees = callees(index, symbol);
        return respondBudgeted(
          [
            `${node[0].kind} ${node[0].name}  ${node[0].file}:${node[0].line}`,
            `callers (${foundCallers.length}):`,
            ...(callLineItems(foundCallers).length > 0 ? callLineItems(foundCallers) : ["  —"]),
            `callees (${foundCallees.length}): ${foundCallees.join(", ") || "—"}`,
          ],
          "explore",
          foundCallers.length + foundCallees.length,
          budget,
        );
      }
      if (params.op === "dead-symbol") {
        const found = deadSymbols(index);
        if (found.length === 0)
          return respond("no unreferenced exported functions or classes", "dead-symbol", 0);
        return respondBudgeted(
          found.map(
            (definition) =>
              `${definition.kind} ${definition.name}  ${definition.file}:${definition.line}`,
          ),
          "dead-symbol",
          found.length,
          budget,
        );
      }
      if (params.op === "repo-map") {
        const map = repoMap(index, params.focus ?? [], budget);
        const empty =
          index.defs.length === 0
            ? "no symbols indexed"
            : "budget too small to fit any signature — raise budget";
        if (map.count === 0) return respond(empty, "repo-map", 0, false, map.truncated);
        const text = map.truncated
          ? `${map.text}\n... truncated; raise budget to see more`
          : map.text;
        return respond(text, "repo-map", map.count, false, map.truncated);
      }
      if (params.op === "files") {
        const found = listFiles(index);
        return respondBudgeted(
          found.map((file) => `${file.defs}\t${file.file}`),
          "files",
          found.length,
          budget,
        );
      }
      const seconds = Math.round((Date.now() - index.builtAt) / 1000);
      return respond(
        `files: ${index.files.length}\nsymbols: ${index.defs.length}\nrefs: ${index.refs.length}\nbuilt: ${seconds}s ago`,
        "status",
        index.defs.length,
      );
    },
  });
  api.on("session_start", (_event, ctx) => {
    if (!autoIndexEnabled(ctx)) return;
    setTimeout(() => {
      try {
        getIndex(ctx.cwd, Date.now(), false);
      } catch {
        /* best-effort cache */
      }
    }, 0);
  });
}
