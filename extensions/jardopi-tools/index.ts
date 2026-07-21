/**
 * jardopi-tools — compact, maple-themed rendering for Pi's built-in tools.
 *
 * Overrides read / grep / find / ls / write / edit / bash by re-registering each
 * built-in via `createXToolDefinition(cwd)` with `renderShell:"self"` + a compact
 * `renderResult`. Execute, schema, and prompt metadata are inherited untouched —
 * the model sees identical tools, so this costs ZERO added tokens; only the TUI
 * block changes. This is Pi's officially supported "Overriding Built-in Tools"
 * path (extensions.md §"Overriding Built-in Tools"); a benign one-time warning
 * per override shows in interactive mode. Remove the extension (or run
 * `pi --no-builtin-tools`) to restore native rendering.
 *
 * Layout — an omp-style bordered card per settled call:
 *
 *     ╭─ <glyph> bash  npm test → exit 1 · 0.3s ────────╮
 *     │ AssertionError: expected '…' to contain 'tok/s' │
 *     ╰─ ctrl+o for full output ────────────────────────╯
 *
 * While a call runs, one dim borderless in-flight line (`renderCall`) shows;
 * once the result settles it renders empty and the card takes over, so nothing
 * duplicates. Collapsed budget: header + footer on success, plus one dim-red
 * detail line on failure — never the payload. `ctrl+o` (options.expanded) puts
 * the full diff / output inside the borders; the footer border carries the
 * hint only while collapsed with more to show. The header duration comes from
 * a start stamp on Pi's shared per-row renderer state (`ctx.state`). Colours
 * are maple theme tokens via `theme.fg`, so the cards track whatever theme is
 * active. Glyphs are Nerd Font (nf-fa), the same set the statusline uses.
 * Every line is built to the given width and clamped (core `clampLines`) so a
 * card can never overflow and crash the TUI.
 */
import type { TSchema } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  Theme,
  ThemeColor,
  ToolDefinition,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import { clampLines, truncateToWidth, visibleWidth } from "../../core/index.ts";

// ── palette + glyphs ─────────────────────────────────────────────────────────

const GUTTER = "┊";

type Family = "read" | "edit" | "bash";

/** Tool → visual family (colour group). */
const FAMILY: Record<string, Family> = {
  read: "read",
  grep: "read",
  find: "read",
  ls: "read",
  write: "edit",
  edit: "edit",
  bash: "bash",
};

/** Family → maple theme token that yields its hue (cyan / peach / purple). */
const FAMILY_COLOR: Record<Family, ThemeColor> = {
  read: "mdQuote", // maple cyan
  edit: "syntaxType", // maple peach
  bash: "syntaxKeyword", // maple purple
};

/** Nerd Font (nf-fa) glyph per tool — same font range the statusline uses. */
const ICON: Record<string, string> = {
  read: "", // nf-fa-file-text-o
  grep: "", // nf-fa-search
  find: "", // nf-fa-search
  ls: "", // nf-fa-folder
  write: "", // nf-fa-pencil
  edit: "", // nf-fa-pencil
  bash: "", // nf-fa-terminal
};

/** Longest built-in name, for target alignment. */
const NAME_WIDTH = 5;

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

/** The render-context fields the compact renderer reads (structural — the full
 * ToolRenderContext is not root-exported). `state` is Pi's shared per-row
 * renderer state (tool-execution.ts initializes it to `{}`), used for the
 * duration stamp. */
type RenderCtx = {
  args: unknown;
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
};

// ── card frame + duration ────────────────────────────────────────────

/** Footer hint shown while collapsed with more payload behind `ctrl+o`. */
const HINT = "ctrl+o for full output";

/** `0.3s` under a minute; `1m04s` beyond. */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}

/** The duration slots this renderer stamps on Pi's shared per-row `ctx.state`. */
interface DurationState {
  startedAt?: number;
  durationMs?: number;
}

function asDurationState(state: unknown): DurationState | undefined {
  return typeof state === "object" && state !== null ? (state as DurationState) : undefined;
}

/** Stamp the execution start on the shared renderer state — first call wins. */
export function stampStart(state: unknown, now: number = Date.now()): void {
  const slot = asDurationState(state);
  if (slot !== undefined && slot.startedAt === undefined) slot.startedAt = now;
}

