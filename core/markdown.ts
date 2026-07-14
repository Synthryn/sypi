/**
 * jardopi-core/markdown — compact markdown → terminal-lines renderer (T-054).
 *
 * Hand-rolled (L7: zero deps) and scoped to the common blocks: headings,
 * bold/italic, inline + fenced code, lists (nested), blockquotes, tables,
 * links, and horizontal rules. Anything else renders as a plain paragraph.
 * Painting goes through the `MdStyle` slice of Pi's `Theme` — theme tokens
 * only, never hardcoded colors — so output follows the active theme (T-034
 * maple included). `renderMarkdown` never throws: any parse/render failure
 * falls back to hard-wrapped plain text.
 */

/** Theme tokens the markdown renderer paints with (a subset of Pi's ThemeColor). */
export type MdColor =
  | "text"
  | "dim"
  | "muted"
  | "border"
  | "mdHeading"
  | "mdLink"
  | "mdLinkUrl"
  | "mdCode"
  | "mdCodeBlock"
  | "mdCodeBlockBorder"
  | "mdQuote"
  | "mdQuoteBorder"
  | "mdHr"
  | "mdListBullet";

/**
 * The slice of Pi's `Theme` the renderer needs. Pi's real `Theme` satisfies
 * this structurally (its `fg` accepts every `MdColor`), and tests fake it.
 */
export interface MdStyle {
  fg(color: MdColor, text: string): string;
  bold(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
}

/** One styled run of inline text. */
export interface MdSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** Link target when this span is part of a `[text](url)` link. */
  href?: string;
  /** Paint with this token instead of the contextual color (e.g. URL suffixes). */
  color?: MdColor;
}

export interface MdListItem {
  spans: MdSpan[];
  /** Nested blocks under this item (deeper lists). */
  children: MdBlock[];
}

export type MdBlock =
  | { kind: "heading"; level: number; spans: MdSpan[] }
  | { kind: "paragraph"; spans: MdSpan[] }
  | { kind: "code"; lang: string; lines: string[] }
  | { kind: "quote"; children: MdBlock[] }
  | { kind: "list"; ordered: boolean; start: number; items: MdListItem[] }
  | { kind: "table"; header: MdSpan[][]; rows: MdSpan[][][] }
  | { kind: "hr" };

// ── inline parsing ───────────────────────────────────────────────────────────

interface InlineFlags {
  bold: boolean;
  italic: boolean;
  href: string | undefined;
}

