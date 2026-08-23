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
  /** Complete text for a replacement revision, or a growing prefix for a stream. */
  readonly source?: string;
  /** Append-only chunks; growing lists are accepted when their retained prefix is unchanged. */
  readonly chunks?: readonly string[];
  /** App-local retained parser for append-only streaming revisions. */
  readonly controller?: MarkdownController;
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
    controller,
    label: sourceLabel,
    emptyLabel = "no content",
    streaming = false,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel ?? "markdown");
  const snapshot =
    controller === undefined ? undefined : updateController(controller, source, chunks);
  const text = snapshot === undefined ? boundedText(source ?? joinChunks(chunks)) : undefined;
  const blocks = snapshot?.blocks ?? parseBlocks(text ?? "");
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
        value:
          rest.semantics?.value ??
          (snapshot === undefined
            ? boundedSemanticValue(text ?? "")
            : semanticValueForSnapshot(snapshot)),
        live: rest.semantics?.live ?? (streaming ? "polite" : "off"),
      },
    }),
  );
};

export type MarkdownBlock =
  | Readonly<{ readonly kind: "code"; readonly language?: string; readonly source: string }>
  | Readonly<{ readonly kind: "heading"; readonly level: number; readonly source: string }>
  | Readonly<{ readonly kind: "paragraph"; readonly source: string }>;

export interface MarkdownControllerMetrics {
  readonly parsedCharacters: number;
  readonly parsedChunks: number;
  readonly resets: number;
}

export interface MarkdownControllerSnapshot {
  readonly blocks: readonly MarkdownBlock[];
  readonly complete: boolean;
  readonly metrics: MarkdownControllerMetrics;
  readonly revision: number;
  readonly source: string;
}

interface TextNode {
  readonly chunk: string;
  readonly previous: TextNode | null;
  readonly length: number;
}

function appendTextNode(previous: TextNode | null, chunk: string): TextNode | null {
  if (chunk.length === 0) return previous;
  return {
    chunk,
    previous,
    length: (previous?.length ?? 0) + chunk.length,
  };
}

function materializeTextNode(node: TextNode | null): string {
  return textNodeParts(node).join("");
}

function textNodeParts(node: TextNode | null): string[] {
  if (node === null) return [];
  const parts: string[] = [];
  let current: TextNode | null = node;
  while (current !== null) {
    parts.push(current.chunk);
    current = current.previous;
  }
  parts.reverse();
  return parts;
}

/**
 * Retains Markdown parsing state for an append-only stream. Complete lines are
 * parsed once; an unfinished line is kept as parser state until its newline
 * arrives. Callers can reuse the controller for each render revision.
 */
export class MarkdownController {
  private sourceNode: TextNode | null = null;
  private sourceTextValue: string | undefined;
  private sourceLengthValue = 0;
  private blocksValue: MarkdownBlock[] = [];
  private pendingNode: TextNode | null = null;
  private pendingLengthValue = 0;
  private pendingPreviewValue = "";
  private pendingHasVisibleValue = false;
  private codeSourceNode: TextNode | null = null;
  private codeLineCountValue = 0;
  private activeCodeLanguage: string | null = null;
  private revisionValue = 0;
  private parsedCharactersValue = 0;
  private parsedChunksValue = 0;
  private resetsValue = 0;
  private snapshotValue: MarkdownControllerSnapshot | undefined;
  private chunksInputValue: readonly string[] | undefined;
  private consumedChunksValue = 0;
  private consumedChunkOffsetValue = 0;

