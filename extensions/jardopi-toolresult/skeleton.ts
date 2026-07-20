/**
 * jardopi-toolresult/skeleton — the file-skeleton transform (T-214).
 *
 * A `read` of a large TS/JS file is mostly body the model does not need yet: it
 * needs the SHAPE (what is defined, where) so it can then read the one span that
 * matters. This transform rewrites such a read to its outline — the import lines
 * plus every top-level and member signature with its `Lstart-Lend` range — and a
 * one-line "read a range for the body" hint. It is lossy, so the hook stashes the
 * full original; `unfold` restores it verbatim.
 *
 * The outline is a dependency-free heuristic (comment/string strip → brace-span →
 * signature matchers), the same shape jardopi-codegraph's indexer proved out. L1
 * forbids importing that extension and there is no vendored tree-sitter grammar to
 * reuse (ast-edit shells to `sg`, codegraph is regex), and L7 forbids adding a
 * parser dependency — so the minimal necessary subset is replicated here. Non-TS/JS
 * reads (and reads with no resolvable path) fall through untouched to the generic
 * oversized-dump fallback.
 */
import type { Transform, TransformResult, TransformState } from "./registry.ts";

/** A read is outlined only above this many lines — smaller files are cheap whole. */
const SKELETON_MIN_LINES = 200;

/** Extensions whose signatures the heuristic matchers understand. */
const TS_JS_EXT = /\.(?:[cm]?[jt]sx?)$/i;

/** Signature length cap so one very long declaration can't bloat the outline. */
const SIG_CAP = 200;

type SymbolKind = "import" | "interface" | "type" | "enum" | "class" | "function" | "method";

interface OutlineDef {
  readonly kind: SymbolKind;
  /** 1-based start line, in the read result's own coordinates. */
  readonly line: number;
  /** 1-based inclusive end line (best-effort brace match). */
  readonly endLine: number;
  readonly signature: string;
}

/**
 * Strip comment bodies and string/template *contents* so braces and def keywords
 * counted downstream are real code, never text inside a `"…"` / `` `…` `` / `//`.
 * Ported minimal from codegraph's `stripCode` (L1: cannot import it).
 */