const PUNCT_RE = /[!-/:-@[-`{-~]/;

function makeSpan(text: string, flags: InlineFlags, code = false): MdSpan {
  const span: MdSpan = { text };
  if (flags.bold) span.bold = true;
  if (flags.italic) span.italic = true;
  if (code) span.code = true;
  if (flags.href !== undefined) span.href = flags.href;
  return span;
}

/** True when `delim` at `i` may open emphasis (next char non-space; `_` needs a word boundary). */
function canOpen(text: string, i: number, delim: string): boolean {
  const next = text[i + delim.length];
  if (next === undefined || /\s/.test(next)) return false;
  if (delim.startsWith("_")) {
    const prev = text[i - 1];
    if (prev !== undefined && /[0-9A-Za-z]/.test(prev)) return false;
  }
  return true;
}

/** Index of a valid emphasis closer for `delim` at/after `from`, or -1. */
function findClose(text: string, from: number, delim: string): number {
  let idx = text.indexOf(delim, from);
  while (idx !== -1) {
    const prev = text[idx - 1];
    if (prev !== undefined && !/\s/.test(prev)) {
      if (delim.startsWith("_")) {
        const after = text[idx + delim.length];
        if (after === undefined || !/[0-9A-Za-z]/.test(after)) return idx;
      } else {
        return idx;
      }
    }
    idx = text.indexOf(delim, idx + 1);
  }
  return -1;
}

/** Match `[label](url …)` at `from` (the `[`). Returns undefined when malformed. */
function matchLink(
  text: string,
  from: number,
): { label: string; href: string; end: number } | undefined {
  let depth = 0;
  let close = -1;
  for (let j = from; j < text.length; j += 1) {
    const c = text[j];
    if (c === "\\") {
      j += 1;
    } else if (c === "[") {
      depth += 1;
    } else if (c === "]") {
      depth -= 1;
      if (depth === 0) {
        close = j;
        break;
      }
    }
  }
  if (close === -1 || text[close + 1] !== "(") return undefined;
  const parenEnd = text.indexOf(")", close + 2);
  if (parenEnd === -1) return undefined;
  const target = text.slice(close + 2, parenEnd).trim();
  return {
    label: text.slice(from + 1, close),
    href: target.split(/\s+/)[0] ?? "",
    end: parenEnd + 1,
  };
}

const EMPHASIS_DELIMS = ["**", "__", "*", "_"];

function scanInline(text: string, flags: InlineFlags, out: MdSpan[]): void {
  let buf = "";
  const flush = (): void => {
    if (buf !== "") {
      out.push(makeSpan(buf, flags));
      buf = "";
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    // backslash-escaped punctuation → literal
    if (ch === "\\" && i + 1 < text.length && PUNCT_RE.test(text[i + 1] ?? "")) {
      buf += text[i + 1] ?? "";
      i += 2;
      continue;
    }
    // code span: `code` (any backtick-run length, matching closer required)
    if (ch === "`") {
      let n = 1;
      while (text[i + n] === "`") n += 1;
      const run = "`".repeat(n);
      const close = text.indexOf(run, i + n);
      if (close !== -1) {
        flush();
        let code = text.slice(i + n, close);
        if (code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "")
          code = code.slice(1, -1);
        out.push(makeSpan(code, flags, true));
        i = close + n;
        continue;
      }
      buf += run;
      i += n;
      continue;
    }
    // link: [text](url) — no nested links
    if (ch === "[" && flags.href === undefined) {
      const link = matchLink(text, i);
      if (link !== undefined) {
        flush();
        scanInline(link.label, { ...flags, href: link.href }, out);
        i = link.end;
        continue;
      }
    }
    // emphasis: ** __ * _
    const delim = EMPHASIS_DELIMS.find((d) => text.startsWith(d, i));
    if (delim !== undefined && canOpen(text, i, delim)) {
      const close = findClose(text, i + delim.length, delim);
      if (close > i + delim.length - 1 && close !== -1) {
        flush();
        const inner: InlineFlags = { ...flags };
        if (delim.length === 2) inner.bold = true;
        else inner.italic = true;
        scanInline(text.slice(i + delim.length, close), inner, out);
        i = close + delim.length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
}

function sameFlags(a: MdSpan, b: MdSpan): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.code === b.code &&
    a.href === b.href &&
    a.color === b.color
  );
}

/** Parse one line/segment of inline markdown into styled spans. */
export function parseInline(text: string): MdSpan[] {
  const raw: MdSpan[] = [];
  scanInline(text, { bold: false, italic: false, href: undefined }, raw);
  const merged: MdSpan[] = [];
  for (const span of raw) {
    const last = merged.at(-1);
    if (last !== undefined && sameFlags(last, span)) last.text += span.text;
    else merged.push(span);
  }
  return merged;
}

/** Plain (unstyled) text of spans. */
export function plainText(spans: readonly MdSpan[]): string {
  return spans.map((span) => span.text).join("");
}

/** Append a ` (url)` suffix span after each link run whose label isn't the URL itself. */
export function withLinkUrls(spans: readonly MdSpan[]): MdSpan[] {
  const out: MdSpan[] = [];
  let i = 0;
  while (i < spans.length) {
    const span = spans[i];
    if (span === undefined) break;
    if (span.href === undefined) {
      out.push(span);
      i += 1;
      continue;
    }
    const href = span.href;
    let label = "";
    while (i < spans.length) {
      const linked = spans[i];
      if (linked === undefined || linked.href !== href) break;
      label += linked.text;
      out.push(linked);
      i += 1;
    }
    if (label.trim() !== href && href !== "") out.push({ text: ` (${href})`, color: "mdLinkUrl" });
  }
  return out;
}

// ── block parsing ────────────────────────────────────────────────────────────

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*)$/;
const HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^ {0,3}>\s?(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

function isTableStart(lines: readonly string[], i: number): boolean {
  const line = lines[i] ?? "";
  if (!line.includes("|") || isTableSeparator(line)) return false;
  return isTableSeparator(lines[i + 1] ?? "");
}

function isBlockStart(lines: readonly string[], i: number): boolean {
  const line = lines[i] ?? "";
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    LIST_RE.test(line) ||
    isTableStart(lines, i)
  );
}