/** Freeze and read the call duration once settled; undefined if never stamped. */
export function readDurationMs(state: unknown, now: number = Date.now()): number | undefined {
  const slot = asDurationState(state);
  if (slot === undefined) return undefined;
  if (slot.durationMs === undefined && slot.startedAt !== undefined) {
    slot.durationMs = Math.max(0, now - slot.startedAt);
  }
  return slot.durationMs;
}

/**
 * omp-style rounded card. `header` and `body` arrive pre-coloured; borders and
 * the optional footer `hint` render dim. Every line is built to exactly
 * `width` columns — the hint drops and the header truncates when width runs
 * out — so a border can never wrap.
 */
export function frameCard(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  fg: Fg,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [`${fg("dim", "╭─ ")}${shownHeader} ${fg("dim", `${"─".repeat(topFill)}╮`)}`];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", "│ ")}${shown}${pad}${fg("dim", " │")}`);
  }
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    lines.push(fg("dim", `╰─ ${hint} ${"─".repeat(width - 5 - visibleWidth(hint))}╯`));
  } else {
    lines.push(fg("dim", `╰${"─".repeat(Math.max(0, width - 2))}╯`));
  }
  return lines;
}

// ── pure helpers (exported for tests) ────────────────────────────────────────

/** First text block of a tool result, or "". */
export function resultText(result: AgentToolResult<unknown>): string {
  for (const block of result.content) {
    if (block.type === "text") return block.text;
  }
  return "";
}

const HOME = homedir();

/** Collapse `$HOME` → `~`; leave everything else. */
function shortPath(path: string): string {
  if (path === HOME) return "~";
  return path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path;
}

/** Read one string field off unknown tool args. */
function strField(args: unknown, key: string): string | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  // Safe narrowing after the object guard; not `any`.
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The concrete target shown after the tool name (path / command / pattern). */
export function describeTarget(name: string, args: unknown): string {
  if (name === "bash") return (strField(args, "command") ?? "").replace(/\s+/g, " ").trim();
  if (name === "grep" || name === "find") {
    const pattern = strField(args, "pattern") ?? "";
    const path = strField(args, "path");
    return path !== undefined && path !== "" ? `${pattern} · ${shortPath(path)}` : pattern;
  }
  const path = strField(args, "path");
  return path !== undefined ? shortPath(path) : "";
}

