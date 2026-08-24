import type { CatalogueComponent } from "./component-types.ts";
import { isSafeHyperlinkUri } from "@sytui/core";
import {
  jsx,
  Text as NativeText,
  View as NativeView,
  isSafeLinkDisplay,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import {
  CodeBlock as CanonicalCodeBlock,
  MAX_CODE_BLOCK_LINES,
  type CodeHighlighter,
} from "./code-block.ts";
import { Text } from "./controls.ts";
import {
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
  type MarkdownController,
  withTruncationNotice,
  type MarkdownBlock,
  type MarkdownControllerSnapshot,
} from "./markdown-stream.ts";

export {
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
  MarkdownController,
} from "./markdown-stream.ts";
export type {
  MarkdownBlock,
  MarkdownControllerMetrics,
  MarkdownControllerSnapshot,
} from "./markdown-stream.ts";
export { CODE_TRUNCATION_MARKER, CodeBlock, MAX_CODE_BLOCK_LINES } from "./code-block.ts";

/**
 * Completed stream blocks are immutable, so their element trees can be
 * retained across append-only revisions. The weak key keeps this cache
 * bounded by the controller's retained block graph and avoids keeping direct
 * source revisions alive after their element is released.
 */
const renderedMarkdownBlocks = new WeakMap<object, UIElement>();
const renderedMarkdownCodeBlocks = new WeakMap<object, WeakMap<CodeHighlighter, UIElement>>();
const joinedMarkdownChunks = new WeakMap<readonly string[], JoinedChunkCache>();

interface JoinedChunkCache extends BoundedSource {
  readonly length: number;
  readonly source: readonly string[];
}

export interface MarkdownProps extends UICommonProps {
  /** Complete text for a replacement revision, or a growing prefix for a stream. */
  readonly source?: string;
  /** Append-only chunks; growing lists are accepted when their retained prefix is unchanged. */
  readonly chunks?: readonly string[];
  /** App-local retained parser for append-only streaming revisions. */
  readonly controller?: MarkdownController;
  readonly label?: string;
  readonly emptyLabel?: string;
  readonly streaming?: boolean;
  /** Optional bounded provider forwarded to every fenced CodeBlock surface. */
  readonly highlighter?: CodeHighlighter;
}

/**
 * Render the deliberately small Markdown subset needed by terminal content.
 * Parsing is line-oriented and bounded; the component never delegates to an
 * unbounded HTML or browser Markdown parser.
 */
export const Markdown: CatalogueComponent<MarkdownProps> = (props: MarkdownProps): UIElement => {
  const {
    children,
    source,
    chunks,
    controller,
    label: sourceLabel,
    emptyLabel = "no content",
    streaming = false,
    highlighter,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel ?? "markdown");
  const snapshot =
    controller === undefined ? undefined : updateController(controller, source, chunks);
  const input =
    snapshot === undefined
      ? source === undefined
        ? joinChunks(chunks)
        : boundedSource(source)
      : undefined;
  const text = snapshot === undefined ? input?.value : undefined;
  const blocks = snapshot?.blocks ?? parseBlocks(text ?? "", input?.truncated ?? false);
  const content =
    blocks.length === 0
      ? [Text({ text: boundedText(emptyLabel), tone: "muted" })]
      : blocks.map((block, index) => renderCachedBlock(block, index, highlighter));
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
        value:
          rest.semantics?.value ??
          (snapshot === undefined
            ? input?.truncated
              ? MARKDOWN_TRUNCATION_MARKER
              : boundedSemanticValue(text ?? "")
            : semanticValueForSnapshot(snapshot)),
        live: rest.semantics?.live ?? (streaming ? "polite" : "off"),
      },
    }),
  );
};

function renderCachedBlock(
  block: MarkdownBlock,
  index: number,
  highlighter: CodeHighlighter | undefined,
): UIElement {
  if (block.kind === "code" && highlighter !== undefined) {
    const cachedByHighlighter = renderedMarkdownCodeBlocks.get(block);
    const cached = cachedByHighlighter?.get(highlighter);
    if (cached !== undefined) return cached;
    const rendered = renderBlock(block, index, highlighter);
    if (cachedByHighlighter === undefined) {
      const entries = new WeakMap<CodeHighlighter, UIElement>();
      entries.set(highlighter, rendered);
      renderedMarkdownCodeBlocks.set(block, entries);
    } else {
      cachedByHighlighter.set(highlighter, rendered);
    }
    return rendered;
  }
  const cached = renderedMarkdownBlocks.get(block);
  if (cached !== undefined) return cached;
  const rendered = renderBlock(block, index, highlighter);
  renderedMarkdownBlocks.set(block, rendered);
  return rendered;
}