interface ListParse {
  block: Extract<MdBlock, { kind: "list" }>;
  next: number;
}

function parseList(lines: readonly string[], start: number, baseIndent: number): ListParse {
  interface RawItem {
    text: string[];
    children: MdBlock[];
  }
  const items: RawItem[] = [];
  let ordered = false;
  let startNumber = 1;
  let i = start;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      // A blank line ends the list unless the next line is another item.
      const peek = LIST_RE.exec(lines[i + 1] ?? "");
      if (peek !== null && (peek[1] ?? "").length >= baseIndent) {
        i += 1;
        continue;
      }
      break;
    }
    const match = LIST_RE.exec(line);
    if (match !== null) {
      const indent = (match[1] ?? "").length;
      if (indent < baseIndent) break;
      if (indent >= baseIndent + 2 && items.length > 0) {
        const nested = parseList(lines, i, indent);
        const last = items[items.length - 1];
        if (last !== undefined) last.children.push(nested.block);
        i = nested.next;
        continue;
      }
      const marker = match[2] ?? "-";
      if (items.length === 0) {
        ordered = /^\d/.test(marker);
        if (ordered) startNumber = Number.parseInt(marker, 10) || 1;
      }
      items.push({ text: [match[3] ?? ""], children: [] });
      i += 1;
      continue;
    }
    // Indented continuation line of the current item.
    const leading = line.length - line.trimStart().length;
    const last = items[items.length - 1];
    if (leading >= baseIndent + 2 && last !== undefined) {
      last.text.push(line.trim());
      i += 1;
      continue;
    }
    break;
  }
  return {
    block: {
      kind: "list",
      ordered,
      start: startNumber,
      items: items.map((item) => ({
        spans: parseInline(item.text.join(" ")),
        children: item.children,
      })),
    },
    next: i,
  };
}

function parseTable(
  lines: readonly string[],
  i: number,
): { block: Extract<MdBlock, { kind: "table" }>; next: number } {
  const header = splitRow(lines[i] ?? "").map(parseInline);
  const rows: MdSpan[][][] = [];
  let next = i + 2; // skip the separator row
  while (next < lines.length) {
    const line = lines[next] ?? "";
    if (line.trim() === "" || !line.includes("|")) break;
    const cells = splitRow(line).map(parseInline);
    while (cells.length < header.length) cells.push([]);
    rows.push(cells.slice(0, header.length));
    next += 1;
  }
  return { block: { kind: "table", header, rows }, next };
}

/** Parse markdown into blocks. Scoped to the common blocks; never reads disk. */
export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence !== null) {
      const marker = fence[1] ?? "```";
      const body: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i] ?? "";
        const close = FENCE_CLOSE_RE.exec(current);
        if (
          close !== null &&
          (close[1] ?? "").startsWith(marker.slice(0, 1)) &&
          (close[1] ?? "").length >= marker.length
        ) {
          i += 1;
          break;
        }
        body.push(current);
        i += 1;
      }
      blocks.push({ kind: "code", lang: fence[2] ?? "", lines: body });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      blocks.push({
        kind: "heading",
        level: (heading[1] ?? "#").length,
        spans: parseInline((heading[2] ?? "").trim()),
      });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const quoted = QUOTE_RE.exec(lines[i] ?? "");
        if (quoted === null) break;
        inner.push(quoted[1] ?? "");
        i += 1;
      }
      blocks.push({ kind: "quote", children: parseMarkdown(inner.join("\n")) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const table = parseTable(lines, i);
      blocks.push(table.block);
      i = table.next;
      continue;
    }

    const list = LIST_RE.exec(line);
    if (list !== null) {
      const parsed = parseList(lines, i, (list[1] ?? "").length);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i += 1;
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.trim() === "" || isBlockStart(lines, i)) break;
      paragraph.push(current.trim());
      i += 1;
    }
    blocks.push({ kind: "paragraph", spans: parseInline(paragraph.join(" ")) });
  }
  return blocks;
}

// ── wrapping & painting ──────────────────────────────────────────────────────

function hardSlice(text: string, width: number): string[] {
  const w = Math.max(1, width);
  if (text.length <= w) return [text];
  const out: string[] = [];
  for (let j = 0; j < text.length; j += w) out.push(text.slice(j, j + w));
  return out;
}

