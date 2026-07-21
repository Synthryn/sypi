/**
 * jardopi-core/tui/diff — the themed split/unified diff view (components tier,
 * T-339).
 *
 * The side-by-side (old|new) and unified diff renderer promoted out of
 * jardopi-tools, with its dependency-free comment/string/keyword highlighter.
 * `diffBody` renders side-by-side at or above `SPLIT_MIN_WIDTH` and unified
 * below — the one `collapseBelow`-style breakpoint owned here now that a second
 * consumer (checkpoint `/review`, T-340) needs the same view. Red/green line
 * colouring plus per-language token highlighting keyed off the target path's
 * extension; every cell truncates to its column so a diff row can never wrap and
 * crash the renderer. jardopi-tools keeps working by importing these symbols
 * back from core (the T-339 import swap).
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";

/**
 * Card width at or above which the edit/write diff renders side-by-side (old on
 * the left, new on the right); below it, the diff falls back to a single unified
 * column. A layout threshold, invariant across profiles — kept a `const` per the
 * §6 config tiers (promote to a profile/global field only if it ever needs to
 * vary work-vs-personal, which a column-fit threshold does not).
 */
export const SPLIT_MIN_WIDTH = 100;

/** One parsed diff line: its change kind, line-number field, and code text. */
export interface DiffLine {
  kind: "add" | "del" | "ctx";
  num: string;
  code: string;
}

/** The base (line-level) colour a diff kind paints its non-token spans with. */
const DIFF_BASE: Record<DiffLine["kind"], ThemeColor> = {
  add: "toolDiffAdded", // green
  del: "toolDiffRemoved", // red
  ctx: "toolDiffContext", // dim
};

/** The gutter sign shown ahead of each diff line. */
const DIFF_SIGN: Record<DiffLine["kind"], string> = { add: "+", del: "-", ctx: " " };

/**
 * Parse one `generateDiffString` line: `+<num> <code>` / `-<num> <code>` /
 * ` <num> <code>`. The leading char is the change sign, then a right-aligned
 * line-number field, one separator space, then the code (with its own indent).
 */
export function parseDiffLine(raw: string): DiffLine {
  const sign = raw.charAt(0) || " ";
  const rest = raw.slice(1);
  const m = /^(\s*\d*) ?(.*)$/.exec(rest);
  const num = m?.[1] ?? "";
  const code = m?.[2] ?? rest;
  const kind = sign === "+" ? "add" : sign === "-" ? "del" : "ctx";
  return { kind, num, code };
}

// ── minimal, dependency-free token highlighter ───────────────────────────────

export type SpanKind = "comment" | "string" | "keyword" | "plain";
export interface Span {
  text: string;
  kind: SpanKind;
}

/** Per-language lexical shape the tokenizer needs — comments, quotes, keywords. */
export interface LangSpec {
  line: string | undefined;
  block: readonly [string, string] | undefined;
  quotes: string;
  keywords: ReadonlySet<string>;
}

const KW = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

const C_FAMILY = { line: "//", block: ["/*", "*/"] as const, quotes: "\"'`" };

/** Common languages → lexical spec. Absent extensions fall through to no highlighting. */
const LANGS: Record<string, LangSpec> = {
  js: {
    ...C_FAMILY,
    keywords: KW(
      "const let var function return if else for while do switch case break continue new class extends super this import export from default async await yield try catch finally throw typeof instanceof in of void delete null undefined true false static get set readonly interface type enum namespace as implements abstract public private protected",
    ),
  },
  py: {
    line: "#",
    block: undefined,
    quotes: "\"'",
    keywords: KW(
      "def return if elif else for while break continue class import from as pass lambda yield try except finally raise with global nonlocal and or not in is None True False async await del assert",
    ),
  },
  go: {
    ...C_FAMILY,
    keywords: KW(
      "func return if else for range switch case break continue package import var const type struct interface map chan go defer select default nil true false fallthrough goto",
    ),
  },
  rust: {
    line: "//",
    block: ["/*", "*/"] as const,
    quotes: "\"'",
    keywords: KW(
      "fn let mut return if else for while loop match struct enum impl trait pub use mod crate self super as where move ref const static type dyn async await unsafe true false None Some Ok Err",
    ),
  },
  java: {
    line: "//",
    block: ["/*", "*/"] as const,
    quotes: "\"'",
    keywords: KW(
      "public private protected class interface extends implements return if else for while do switch case break continue new this super static final void int long double float boolean char try catch finally throw throws import package null true false abstract enum instanceof",
    ),
  },
  c: {
    line: "//",
    block: ["/*", "*/"] as const,
    quotes: "\"'",
    keywords: KW(
      "int char void return if else for while do switch case break continue struct union enum typedef const static sizeof unsigned signed long short double float goto extern inline volatile register NULL",
    ),
  },
  ruby: {
    line: "#",
    block: undefined,
    quotes: "\"'",
    keywords: KW(
      "def end return if elsif else unless for while until do class module begin rescue ensure raise yield self nil true false and or not then require",
    ),
  },
  sh: {
    line: "#",
    block: undefined,
    quotes: "\"'",
    keywords: KW(
      "if then else elif fi for while do done case esac function return in export local",
    ),
  },
};

/** Map a file extension family to a lexical spec, or undefined when unknown. */
const EXT_LANG: Record<string, string> = {
  ts: "js",
  tsx: "js",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  py: "py",
  go: "go",
  rs: "rust",
  java: "java",
  c: "c",
  h: "c",
  cc: "c",
  cpp: "c",
  hpp: "c",
  rb: "ruby",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
};