  get snapshot(): MarkdownControllerSnapshot {
    if (this.snapshotValue !== undefined) return this.snapshotValue;
    const blocksValue = this.blocksValue;
    const blockCount = blocksValue.length;
    const pendingNode = this.pendingNode;
    const pendingPreview = this.pendingPreviewValue;
    const pendingHasVisible = this.pendingHasVisibleValue;
    const activeCodeLanguage = this.activeCodeLanguage;
    const codeSourceNode = this.codeSourceNode;
    const codeLineCount = this.codeLineCountValue;
    const metrics = Object.freeze({
      parsedCharacters: this.parsedCharactersValue,
      parsedChunks: this.parsedChunksValue,
      resets: this.resetsValue,
    });
    const sourceNode = this.sourceNode;
    let source: string | undefined;
    let blocks: readonly MarkdownBlock[] | undefined;
    this.snapshotValue = Object.freeze({
      get blocks(): readonly MarkdownBlock[] {
        if (blocks !== undefined) return blocks;
        const pending = pendingBlocksFor(
          blockCount,
          pendingNode,
          pendingPreview,
          pendingHasVisible,
          activeCodeLanguage,
          codeSourceNode,
          codeLineCount,
        );
        const stable = blocksValue.slice(0, blockCount);
        blocks = Object.freeze(pending.length === 0 ? stable : [...stable, ...pending]);
        return blocks;
      },
      complete: this.pendingLengthValue === 0 && this.activeCodeLanguage === null,
      metrics,
      revision: this.revisionValue,
      get source(): string {
        if (source === undefined) source = materializeTextNode(sourceNode);
        return source;
      },
    });
    return this.snapshotValue;
  }

  /** Add one chunk without reparsing any earlier chunk. */
  append(chunk: string): MarkdownControllerSnapshot {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    this.clearChunkInput();
    this.appendInternal(chunk);
    return this.snapshot;
  }

  /** Add a burst of chunks and publish one resulting snapshot. */
  appendMany(chunks: readonly string[]): MarkdownControllerSnapshot {
    this.clearChunkInput();
    for (const chunk of chunks) {
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      this.appendInternal(chunk);
    }
    return this.snapshot;
  }

  /** Replace unrelated input, or append the suffix of a growing source revision. */
  setSource(source: string): MarkdownControllerSnapshot {
    if (typeof source !== "string") throw new TypeError("markdown source must be a string");
    const bounded = boundedText(source);
    this.clearChunkInput();
    const current = this.sourceText();
    if (bounded === current) return this.snapshot;
    if (bounded.startsWith(current)) {
      this.appendInternal(bounded.slice(current.length));
      return this.snapshot;
    }
    this.replaceInput();
    this.appendInternal(bounded);
    return this.snapshot;
  }

  /**
   * Consume an append-only chunk list. Reusing the array identity is the fast
   * path. A new array is accepted when its content retains the current source
   * prefix; unrelated input starts a bounded replacement parse.
   */
  setChunks(chunks: readonly string[]): MarkdownControllerSnapshot {
    if (chunks !== this.chunksInputValue) {
      const boundary = this.findChunkBoundary(chunks);
      if (boundary === null) {
        this.replaceInput();
        this.chunksInputValue = chunks;
        this.consumedChunksValue = 0;
        this.consumedChunkOffsetValue = 0;
      } else {
        this.chunksInputValue = chunks;
        this.consumedChunksValue = boundary.index;
        this.consumedChunkOffsetValue = boundary.offset;
      }
    } else if (chunks.length < this.consumedChunksValue) {
      this.replaceInput();
      this.chunksInputValue = chunks;
      this.consumedChunksValue = 0;
      this.consumedChunkOffsetValue = 0;
    }
    for (; this.consumedChunksValue < chunks.length; this.consumedChunksValue += 1) {
      const chunk = chunks[this.consumedChunksValue];
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      const offset = this.consumedChunkOffsetValue;
      this.consumedChunkOffsetValue = 0;
      this.appendInternal(offset === 0 ? chunk : chunk.slice(offset));
    }
    return this.snapshot;
  }

  /** Discard retained parser state and begin the next input at an empty source. */
  reset(): MarkdownControllerSnapshot {
    this.resetInternal();
    return this.snapshot;
  }

  private appendInternal(chunk: string): void {
    const remaining = MAX_MARKDOWN_SOURCE_LENGTH - this.sourceLengthValue;
    if (remaining <= 0 || chunk.length === 0) return;
    const accepted = chunk.slice(0, remaining);
    if (accepted.length === 0) return;
    this.sourceNode = appendTextNode(this.sourceNode, accepted);
    this.sourceTextValue = undefined;
    this.sourceLengthValue += accepted.length;
    this.parsedCharactersValue += accepted.length;
    this.parsedChunksValue += 1;
    this.revisionValue += 1;
    this.snapshotValue = undefined;
    this.consumeChunk(accepted);
  }

