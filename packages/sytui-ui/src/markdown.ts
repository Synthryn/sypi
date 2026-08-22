import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { cells, fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";

export const MAX_MARKDOWN_SOURCE_LENGTH = 262_144;
export const MAX_MARKDOWN_BLOCKS = 4_096;
export const MAX_MARKDOWN_INLINE_NODES = 256;
export const MAX_CODE_BLOCK_LINES = 4_096;
export const MAX_MARKDOWN_LABEL_LENGTH = 4_096;

export interface MarkdownProps extends UICommonProps {
  /** Complete text at the current stream revision. Chunks are an equivalent input. */
  readonly source?: string;
  /** Ordered chunks used by streaming callers; no chunk is parsed twice. */
  readonly chunks?: readonly string[];
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly streaming?: boolean;
}

export interface CodeBlockProps extends UICommonProps {
  readonly code: string;
  readonly language?: string;
  readonly label?: string;
  readonly maxLines?: number;
}

/** A bounded fenced-code surface with readable semantics at every width. */
export const CodeBlock = (props: CodeBlockProps): UIElement => {
  const { children, code, language, label: sourceLabel, maxLines, ...rest } = props;
  const label = boundedLabel(
    sourceLabel ?? (language === undefined ? "code block" : `${language} code`),
  );
  const source = boundedText(code);
  const lines = source.split("\n");
  const limit = boundedLineLimit(maxLines);
  const visible = lines.slice(0, limit);
  if (visible.length === 0) visible.push("");
  const lineChildren = visible.map((line) =>
    NativeText({
      text: line,
      style: codeLineStyle(),
    }),
  );
  if (lines.length > visible.length) lineChildren.push(NativeText({ text: "…" }));
  const semanticValue = boundedSemanticValue(source);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? lineChildren : [...lineChildren, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "scroll",
      }),
      semantics: {
        ...rest.semantics,
        role: "region",
        name: rest.semantics?.name ?? label,
        ...(language === undefined ? {} : { description: boundedSemanticValue(language) }),
        value: rest.semantics?.value ?? semanticValue,
      },
    }),
  );
};

/**
 * Render the deliberately small Markdown subset needed by terminal content.
 * Parsing is line-oriented and bounded; the component never delegates to an
 * unbounded HTML or browser Markdown parser.
 */
export const Markdown = (props: MarkdownProps): UIElement => {
  const {
    children,
    source,
    chunks,
    label: sourceLabel,
    emptyLabel = "no content",
    streaming = false,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel ?? "markdown");
  const text = boundedText(source ?? joinChunks(chunks));
  const blocks = parseBlocks(text);
  const content =
    blocks.length === 0
      ? [Text({ text: boundedText(emptyLabel), tone: "muted" })]
      : blocks.map(renderBlock);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: {
        ...rest.semantics,
        role: "document",
        name: rest.semantics?.name ?? label,
        value: rest.semantics?.value ?? boundedSemanticValue(text),
        live: rest.semantics?.live ?? (streaming ? "polite" : "off"),
      },
    }),
  );
};

type MarkdownBlock =
  | Readonly<{ readonly kind: "code"; readonly language?: string; readonly source: string }>
  | Readonly<{ readonly kind: "heading"; readonly level: number; readonly source: string }>
  | Readonly<{ readonly kind: "paragraph"; readonly source: string }>;

type InlineToken =
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{ readonly kind: "emphasis"; readonly strong: boolean; readonly text: string }>
  | Readonly<{ readonly kind: "link"; readonly href: string; readonly text: string }>;

function parseBlocks(source: string): readonly MarkdownBlock[] {
  if (source.length === 0) return Object.freeze([]);
  const lines = source.split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length && blocks.length < MAX_MARKDOWN_BLOCKS) {
    const line = lines[index] ?? "";
    const fence = fenceLanguage(line);
    if (fence !== null) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        if (candidate.trimStart().startsWith("```")) {
          index += 1;
          break;
        }
        if (codeLines.length < MAX_CODE_BLOCK_LINES) codeLines.push(candidate);
        index += 1;
      }
      blocks.push(
        Object.freeze({
          kind: "code" as const,
          ...(fence === "" ? {} : { language: fence }),
          source: codeLines.join("\n"),
        }),
      );
      continue;
    }
    index += 1;
    if (line.trim().length === 0) continue;
    const heading = headingSource(line);
    if (heading !== null) {
      blocks.push(Object.freeze({ kind: "heading", level: heading.level, source: heading.source }));
      continue;
    }
    blocks.push(Object.freeze({ kind: "paragraph", source: line }));
  }
  return Object.freeze(blocks);
}

function renderBlock(block: MarkdownBlock): UIElement {
  if (block.kind === "code") {
    return CodeBlock({ code: block.source, language: block.language });
  }
  const tokens = parseInline(block.source);
  if (block.kind === "heading") {
    return NativeView(
      cleanProps({
        children: renderInline(tokens),
        style: mergeLayout(undefined, {
          direction: "row",
          width: fraction(1),
          overflow: "clip",
        }),
        semantics: {
          role: "heading",
          name: plainInlineText(tokens),
          value: `level ${String(block.level)}`,
        },
      }),
    );
  }
  return NativeView(
    cleanProps({
      children: renderInline(tokens),
      style: mergeLayout(undefined, {
        direction: "row",
        width: fraction(1),
        overflow: "clip",
      }),
    }),
  );
}