/** Word-wrap spans to `width` columns (plain-length based), preserving styles. */
export function wrapSpans(spans: readonly MdSpan[], width: number): MdSpan[][] {
  const w = Math.max(1, width);
  const lines: MdSpan[][] = [];
  let line: MdSpan[] = [];
  let len = 0;
  const push = (span: MdSpan, text: string): void => {
    const last = line.at(-1);
    if (last !== undefined && sameFlags(last, span)) last.text += text;
    else line.push({ ...span, text });
  };
  const newline = (): void => {
    lines.push(line);
    line = [];
    len = 0;
  };
  for (const span of spans) {
    for (const token of span.text.split(/(\s+)/)) {
      if (token === "") continue;
      if (token.trim() === "") {
        if (len === 0 || len + 1 > w) continue;
        push(span, " ");
        len += 1;
        continue;
      }
      let word = token;
      while (word.length > 0) {
        if (len > 0 && len + word.length > w) newline();
        const room = w - len;
        const piece = word.length <= room ? word : word.slice(0, Math.max(1, room));
        push(span, piece);
        len += piece.length;
        word = word.slice(piece.length);
        if (word.length > 0) newline();
      }
    }
  }
  if (line.length > 0 || lines.length === 0) lines.push(line);
  return lines.map((spansLine) => {
    const last = spansLine.at(-1);
    if (last !== undefined) {
      last.text = last.text.trimEnd();
      if (last.text === "") spansLine.pop();
    }
    return spansLine;
  });
}

function paintSpan(span: MdSpan, style: MdStyle, base: MdColor): string {
  const color: MdColor =
    span.color ?? (span.code === true ? "mdCode" : span.href !== undefined ? "mdLink" : base);
  let out = style.fg(color, span.text);
  if (span.href !== undefined && span.color === undefined) out = style.underline(out);
  if (span.bold === true) out = style.bold(out);
  if (span.italic === true) out = style.italic(out);
  return out;
}

/** Paint one wrapped line of spans with theme tokens. */
export function paintSpans(spans: readonly MdSpan[], style: MdStyle, base: MdColor): string {
  return spans.map((span) => paintSpan(span, style, base)).join("");
}

function plainLen(spans: readonly MdSpan[]): number {
  return spans.reduce((sum, span) => sum + span.text.length, 0);
}

function truncateSpans(spans: readonly MdSpan[], max: number): MdSpan[] {
  if (plainLen(spans) <= max) return spans.map((span) => ({ ...span }));
  const out: MdSpan[] = [];
  let len = 0;
  for (const span of spans) {
    const room = max - 1 - len;
    if (room <= 0) break;
    const piece = span.text.slice(0, room);
    out.push({ ...span, text: piece });
    len += piece.length;
    if (piece.length < span.text.length) break;
  }
  out.push({ text: "…" });
  return out;
}

function wrapPlain(text: string, width: number): string[] {
  return wrapSpans([{ text }], width).map((line) => plainText(line));
}

// ── block rendering ──────────────────────────────────────────────────────────

function renderListBlock(
  block: Extract<MdBlock, { kind: "list" }>,
  style: MdStyle,
  width: number,
  base: MdColor,
): string[] {
  const out: string[] = [];
  block.items.forEach((item, index) => {
    const bullet = block.ordered ? `${block.start + index}. ` : "• ";
    const bodyWidth = Math.max(4, width - bullet.length);
    wrapSpans(withLinkUrls(item.spans), bodyWidth).forEach((line, lineIndex) => {
      const prefix = lineIndex === 0 ? style.fg("mdListBullet", bullet) : " ".repeat(bullet.length);
      out.push(prefix + paintSpans(line, style, base));
    });
    for (const child of item.children) {
      out.push(
        ...renderBlock(child, style, Math.max(4, width - 2), base).map((line) => `  ${line}`),
      );
    }
  });
  return out;
}