/** Resolve a display target (path) to a highlighter spec, or undefined. */
export function langFromPath(path: string): LangSpec | undefined {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return undefined;
  const ext = path.slice(dot + 1).toLowerCase();
  const lang = EXT_LANG[ext];
  return lang === undefined ? undefined : LANGS[lang];
}

const isIdentStart = (c: string): boolean => /[A-Za-z_$]/.test(c);
const isIdentPart = (c: string): boolean => /[A-Za-z0-9_$]/.test(c);

/**
 * Split a code line into comment / string / keyword / plain spans. Single pass,
 * line-oriented (diffs are already line-split): line + single-line block
 * comments, escape-aware strings, and word-boundary keywords. No multi-line
 * block state — deliberately minimal.
 */
export function tokenize(code: string, spec: LangSpec): Span[] {
  const spans: Span[] = [];
  let plainStart = 0;
  let i = 0;
  const flushPlain = (end: number): void => {
    if (end > plainStart) spans.push({ text: code.slice(plainStart, end), kind: "plain" });
  };
  while (i < code.length) {
    if (spec.line !== undefined && code.startsWith(spec.line, i)) {
      flushPlain(i);
      spans.push({ text: code.slice(i), kind: "comment" });
      plainStart = code.length;
      break;
    }
    if (spec.block !== undefined && code.startsWith(spec.block[0], i)) {
      flushPlain(i);
      const close = code.indexOf(spec.block[1], i + spec.block[0].length);
      const end = close === -1 ? code.length : close + spec.block[1].length;
      spans.push({ text: code.slice(i, end), kind: "comment" });
      plainStart = end;
      i = end;
      continue;
    }
    const ch = code[i] ?? "";
    if (spec.quotes.includes(ch)) {
      flushPlain(i);
      let j = i + 1;
      while (j < code.length) {
        const c = code[j] ?? "";
        if (c === "\\") {
          j += 2;
          continue;
        }
        j++;
        if (c === ch) break;
      }
      spans.push({ text: code.slice(i, j), kind: "string" });
      plainStart = j;
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < code.length && isIdentPart(code[j] ?? "")) j++;
      const word = code.slice(i, j);
      if (spec.keywords.has(word)) {
        flushPlain(i);
        spans.push({ text: word, kind: "keyword" });
        plainStart = j;
      }
      i = j;
      continue;
    }
    i++;
  }
  flushPlain(code.length);
  return spans;
}

/** A syntax span kind → its theme colour token. */
const SPAN_COLOR: Record<Exclude<SpanKind, "plain">, ThemeColor> = {
  comment: "syntaxComment",
  string: "syntaxString",
  keyword: "syntaxKeyword",
};

/**
 * Paint one code string: syntax tokens get their own colour, everything else the
 * line's base colour. Spans are coloured independently and concatenated — never
 * nested — so a token's colour reset can't strip the surrounding line colour.
 */
function paintCode(code: string, spec: LangSpec | undefined, base: ThemeColor, fg: Fg): string {
  if (spec === undefined) return fg(base, code);
  let out = "";
  for (const sp of tokenize(code, spec)) {
    out += sp.kind === "plain" ? fg(base, sp.text) : fg(SPAN_COLOR[sp.kind], sp.text);
  }
  return out;
}

/** One diff line as `<sign><num> <highlighted code>`, sign/num carrying the kind's colour. */
function diffLineText(p: DiffLine, spec: LangSpec | undefined, fg: Fg): string {
  const base = DIFF_BASE[p.kind];
  const sign = fg(base, DIFF_SIGN[p.kind]);
  const num = p.num === "" ? "" : fg("dim", p.num);
  return `${sign}${num} ${paintCode(p.code, spec, base, fg)}`;
}

/** Fit one split-view cell to exactly `colW` columns (ANSI/wide-char aware). */
function splitCell(
  p: DiffLine | undefined,
  spec: LangSpec | undefined,
  colW: number,
  fg: Fg,
): string {
  if (p === undefined) return " ".repeat(colW);
  const shown = truncateToWidth(diffLineText(p, spec, fg), colW, "…");
  return shown + " ".repeat(Math.max(0, colW - visibleWidth(shown)));
}

/** Pair consecutive removals with additions; context lines flush and show on both sides. */
function splitRows(
  lines: readonly DiffLine[],
): { left: DiffLine | undefined; right: DiffLine | undefined }[] {
  const rows: { left: DiffLine | undefined; right: DiffLine | undefined }[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = (): void => {
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k], right: adds[k] });
    dels = [];
    adds = [];
  };
  for (const p of lines) {
    if (p.kind === "del") dels.push(p);
    else if (p.kind === "add") adds.push(p);
    else {
      flush();
      rows.push({ left: p, right: p });
    }
  }
  flush();
  return rows;
}

/**
 * The themed diff body for an edit/write result: side-by-side split at or above
 * `SPLIT_MIN_WIDTH`, unified below. Red/green line colouring plus a dependency-
 * free comment/string/keyword highlighter keyed off the target's extension.
 */
export function diffBody(diff: string, target: string, width: number, fg: Fg): string[] {
  const spec = langFromPath(target);
  const lines = diff.replace(/\s+$/, "").split("\n").map(parseDiffLine);
  if (width >= SPLIT_MIN_WIDTH) {
    const inner = Math.max(1, width - 4);
    const colW = Math.max(1, Math.floor((inner - 3) / 2));
    const sep = fg("dim", " │ ");
    return splitRows(lines).map(
      (r) => `${splitCell(r.left, spec, colW, fg)}${sep}${splitCell(r.right, spec, colW, fg)}`,
    );
  }
  return lines.map((p) => diffLineText(p, spec, fg));
}