function renderInline(tokens: readonly InlineToken[]): readonly UIElement[] {
  return tokens.map((token) => {
    if (token.kind === "link") {
      return NativeText({
        text: token.text,
        style: linkStyle(),
        semantics: {
          role: "link",
          name: token.text,
          value: token.href,
        },
      });
    }
    if (token.kind === "emphasis") {
      return NativeText({
        text: token.text,
        style: emphasisStyle(token.strong),
      });
    }
    return NativeText({ text: token.text });
  });
}

function parseInline(source: string): readonly InlineToken[] {
  const tokens: InlineToken[] = [];
  let cursor = 0;
  while (cursor < source.length && tokens.length < MAX_MARKDOWN_INLINE_NODES) {
    const next = nextToken(source, cursor);
    if (next === null) {
      appendText(tokens, source.slice(cursor));
      break;
    }
    if (next.start > cursor) appendText(tokens, source.slice(cursor, next.start));
    tokens.push(next.token);
    cursor = next.end;
  }
  if (cursor < source.length && tokens.length >= MAX_MARKDOWN_INLINE_NODES) {
    appendText(tokens, source.slice(cursor));
  }
  return Object.freeze(tokens);
}

function nextToken(
  source: string,
  from: number,
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  let best: { readonly end: number; readonly start: number; readonly token: InlineToken } | null =
    null;
  const link = linkAt(source, from);
  if (link !== null) best = link;
  for (const marker of ["**", "__", "*", "_"] as const) {
    const emphasis = emphasisAt(source, from, marker);
    if (emphasis !== null && (best === null || emphasis.start < best.start)) best = emphasis;
  }
  return best;
}

function linkAt(
  source: string,
  from: number,
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  const start = source.indexOf("[", from);
  if (start < 0) return null;
  const labelEnd = source.indexOf("](", start + 1);
  if (labelEnd <= start + 1) return null;
  const end = source.indexOf(")", labelEnd + 2);
  if (end <= labelEnd + 2) return null;
  const text = source.slice(start + 1, labelEnd);
  const href = source.slice(labelEnd + 2, end).trim();
  if (!safeHref(href)) return null;
  return {
    end: end + 1,
    start,
    token: { kind: "link", href, text },
  };
}

function emphasisAt(
  source: string,
  from: number,
  marker: "**" | "__" | "*" | "_",
): { readonly end: number; readonly start: number; readonly token: InlineToken } | null {
  const start = source.indexOf(marker, from);
  if (start < 0) return null;
  const endMarker = source.indexOf(marker, start + marker.length);
  if (endMarker <= start + marker.length) return null;
  return {
    end: endMarker + marker.length,
    start,
    token: {
      kind: "emphasis",
      strong: marker.length === 2,
      text: source.slice(start + marker.length, endMarker),
    },
  };
}

function appendText(tokens: InlineToken[], text: string): void {
  if (text.length === 0) return;
  const previous = tokens.at(-1);
  if (previous?.kind === "text") {
    tokens[tokens.length - 1] = { kind: "text", text: previous.text + text };
    return;
  }
  tokens.push({ kind: "text", text });
}

function headingSource(line: string): { readonly level: number; readonly source: string } | null {
  let level = 0;
  while (level < line.length && level < 6 && line[level] === "#") level += 1;
  if (level === 0 || line[level] !== " ") return null;
  const source = line.slice(level).trim();
  return source.length === 0 ? null : { level, source };
}

function fenceLanguage(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("```")) return null;
  return boundedText(trimmed.slice(3).trim(), MAX_MARKDOWN_LABEL_LENGTH);
}

function joinChunks(chunks: readonly string[] | undefined): string {
  if (chunks === undefined || chunks.length === 0) return "";
  let output = "";
  for (const chunk of chunks) {
    if (typeof chunk !== "string" || output.length >= MAX_MARKDOWN_SOURCE_LENGTH) break;
    output += chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - output.length);
  }
  return output;
}

function boundedText(value: string, maximum = MAX_MARKDOWN_SOURCE_LENGTH): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedLabel(value: string): string {
  const bounded = boundedText(value.trim(), MAX_MARKDOWN_LABEL_LENGTH);
  return bounded.length === 0 ? "markdown" : bounded;
}

function boundedSemanticValue(value: string): string {
  return boundedText(value, 65_536);
}

function boundedLineLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_CODE_BLOCK_LINES;
  return Math.max(1, Math.min(MAX_CODE_BLOCK_LINES, Math.floor(value)));
}

function plainInlineText(tokens: readonly InlineToken[]): string {
  return boundedSemanticValue(tokens.map((token) => token.text).join(""));
}

function safeHref(value: string): boolean {
  if (value.length === 0 || value.length > 4_096) return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x1f || codePoint === 0x7f) return false;
  }
  return /^(?:https?:|mailto:)/iu.test(value);
}

function codeLineStyle(): UIStyle {
  return {
    layout: { width: fraction(1), height: cells(1), overflow: "scroll" },
    paint: { emphasis: ["dim"] },
  };
}

function emphasisStyle(strong: boolean): UIStyle {
  return { paint: { emphasis: strong ? ["bold"] : ["italic"] } };
}

function linkStyle(): UIStyle {
  return { paint: { foreground: "accent", emphasis: ["underline"] } };
}