/** Count added / removed lines in an edit diff. */
function diffCounts(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** Leading summary line of a condensed grep result — a content contract with
 * jardopi-toolresult's `searchCondense` (L1 bars importing it): an oversized
 * grep result is rewritten to "N matches across M files:" before render, so
 * the card recovers its counts from that line once the raw `path:line:` lines
 * are gone. Keep in lockstep with searchCondense's format. */
const CONDENSED_GREP = /^(\d+) matches across (\d+) files?:/;

/** Grep result → { matches, files } parsed from `path:line:` output, or from
 * the condenser's summary line when the raw matches were rewritten away. */
function grepCounts(text: string): { matches: number; files: number } {
  if (text.trim().startsWith("No matches")) return { matches: 0, files: 0 };
  const condensed = CONDENSED_GREP.exec(text.trimStart());
  const matchCount = condensed?.[1];
  const fileCount = condensed?.[2];
  if (matchCount !== undefined && fileCount !== undefined) {
    return { matches: Number(matchCount), files: Number(fileCount) };
  }
  const files = new Set<string>();
  let matches = 0;
  for (const line of text.split("\n")) {
    const hit = /^(.+?):\d+:/.exec(line);
    if (hit?.[1] !== undefined) {
      matches++;
      files.add(hit[1]);
    }
  }
  return { matches, files: files.size };
}

function nonEmptyLines(text: string): number {
  return text.trim() === ""
    ? 0
    : text
        .trim()
        .split("\n")
        .filter((l) => l.trim() !== "").length;
}

/** Coloured result summary: `→ <summary>` with a semantic colour. */
export function summarize(
  name: string,
  text: string,
  diff: string | undefined,
  isError: boolean,
  fg: Fg,
): string {
  if (isError) {
    if (name === "bash") {
      const code = /exit code:\s*(\d+)/.exec(text)?.[1];
      return fg("error", code !== undefined ? `exit ${code}` : "failed");
    }
    return fg("error", text.split("\n")[0]?.trim() || "error");
  }
  switch (name) {
    case "read": {
      const n = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
      return fg("success", `${n} lines`);
    }
    case "write": {
      const bytes = /wrote (\d+) bytes/i.exec(text)?.[1];
      return fg("success", bytes !== undefined ? `${bytes} b` : "written");
    }
    case "edit": {
      if (diff === undefined || diff.trim() === "") return fg("success", "applied");
      const { added, removed } = diffCounts(diff);
      return `${fg("success", `+${added}`)} ${fg("error", `−${removed}`)}`;
    }
    case "bash":
      return fg("success", "done");
    case "grep": {
      const { matches, files } = grepCounts(text);
      return fg(
        "success",
        `${matches} ${matches === 1 ? "match" : "matches"} · ${files} ${files === 1 ? "file" : "files"}`,
      );
    }
    case "find": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "file" : "files"}`);
    }
    case "ls": {
      const n = nonEmptyLines(text);
      return fg("success", `${n} ${n === 1 ? "entry" : "entries"}`);
    }
    default:
      return fg("success", "done");
  }
}

// ── themed diff renderer (split / unified + token highlighter) ────────────────

/**
 * Card width at or above which the edit/write diff renders side-by-side (old on
 * the left, new on the right); below it, the diff falls back to a single unified
 * column. A layout threshold, invariant across profiles — kept a `const` per the
 * §6 config tiers (promote to a profile/global field only if it ever needs to
 * vary work-vs-personal, which a column-fit threshold does not).
 */
export const SPLIT_MIN_WIDTH = 100;

/** One parsed diff line: its change kind, line-number field, and code text. */
interface DiffLine {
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

type SpanKind = "comment" | "string" | "keyword" | "plain";
interface Span {
  text: string;
  kind: SpanKind;
}

/** Per-language lexical shape the tokenizer needs — comments, quotes, keywords. */
interface LangSpec {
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

/** Expanded (`ctrl+o`) body lines — the full payload, framed by the card. */
function expandedLines(
  name: string,
  text: string,
  diff: string | undefined,
  target: string,
  width: number,
  fg: Fg,
): string[] {
  if (name === "bash") {
    const out = [fg("dim", `$ ${target}`)];
    if (text.trim() !== "") {
      for (const line of text.replace(/\s+$/, "").split("\n")) out.push(fg("toolOutput", line));
    }
    return out;
  }
  if ((name === "edit" || name === "write") && diff !== undefined && diff.trim() !== "") {
    return diffBody(diff, target, width, fg);
  }
  if (text.trim() === "") return [];
  return text
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => fg("toolOutput", line));
}

export interface CardInput {
  text: string;
  diff: string | undefined;
  target: string;
  isError: boolean;
  expanded: boolean;
  durationMs: number | undefined;
}

/** The bordered omp-style card for one settled tool call. */
export function renderCard(name: string, input: CardInput, width: number, fg: Fg): string[] {
  const family = FAMILY[name] ?? "read";
  const glyph = ICON[name] ?? "";
  const mark = input.isError ? fg("error", "") : fg("success", "");
  const label = fg(FAMILY_COLOR[family], `${glyph} ${name.padEnd(NAME_WIDTH)}`);
  const target = input.target === "" ? "" : `${fg("dim", input.target)} `;
  const summary = summarize(name, input.text, input.diff, input.isError, fg);
  const duration =
    input.durationMs === undefined ? "" : ` ${fg("dim", `· ${formatDuration(input.durationMs)}`)}`;
  const header = `${label} ${mark} ${target}${fg("dim", "→")} ${summary}${duration}`;
  const full = expandedLines(name, input.text, input.diff, input.target, width, fg);
  const collapsed: string[] = [];
  if (input.isError) {
    const detail = input.text.split("\n").find((l) => l.trim() !== "");
    if (detail !== undefined) collapsed.push(fg("error", detail.trim()));
  }
  const more = full.length > (input.isError ? 1 : collapsed.length);
  return frameCard(
    header,
    input.expanded ? full : collapsed,
    !input.expanded && more ? HINT : undefined,
    width,
    fg,
  );
}

/** In-flight mark — nf-fa-circle-o, the same glyph the subagents widget uses. */
const RUNNING = "";

/** The single dim in-flight line shown while a call has no settled result. */
export function renderCallLine(name: string, target: string, fg: Fg): string {
  const family = FAMILY[name] ?? "read";
  const glyph = ICON[name] ?? "";
  const label = fg(FAMILY_COLOR[family], `${glyph} ${name.padEnd(NAME_WIDTH)}`);
  const targetPart = target === "" ? "" : `${fg("dim", target)} `;
  return `${fg("dim", GUTTER)} ${fg("dim", RUNNING)} ${label} ${targetPart}${fg("dim", "→ …")}`;
}

// ── component + registration ─────────────────────────────────────────────────

/** Wrap a width→lines builder in a width-clamped, cached component. */
function linesComponent(build: (width: number) => string[]): Component {
  let cache: { width: number; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      if (cache === undefined || cache.width !== width) {
        cache = { width, lines: clampLines(build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
}

/** Pull the display diff off an edit/write result, if present. */
function resultDiff(result: AgentToolResult<unknown>): string | undefined {
  const details = result.details;
  if (typeof details !== "object" || details === null) return undefined;
  const diff = (details as Record<string, unknown>)["diff"];
  return typeof diff === "string" ? diff : undefined;
}

/**
 * Built-ins that another jardopi extension already overrides — Pi refuses two
 * registrations of the same name, so jardopi-tools must not touch these.
 * jardopi-hashline owns `edit`.
 *
 * Static on purpose: `getAllTools()` would detect this dynamically, but it is an
 * action method that throws ("Extension runtime not initialized") if called
 * during extension loading — which is exactly when registration runs.
 */
export const SKIP: ReadonlySet<string> = new Set(["edit"]);

/** Re-register one built-in with the compact renderer, inheriting everything else. */
function override<P extends TSchema, D>(pi: ExtensionAPI, def: ToolDefinition<P, D>): void {
  const name = def.name;
  if (SKIP.has(name)) return; // another extension already owns this built-in
  pi.registerTool<P, D>({
    ...def,
    renderShell: "self",
    // In-flight: one dim line. Settled: empty — the result card owns the row.
    // `args: unknown`: the def's typebox `Static` and pi-ai's nested-typebox
    // `StaticType` are distinct generic identities — structural `unknown` is the
    // same dodge RenderCtx uses (describeTarget narrows internally).
    renderCall: (args: unknown, theme: Theme, context: RenderCtx): Component => {
      const fg: Fg = (color, text) => theme.fg(color, text);
      // First execution render stamps the start time on the shared row state.
      if (context.isPartial && context.executionStarted) stampStart(context.state);
      if (!context.isPartial) return linesComponent(() => []);
      return linesComponent(() => [renderCallLine(name, describeTarget(name, args), fg)]);
    },
    renderResult: (
      result: AgentToolResult<D>,
      options: ToolRenderResultOptions,
      theme: Theme,
      context: RenderCtx,
    ): Component => {
      // Streaming/partial results stay collapsed behind the in-flight line.
      if (options.isPartial) return linesComponent(() => []);
      const fg: Fg = (color, text) => theme.fg(color, text);
      const input: CardInput = {
        text: resultText(result),
        diff: resultDiff(result),
        target: describeTarget(name, context.args),
        isError: context.isError,
        expanded: options.expanded,
        durationMs: readDurationMs(context.state),
      };
      return linesComponent((width) => renderCard(name, input, width, fg));
    },
  });
}

export default function jardopiTools(pi: ExtensionAPI): void {
  const cwd = process.cwd();
  override(pi, createReadToolDefinition(cwd));
  override(pi, createGrepToolDefinition(cwd));
  override(pi, createFindToolDefinition(cwd));
  override(pi, createLsToolDefinition(cwd));
  override(pi, createWriteToolDefinition(cwd));
  override(pi, createEditToolDefinition(cwd));
  override(pi, createBashToolDefinition(cwd));
}