  private consumeChunk(chunk: string): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) {
        this.appendPending(chunk.slice(start));
        return;
      }
      if (newline > start) this.appendPending(chunk.slice(start, newline));
      this.consumeLine(this.pendingText());
      this.clearPending();
      start = newline + 1;
    }
  }

  private consumeLine(line: string): void {
    if (this.activeCodeLanguage !== null) {
      if (line.trimStart().startsWith("```")) {
        this.blocksValue.push(this.codeBlock());
        this.activeCodeLanguage = null;
        this.clearCodeSource();
      } else if (this.codeLineCountValue < MAX_CODE_BLOCK_LINES) {
        this.appendCodeLine(line);
      }
      return;
    }
    if (this.blocksValue.length >= MAX_MARKDOWN_BLOCKS) return;
    const fence = fenceLanguage(line);
    if (fence !== null) {
      this.activeCodeLanguage = fence;
      this.clearCodeSource();
      return;
    }
    if (line.trim().length === 0) return;
    const heading = headingSource(line);
    this.blocksValue.push(
      Object.freeze(
        heading === null
          ? { kind: "paragraph" as const, source: line }
          : { kind: "heading" as const, level: heading.level, source: heading.source },
      ),
    );
  }

  private codeBlock(): MarkdownBlock {
    const activeCodeLanguage = this.activeCodeLanguage;
    const codeSourceNode = this.codeSourceNode;
    return codeBlockFor(activeCodeLanguage, () => materializeTextNode(codeSourceNode));
  }

  private resetInternal(): void {
    this.sourceNode = null;
    this.sourceTextValue = undefined;
    this.sourceLengthValue = 0;
    this.blocksValue = [];
    this.clearPending();
    this.clearCodeSource();
    this.activeCodeLanguage = null;
    this.revisionValue += 1;
    this.resetsValue += 1;
    this.snapshotValue = undefined;
    this.clearChunkInput();
  }

  private findChunkBoundary(
    chunks: readonly string[],
  ): { readonly index: number; readonly offset: number } | null {
    if (this.sourceLengthValue === 0) return { index: 0, offset: 0 };
    const sourceParts = textNodeParts(this.sourceNode);
    let sourcePartIndex = 0;
    let sourcePartOffset = 0;
    let sourceOffset = 0;
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      let chunkOffset = 0;
      while (chunkOffset < chunk.length && sourceOffset < this.sourceLengthValue) {
        const sourcePart = sourceParts[sourcePartIndex];
        if (sourcePart === undefined) return null;
        const available = Math.min(
          chunk.length - chunkOffset,
          sourcePart.length - sourcePartOffset,
        );
        if (
          sourcePart.slice(sourcePartOffset, sourcePartOffset + available) !==
          chunk.slice(chunkOffset, chunkOffset + available)
        ) {
          return null;
        }
        sourceOffset += available;
        chunkOffset += available;
        sourcePartOffset += available;
        if (sourcePartOffset === sourcePart.length) {
          sourcePartIndex += 1;
          sourcePartOffset = 0;
        }
      }
      if (sourceOffset === this.sourceLengthValue) {
        if (chunkOffset < chunk.length) return { index, offset: chunkOffset };
        return { index: index + 1, offset: 0 };
      }
    }
    return sourceOffset === this.sourceLengthValue ? { index: chunks.length, offset: 0 } : null;
  }

  private replaceInput(): void {
    if (
      this.sourceLengthValue > 0 ||
      this.blocksValue.length > 0 ||
      this.pendingLengthValue > 0 ||
      this.codeLineCountValue > 0 ||
      this.activeCodeLanguage !== null
    ) {
      this.resetInternal();
      return;
    }
    this.snapshotValue = undefined;
    this.clearChunkInput();
  }

  private sourceText(): string {
    if (this.sourceTextValue === undefined) {
      this.sourceTextValue = materializeTextNode(this.sourceNode);
    }
    return this.sourceTextValue;
  }

  private pendingText(): string {
    return materializeTextNode(this.pendingNode);
  }

  private appendPending(value: string): void {
    if (value.length === 0) return;
    this.pendingNode = appendTextNode(this.pendingNode, value);
    this.pendingLengthValue += value.length;
    this.pendingHasVisibleValue ||= value.trim().length > 0;
    const previewLimit = MAX_MARKDOWN_LABEL_LENGTH + 16;
    if (this.pendingPreviewValue.length < previewLimit) {
      this.pendingPreviewValue += value.slice(0, previewLimit - this.pendingPreviewValue.length);
    }
  }

  private clearPending(): void {
    this.pendingNode = null;
    this.pendingLengthValue = 0;
    this.pendingPreviewValue = "";
    this.pendingHasVisibleValue = false;
  }

  private appendCodeLine(line: string): void {
    this.codeSourceNode = appendTextNode(
      this.codeSourceNode,
      this.codeLineCountValue === 0 ? line : `\n${line}`,
    );
    this.codeLineCountValue += 1;
  }

  private clearCodeSource(): void {
    this.codeSourceNode = null;
    this.codeLineCountValue = 0;
  }

  private clearChunkInput(): void {
    this.chunksInputValue = undefined;
    this.consumedChunksValue = 0;
    this.consumedChunkOffsetValue = 0;
  }
}