function renderTableBlock(
  block: Extract<MdBlock, { kind: "table" }>,
  style: MdStyle,
  width: number,
  base: MdColor,
): string[] {
  const columns = block.header.length;
  if (columns === 0) return [];
  const widths = block.header.map((headerCell, column) => {
    let max = plainLen(headerCell);
    for (const row of block.rows) max = Math.max(max, plainLen(row[column] ?? []));
    return Math.max(1, max);
  });
  const overhead = 3 * columns + 1;
  const available = Math.max(columns, width - overhead);
  if (widths.reduce((a, b) => a + b, 0) > available) {
    const cap = Math.max(3, Math.floor(available / columns));
    for (let column = 0; column < columns; column += 1) {
      widths[column] = Math.min(widths[column] ?? 1, cap);
    }
  }
  const border = (text: string): string => style.fg("border", text);
  const renderRow = (cells: readonly MdSpan[][], header: boolean): string => {
    const painted = widths.map((cellWidth, column) => {
      const spans = truncateSpans(cells[column] ?? [], cellWidth);
      const styled = header ? spans.map((span) => ({ ...span, bold: true })) : spans;
      const pad = " ".repeat(Math.max(0, cellWidth - plainLen(spans)));
      return paintSpans(styled, style, base) + pad;
    });
    return border("│ ") + painted.join(border(" │ ")) + border(" │");
  };
  const separator = border(`├${widths.map((w) => "─".repeat(w + 2)).join("┼")}┤`);
  return [
    renderRow(block.header, true),
    separator,
    ...block.rows.map((row) => renderRow(row, false)),
  ];
}

function renderBlock(block: MdBlock, style: MdStyle, width: number, base: MdColor): string[] {
  switch (block.kind) {
    case "heading": {
      const raw = `${"#".repeat(block.level)} ${plainText(block.spans)}`;
      return wrapPlain(raw, width).map((line) => style.bold(style.fg("mdHeading", line)));
    }
    case "paragraph":
      return wrapSpans(withLinkUrls(block.spans), width).map((line) =>
        paintSpans(line, style, base),
      );
    case "code": {
      const rule = Math.max(4, Math.min(width, 80)) - 1;
      const label = block.lang === "" ? "" : `─ ${block.lang} `;
      const out = [
        style.fg("mdCodeBlockBorder", `╭${label}${"─".repeat(Math.max(1, rule - label.length))}`),
      ];
      for (const codeLine of block.lines) {
        for (const piece of hardSlice(codeLine.replaceAll("\t", "  "), Math.max(1, width - 2))) {
          out.push(style.fg("mdCodeBlockBorder", "│ ") + style.fg("mdCodeBlock", piece));
        }
      }
      out.push(style.fg("mdCodeBlockBorder", `╰${"─".repeat(rule)}`));
      return out;
    }
    case "quote":
      return renderBlocks(block.children, style, Math.max(4, width - 2), "mdQuote").map(
        (line) => style.fg("mdQuoteBorder", "│ ") + line,
      );
    case "list":
      return renderListBlock(block, style, width, base);
    case "table":
      return renderTableBlock(block, style, width, base);
    case "hr":
      return [style.fg("mdHr", "─".repeat(Math.max(4, Math.min(width, 80))))];
  }
}

/** Render parsed blocks to painted terminal lines (one blank line between blocks). */
export function renderBlocks(
  blocks: readonly MdBlock[],
  style: MdStyle,
  width: number,
  base: MdColor = "text",
): string[] {
  const w = Math.max(4, width);
  const out: string[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) out.push("");
    out.push(...renderBlock(block, style, w, base));
  });
  return out;
}

/** Plain-text fallback: source hard-wrapped to `width`, no styling at all. */
export function plainFallback(source: string, width: number): string[] {
  const out: string[] = [];
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    out.push(...hardSlice(line, Math.max(1, width)));
  }
  return out;
}

export interface MarkdownRenderOptions {
  /** Viewport width in columns. */
  width: number;
  /** Cap on returned lines; when hit, `truncated` is true and `total` has the full count. */
  maxLines?: number;
}

export interface MarkdownRenderResult {
  lines: string[];
  /** Full rendered line count before the `maxLines` cap. */
  total: number;
  truncated: boolean;
}

/**
 * Markdown → painted terminal lines. Never throws: on any parse/render
 * failure it degrades to hard-wrapped plain text of the source.
 */
export function renderMarkdown(
  source: string,
  style: MdStyle,
  options: MarkdownRenderOptions,
): MarkdownRenderResult {
  const width = Math.max(10, options.width);
  let lines: string[];
  try {
    lines = renderBlocks(parseMarkdown(source), style, width);
  } catch {
    lines = plainFallback(source, width);
  }
  const total = lines.length;
  const max = options.maxLines;
  if (max !== undefined && max >= 0 && total > max) {
    return { lines: lines.slice(0, max), total, truncated: true };
  }
  return { lines, total, truncated: false };
}