function updateController(
  controller: MarkdownController,
  source: string | undefined,
  chunks: readonly string[] | undefined,
): MarkdownControllerSnapshot {
  if (source !== undefined) return controller.setSource(source);
  if (chunks !== undefined) return controller.setChunks(chunks);
  return controller.snapshot;
}

type InlineToken =
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{ readonly kind: "emphasis"; readonly strong: boolean; readonly text: string }>
  | Readonly<{ readonly kind: "link"; readonly href: string; readonly text: string }>;

function parseBlocks(source: string, sourceTruncated = false): readonly MarkdownBlock[] {
  if (source.length === 0) return Object.freeze([]);
  // Keep pathological newline-heavy input from allocating one array entry per
  // source byte. The source is already bounded, but the parser's work should
  // be bounded by the number of blocks and code rows it can expose.
  const parseLineLimit = MAX_MARKDOWN_BLOCKS + MAX_CODE_BLOCK_LINES + 2;
  const lineWindow = splitMarkdownLines(source, parseLineLimit);
  const lines = lineWindow.lines;
  const linesTruncated = lineWindow.truncated;
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  let truncated = sourceTruncated;
  while (index < lines.length && blocks.length < MAX_MARKDOWN_BLOCKS) {
    const line = lines[index] ?? "";
    const fence = fenceLanguage(line);
    if (fence !== null) {
      const codeLines: string[] = [];
      let codeTruncated = false;
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        if (candidate.trimStart().startsWith("```")) {
          index += 1;
          break;
        }
        if (codeLines.length < MAX_CODE_BLOCK_LINES) codeLines.push(candidate);
        else codeTruncated = true;
        index += 1;
      }
      blocks.push(
        Object.freeze({
          kind: "code" as const,
          ...(fence === "" ? {} : { language: fence }),
          source: codeLines.join("\n"),
          ...(codeTruncated ? { truncated: true } : {}),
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
  if (index < lines.length || linesTruncated) truncated = true;
  return withTruncationNotice(blocks, truncated);
}

interface MarkdownLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

/** Admit only the rows the bounded block parser can inspect. */
function splitMarkdownLines(source: string, limit: number): MarkdownLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < limit) {
    const newline = source.indexOf("\n", start);
    if (newline < 0) {
      lines.push(source.slice(start));
      return { lines: Object.freeze(lines), truncated: false };
    }
    lines.push(source.slice(start, newline));
    start = newline + 1;
  }
  return { lines: Object.freeze(lines), truncated: true };
}

function renderBlock(
  block: MarkdownBlock,
  index: number,
  highlighter: CodeHighlighter | undefined,
): UIElement {
  const key = `markdown-block:${String(index)}:${block.kind}`;
  if (block.kind === "code") {
    return jsx(
      CanonicalCodeBlock,
      {
        code: block.source,
        language: block.language,
        truncated: block.truncated,
        ...(highlighter === undefined ? {} : { highlighter }),
      },
      key,
    );
  }
  if (block.kind === "notice") {
    return jsx(
      Text,
      {
        text: block.source,
        tone: "muted",
        semantics: {
          role: "status",
          name: "markdown truncation",
          value: block.source,
          live: "polite",
        },
      },
      key,
    );
  }
  const tokens = parseInline(block.source);
  if (block.kind === "heading") {
    return jsx(
      NativeView,
      {
        children: renderInline(tokens, index),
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
      },
      key,
    );
  }
  return jsx(
    NativeView,
    {
      children: renderInline(tokens, index),
      style: mergeLayout(undefined, {
        direction: "row",
        width: fraction(1),
        overflow: "clip",
      }),
    },
    key,
  );
}

function renderInline(tokens: readonly InlineToken[], blockIndex: number): readonly UIElement[] {
  return tokens.map((token, index) => {
    if (token.kind === "link") {
      return NativeText({
        text: token.text,
        style: mergeInteraction(linkStyle(), { disabled: false, focusable: true }),
        semantics: {
          role: "link",
          name: token.text,
          value: token.href,
        },
        bindings: actionBindings(
          "markdown.open-link",
          `open ${token.text}`,
          false,
          ["Enter", " "],
          linkActionId(token, blockIndex, index),
        ),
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
  let start = source.indexOf("[", from);
  while (start >= 0) {
    const labelEnd = source.indexOf("](", start + 1);
    if (labelEnd <= start + 1) {
      start = source.indexOf("[", start + 1);
      continue;
    }
    const end = source.indexOf(")", labelEnd + 2);
    if (end <= labelEnd + 2) {
      start = source.indexOf("[", start + 1);
      continue;
    }
    const text = boundedText(source.slice(start + 1, labelEnd), MAX_MARKDOWN_LABEL_LENGTH);
    const href = source.slice(labelEnd + 2, end).trim();
    if (safeHref(href) && isSafeLinkDisplay(text)) {
      return {
        end: end + 1,
        start,
        token: { kind: "link", href, text },
      };
    }
    start = source.indexOf("[", start + 1);
  }
  return null;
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

interface BoundedSource {
  readonly truncated: boolean;
  readonly truncatedCharacters: number;
  readonly value: string;
}

function boundedSource(source: string): BoundedSource {
  const value = boundedText(source);
  return {
    truncated: value.length < source.length,
    truncatedCharacters: Math.max(0, source.length - value.length),
    value,
  };
}

function joinChunks(chunks: readonly string[] | undefined): BoundedSource {
  if (chunks === undefined || chunks.length === 0) {
    return { truncated: false, truncatedCharacters: 0, value: "" };
  }
  const cached = joinedMarkdownChunks.get(chunks);
  if (cached !== undefined && canReuseJoinedChunks(chunks, cached)) {
    if (chunks.length === cached.length) return cached;
    return appendJoinedChunks(chunks, cached);
  }
  return joinChunksFromStart(chunks);
}

function joinChunksFromStart(chunks: readonly string[]): BoundedSource {
  const retained: string[] = [];
  let length = 0;
  let truncatedCharacters = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    if (accepted.length > 0) retained.push(accepted);
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value: retained.join(""),
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

function canReuseJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  if (chunks.length < cached.length) return false;
  // A caller that preserves the array identity opts into the documented
  // append-only stream contract. The retained source is bounded, but the
  // caller-owned chunk list can contain an unbounded discarded tail; do not
  // retain a second copy of that list just to validate a later revision.
  if (chunks !== cached.source) return false;
  if (chunks.length > cached.length) return true;
  return joinedChunksMatch(chunks, cached);
}

function joinedChunksMatch(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  let sourceOffset = 0;
  let totalLength = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    totalLength += chunk.length;
    if (sourceOffset >= cached.value.length) continue;
    const available = Math.min(chunk.length, cached.value.length - sourceOffset);
    if (chunk.slice(0, available) !== cached.value.slice(sourceOffset, sourceOffset + available)) {
      return false;
    }
    sourceOffset += available;
  }
  return (
    sourceOffset === cached.value.length &&
    totalLength === cached.value.length + cached.truncatedCharacters
  );
}

function appendJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): BoundedSource {
  let value = cached.value;
  let length = value.length;
  let truncatedCharacters = cached.truncatedCharacters;
  for (let index = cached.length; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    value += accepted;
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value,
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

function semanticValueForSnapshot(snapshot: MarkdownControllerSnapshot): string {
  if (snapshot.truncated) return MARKDOWN_TRUNCATION_MARKER;
  if (snapshot.metrics.parsedCharacters <= MAX_MARKDOWN_LABEL_LENGTH) {
    return boundedSemanticValue(snapshot.source);
  }
  // Long retained streams use a bounded block summary instead of flattening the source chain.
  const first = snapshot.blocks[0];
  if (first === undefined) return "";
  if (!snapshot.complete && snapshot.blocks.length === 1) return "";
  if (first.kind === "code") return boundedSemanticValue(first.language ?? "code");
  return boundedSemanticValue(first.source);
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

function plainInlineText(tokens: readonly InlineToken[]): string {
  return boundedSemanticValue(tokens.map((token) => token.text).join(""));
}

function safeHref(value: string): boolean {
  return isSafeHyperlinkUri(value);
}

function linkActionId(
  token: Extract<InlineToken, { readonly kind: "link" }>,
  blockIndex: number,
  index: number,
): bigint {
  let hash = 14_695_981_039_346_656_037n;
  const source = `${String(blockIndex)}\u0000${String(index)}\u0000${token.text}\u0000${token.href}`;
  for (let offset = 0; offset < source.length; offset += 1) {
    hash ^= BigInt(source.charCodeAt(offset));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return hash === 0n || hash === 1n ? 2n : hash;
}

function emphasisStyle(strong: boolean): UIStyle {
  return { paint: { emphasis: strong ? ["bold"] : ["italic"] } };
}

function linkStyle(): UIStyle {
  return { paint: { foreground: "accent", emphasis: ["underline"] } };
}