function stripCode(lines: readonly string[]): string[] {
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

const IMPORT_RE = /^\s*(?:import\b|export\b[^=]*\bfrom\b|export\s*\{)/;

const DEF_MATCHERS: ReadonlyArray<{ kind: SymbolKind; re: RegExp; group: number }> = [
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
const METHOD_RE =
  /^\s*(public\s+|private\s+|protected\s+|static\s+|readonly\s+|async\s+|get\s+|set\s+|override\s+|\*\s*)*([A-Za-z_$][\w$]*)\s*(<[^>]*>)?\s*\([^;{]*\)\s*(:[^={]+)?\{/;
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

/** Whether `stripped` opens a definition worth an outline row (not import). */
function defKind(stripped: string): SymbolKind | undefined {
  for (const matcher of DEF_MATCHERS) {
    if (matcher.re.exec(stripped)?.[matcher.group] !== undefined) return matcher.kind;
  }
  if (ARROW_RE.exec(stripped)?.[3] !== undefined || FN_EXPR_RE.exec(stripped)?.[3] !== undefined) {
    return "function";
  }
  const method = METHOD_RE.exec(stripped)?.[2];
  if (method !== undefined && !METHOD_EXCLUDE.has(method)) return "method";
  return undefined;
}

/**
 * Best-effort last line of the declaration opening at `start`. A brace-bearing decl
 * (interface/class/function body/object type) ends where its brace depth balances.
 * A brace-less decl — a multi-line `type Foo = A | B;` or a single-expression arrow
 * — ends at its terminating `;`, so its continuation lines are scanned rather than
 * the statement being assumed single-line (the old rule collapsed it to `start`). A
 * blank line or the start of the next definition bounds the scan, so a `;`-less
 * (ASI) statement ends at the previous line instead of running away to EOF.
 */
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
    if (opened) {
      if (depth <= 0) return i;
      continue;
    }
    // Brace-less: bound the scan at a blank line or a new definition first, so a
    // `;`-less statement ends before the next decl rather than swallowing it.
    if (i > start && (line.trim() === "" || defKind(line) !== undefined)) return i - 1;
    // Otherwise the statement runs to its terminating `;`.
    if (line.includes(";")) return i;
  }
  return stripped.length - 1;
}

/** The outline of a source: import lines + signature rows, in file order. */
export interface Outline {
  readonly imports: readonly string[];
  readonly defs: readonly OutlineDef[];
  readonly total: number;
}

/**
 * Build the outline of `source`. `baseLine` is the file line the source's first
 * line maps to (a read `offset`, else 1), so the emitted `Lstart-Lend` ranges are
 * real file coordinates the model can feed straight back to `read offset=…`.
 */
export function outlineSource(source: string, baseLine: number): Outline {
  const lines = source.split("\n");
  const stripped = stripCode(lines);
  const imports: string[] = [];
  const defs: OutlineDef[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const s = stripped[i] ?? "";
    if (IMPORT_RE.test(s)) {
      imports.push((lines[i] ?? "").trim());
      continue;
    }
    const kind = defKind(s);
    if (kind === undefined) continue;
    const end = spanEnd(stripped, i);
    defs.push({
      kind,
      line: baseLine + i,
      endLine: baseLine + Math.max(i, end),
      signature: (lines[i] ?? "").trim().slice(0, SIG_CAP),
    });
  }
  return { imports, defs, total: lines.length };
}

/** Render an outline to the model-facing skeleton text. */
function renderOutline(path: string, outline: Outline): string {
  const parts: string[] = [];
  if (outline.imports.length > 0) parts.push(outline.imports.join("\n"));
  const rows = outline.defs.map((d) => `  L${d.line}-${d.endLine}  ${d.signature}`);
  const header =
    `${path} — skeleton (${outline.defs.length} signatures from ${outline.total} lines; ` +
    `bodies elided):`;
  parts.push([header, ...rows].join("\n"));
  parts.push(
    "Read a specific range for a body — e.g. `read` with offset/limit at one of the L-ranges above.",
  );
  return parts.join("\n\n");
}

/** The read `path` argument, tolerating the `file_path` alias the renderer accepts. */
function readPath(input: Readonly<Record<string, unknown>>): string | undefined {
  const path = input["path"] ?? input["file_path"];
  return typeof path === "string" && path !== "" ? path : undefined;
}

function isSkeletonizable(state: TransformState): boolean {
  if (state.toolName !== "read") return false;
  const path = readPath(state.input);
  if (path === undefined || !TS_JS_EXT.test(path)) return false;
  // Cheap line-count gate before the (more expensive) split+strip in `run`.
  let newlines = 0;
  for (let i = 0; i < state.text.length; i += 1) {
    if (state.text[i] === "\n") newlines += 1;
  }
  return newlines + 1 > SKELETON_MIN_LINES;
}

/**
 * Large TS/JS `read` → import lines + signature outline with line ranges. Fires
 * only above `SKELETON_MIN_LINES`; yields nothing (defers) when the file has too
 * few definitions to be worth outlining, so a long data/JSON-ish `.ts` isn't
 * mangled into a near-empty skeleton.
 */
export const fileSkeleton: Transform = {
  name: "file-skeleton",
  match: isSkeletonizable,
  run: (state): TransformResult | undefined => {
    const path = readPath(state.input);
    if (path === undefined) return undefined;
    const offset = state.input["offset"];
    const baseLine = typeof offset === "number" && offset > 0 ? offset : 1;
    const outline = outlineSource(state.text, baseLine);
    // Too sparse to be a useful map — leave it for the generic fallback.
    if (outline.defs.length < 3) return undefined;
    const text = renderOutline(path, outline);
    if (text.length >= state.text.length) return undefined;
    return {
      text,
      lossy: true,
      note: `${path} outlined to ${outline.defs.length} signatures (${outline.total} lines)`,
    };
  },
};