function pendingBlocksFor(
  blockCount: number,
  pendingNode: TextNode | null,
  pendingPreview: string,
  pendingHasVisible: boolean,
  activeCodeLanguage: string | null,
  codeSourceNode: TextNode | null,
  codeLineCount: number,
): readonly MarkdownBlock[] {
  if (activeCodeLanguage !== null) {
    const pendingFence = pendingPreview.trimStart().startsWith("```");
    return [
      codeBlockFor(activeCodeLanguage, () => {
        let source = materializeTextNode(codeSourceNode);
        const pending = materializeTextNode(pendingNode);
        if (pending.length > 0 && !pendingFence && codeLineCount < MAX_CODE_BLOCK_LINES) {
          source = appendCodeLineText(source, pending);
        }
        return source;
      }),
    ];
  }
  if (!pendingHasVisible || blockCount >= MAX_MARKDOWN_BLOCKS) return [];
  const fence = fenceLanguage(pendingPreview);
  if (fence !== null) {
    return [
      Object.freeze({
        kind: "code" as const,
        ...(fence === "" ? {} : { language: fence }),
        source: "",
      }),
    ];
  }
  const headingLevel = headingLevelFromPreview(pendingPreview);
  if (headingLevel === null) {
    return [lazyParagraphBlock(pendingNode)];
  }
  return [lazyHeadingBlock(pendingNode, headingLevel)];
}

function codeBlockFor(
  activeCodeLanguage: string | null,
  source: string | (() => string),
): MarkdownBlock {
  let materialized: string | undefined;
  return Object.freeze({
    kind: "code" as const,
    ...(activeCodeLanguage === "" || activeCodeLanguage === null
      ? {}
      : { language: activeCodeLanguage }),
    get source(): string {
      if (typeof source === "string") return source;
      if (materialized === undefined) materialized = source();
      return materialized;
    },
  });
}

function lazyParagraphBlock(pendingNode: TextNode | null): MarkdownBlock {
  let source: string | undefined;
  return Object.freeze({
    kind: "paragraph" as const,
    get source(): string {
      if (source === undefined) source = materializeTextNode(pendingNode);
      return source;
    },
  });
}

function lazyHeadingBlock(pendingNode: TextNode | null, level: number): MarkdownBlock {
  let source: string | undefined;
  return Object.freeze({
    kind: "heading" as const,
    level,
    get source(): string {
      if (source === undefined) {
        source = materializeTextNode(pendingNode).slice(level).trim();
      }
      return source;
    },
  });
}

function headingLevelFromPreview(preview: string): number | null {
  let level = 0;
  while (level < preview.length && level < 6 && preview[level] === "#") level += 1;
  return level > 0 && preview[level] === " " ? level : null;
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

function appendCodeLineText(source: string, line: string): string {
  return source.length === 0 ? line : `${source}\n${line}`;
}

function fenceLanguage(line: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("```")) return null;
  return boundedText(trimmed.slice(3).trim(), MAX_MARKDOWN_LABEL_LENGTH);
}

function joinChunks(chunks: readonly string[] | undefined): string {
  if (chunks === undefined || chunks.length === 0) return "";
  const retained: string[] = [];
  let length = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string" || length >= MAX_MARKDOWN_SOURCE_LENGTH) break;
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    if (accepted.length > 0) retained.push(accepted);
    length += accepted.length;
  }
  return retained.join("");
}

function semanticValueForSnapshot(snapshot: MarkdownControllerSnapshot): string {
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
