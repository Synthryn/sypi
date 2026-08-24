export const MAX_MARKDOWN_SOURCE_LENGTH = 262_144;
export const MAX_MARKDOWN_BLOCKS = 4_096;
export const MAX_MARKDOWN_INLINE_NODES = 256;
export const MAX_CODE_BLOCK_LINES = 4_096;
export const MAX_MARKDOWN_LABEL_LENGTH = 4_096;
export const MARKDOWN_TRUNCATION_MARKER = "markdown: content truncated";
export const CODE_TRUNCATION_MARKER = "code: content truncated";

export type MarkdownBlock =
  | Readonly<{
      readonly kind: "code";
      readonly language?: string;
      readonly source: string;
      readonly truncated?: boolean;
    }>
  | Readonly<{ readonly kind: "heading"; readonly level: number; readonly source: string }>
  | Readonly<{ readonly kind: "paragraph"; readonly source: string }>
  | Readonly<{ readonly kind: "notice"; readonly source: string }>;

export interface MarkdownControllerMetrics {
  readonly parsedCharacters: number;
  readonly parsedChunks: number;
  readonly resets: number;
  /** Source characters accepted by the stream but omitted from the surface. */
  readonly truncatedCharacters: number;
}

export interface MarkdownControllerSnapshot {
  readonly blocks: readonly MarkdownBlock[];
  readonly complete: boolean;
  readonly metrics: MarkdownControllerMetrics;
  readonly revision: number;
  readonly source: string;
  readonly truncated: boolean;
}

interface TextNode {
  readonly chunk: string;
  readonly depth: number;
  readonly previous: TextNode | null;
  readonly length: number;
}

interface ChunkCursor {
  readonly index: number;
  readonly offset: number;
  readonly revision: number;
}

interface ChunkOverflowWitness {
  readonly prefix: readonly string[];
  readonly revision: number;
}

const MAX_TEXT_NODE_DEPTH = 128;
/**
 * Authentication and ingestion stop at the source bound even when callers
 * provide a pathological number of empty chunks. Anything beyond this cap is
 * represented by the normal visible truncation receipt rather than trusted as
 * an incremental suffix.
 */
const MAX_CHUNK_CURSOR_WORK = MAX_MARKDOWN_SOURCE_LENGTH;

interface ChunkBoundary {
  readonly index: number;
  readonly offset: number;
}

type ChunkBoundaryResult =
  | { readonly kind: "match"; readonly boundary: ChunkBoundary }
  | { readonly kind: "mismatch" }
  | { readonly kind: "overflow" };

function appendTextNode(previous: TextNode | null, chunk: string): TextNode | null {
  if (chunk.length === 0) return previous;
  if (previous === null) {
    return createTextNode(null, chunk);
  }
  if (previous.depth >= MAX_TEXT_NODE_DEPTH) {
    return appendTextNodeFromParts(compactTextNodeParts(previous), chunk);
  }
  return createTextNode(previous, chunk);
}

function createTextNode(previous: TextNode | null, chunk: string): TextNode {
  return {
    chunk,
    depth: previous === null ? 1 : previous.depth + 1,
    previous,
    length: (previous?.length ?? 0) + chunk.length,
  };
}

function appendTextNodeFromParts(parts: readonly string[], chunk: string): TextNode {
  let node: TextNode | null = null;
  for (const part of parts) {
    if (part.length === 0) continue;
    node = createTextNode(node, part);
  }
  return createTextNode(node, chunk);
}

function compactTextNodeParts(node: TextNode): readonly string[] {
  const parts = textNodeParts(node);
  const compacted: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const left = parts[index];
    if (left === undefined) continue;
    const right = parts[index + 1];
    compacted.push(right === undefined ? left : left + right);
  }
  return compacted;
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
  private sourceInputValue: string | undefined;
  private sourceInputOverflowValue = false;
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
  private codeTruncatedValue = false;
  private revisionValue = 0;
  private parsedCharactersValue = 0;
  private parsedChunksValue = 0;
  private resetsValue = 0;
  private truncatedCharactersValue = 0;
  private truncatedValue = false;
  private sourceOverflowValue = false;
  private chunkInputOverflowValue = false;
  private snapshotValue: MarkdownControllerSnapshot | undefined;
  private lastChunkCursor: ChunkCursor | undefined;
  private chunkOverflowWitnessValue: ChunkOverflowWitness | undefined;
  /**
   * Cursor state is keyed weakly so a caller's retained chunk list cannot keep
   * an unbounded stream alive after the parser has accepted its prefix.
   */
  private chunkCursors = new WeakMap<readonly string[], ChunkCursor>();

  get snapshot(): MarkdownControllerSnapshot {
    if (this.snapshotValue !== undefined) return this.snapshotValue;
    const blocksValue = this.blocksValue;
    const blockCount = blocksValue.length;
    const pendingNode = this.pendingNode;
    const pendingPreview = this.pendingPreviewValue;
    const pendingHasVisible = this.pendingHasVisibleValue;
    const activeCodeLanguage = this.activeCodeLanguage;
    const codeTruncated = this.codeTruncatedValue;
    const codeSourceNode = this.codeSourceNode;
    const codeLineCount = this.codeLineCountValue;
    const truncated = this.truncatedValue || this.chunkInputOverflowValue;
    const complete =
      this.pendingLengthValue === 0 && this.activeCodeLanguage === null && !truncated;
    const metrics = Object.freeze({
      parsedCharacters: this.parsedCharactersValue,
      parsedChunks: this.parsedChunksValue,
      resets: this.resetsValue,
      truncatedCharacters: this.truncatedCharactersValue,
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
          codeTruncated,
        );
        const stable = blocksValue.slice(0, blockCount);
        const combined = pending.length === 0 ? stable : [...stable, ...pending];
        blocks = withTruncationNotice(combined, truncated);
        return blocks;
      },
      complete,
      metrics,
      revision: this.revisionValue,
      truncated,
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
    this.sourceInputValue = undefined;
    this.sourceInputOverflowValue = false;
    this.clearChunkInput();
    this.appendInternal(chunk);
    return this.snapshot;
  }

  /** Add a burst of chunks and publish one resulting snapshot. */
  appendMany(chunks: readonly string[]): MarkdownControllerSnapshot {
    this.sourceInputValue = undefined;
    this.sourceInputOverflowValue = false;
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
    this.clearChunkInput();
    const previousInput = this.sourceInputValue;
    if (previousInput !== undefined) {
      if (source === previousInput && !this.sourceInputOverflowValue) return this.snapshot;
      if (source === previousInput && this.sourceInputOverflowValue) {
        // The exact retained prefix is a new, complete source revision. Do
        // not keep the truncation receipt from the previously oversized input.
        this.replaceInput();
        this.appendInternal(source);
        this.rememberSourceInput(source);
        return this.snapshot;
      }
      if (source.startsWith(previousInput)) {
        if (this.truncatedValue && this.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH) {
          this.rememberSourceInput(source);
          return this.snapshot;
        }
        this.appendInternal(source.slice(previousInput.length));
        this.rememberSourceInput(source);
        return this.snapshot;
      }
    }
    const current = this.sourceText();
    if (source === current) {
      if (this.sourceOverflowValue) {
        this.replaceInput();
        this.appendInternal(source);
        this.rememberSourceInput(source);
        return this.snapshot;
      }
      this.rememberSourceInput(source);
      return this.snapshot;
    }
    if (source.startsWith(current)) {
      // Once the retained prefix is full, later source revisions cannot alter
      // the bounded surface. Avoid allocating and counting the discarded
      // suffix again on every render of the same oversized revision.
      if (this.truncatedValue && current.length >= MAX_MARKDOWN_SOURCE_LENGTH) {
        this.rememberSourceInput(source);
        return this.snapshot;
      }
      this.appendInternal(source.slice(current.length));
      this.rememberSourceInput(source);
      return this.snapshot;
    }
    this.replaceInput();
    this.appendInternal(source);
    this.rememberSourceInput(source);
    return this.snapshot;
  }

  /**
   * Consume an append-only chunk list. The retained source prefix is
   * authenticated in full before parsing a suffix; unrelated input starts a
   * bounded replacement parse.
   */
  setChunks(chunks: readonly string[]): MarkdownControllerSnapshot {
    this.sourceInputValue = undefined;
    this.sourceInputOverflowValue = false;
    const overflowWitness = this.chunkOverflowWitnessValue;
    if (this.chunkInputOverflowValue && overflowWitness?.revision === this.revisionValue) {
      if (this.matchesChunkOverflowWitness(chunks, overflowWitness)) {
        this.rememberChunkCursor(chunks, chunks.length, 0);
        return this.snapshot;
      }
      this.replaceInput();
    } else if (this.chunkInputOverflowValue) {
      this.replaceInput();
    }
    const previous = this.chunkCursors.get(chunks);
    const candidate =
      previous?.revision === this.revisionValue
        ? previous
        : this.lastChunkCursor?.revision === this.revisionValue
          ? this.lastChunkCursor
          : undefined;
    let consumedChunks: number;
    let consumedChunkOffset: number;
    if (candidate !== undefined) {
      if (Object.isFrozen(chunks) && candidate.index === chunks.length && candidate.offset === 0) {
        // Frozen chunk lists cannot mutate behind the cursor. Avoid walking
        // the retained source again when a render repeats the same revision.
        this.rememberChunkCursor(chunks, candidate.index, candidate.offset);
        return this.snapshot;
      }
      const boundary = this.findChunkBoundary(chunks);
      if (boundary.kind === "mismatch" || boundary.kind === "overflow") {
        this.replaceInput();
        if (boundary.kind === "overflow") this.markChunkInputOverflow();
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (
        this.truncatedValue &&
        this.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH &&
        chunks.length <= candidate.index
      ) {
        this.rememberChunkCursor(chunks, chunks.length, 0);
        return this.snapshot;
      } else if (this.truncatedValue && this.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH) {
        // The retained source prefix is authenticated in full. Continue from
        // the previous cursor so discarded suffixes are admitted once.
        consumedChunks = candidate.index;
        consumedChunkOffset = candidate.offset;
      } else {
        consumedChunks = boundary.boundary.index;
        consumedChunkOffset = boundary.boundary.offset;
      }
    } else {
      const boundary = this.findChunkBoundary(chunks);
      if (boundary.kind === "mismatch") {
        this.replaceInput();
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (boundary.kind === "overflow") {
        this.replaceInput();
        this.markChunkInputOverflow();
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (this.truncatedValue && this.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH) {
        // Once the bounded source is full, an equivalent growing-prefix
        // revision can only repeat discarded suffix bytes. Keep the
        // truncation receipt stable instead of publishing a new snapshot for
        // every recreated chunk array.
        this.rememberChunkCursor(chunks, chunks.length, 0);
        return this.snapshot;
      } else {
        consumedChunks = boundary.boundary.index;
        consumedChunkOffset = boundary.boundary.offset;
      }
    }
    const cursor = this.appendChunks(chunks, consumedChunks, consumedChunkOffset);
    this.rememberChunkCursor(chunks, cursor.index, cursor.offset);
    return this.snapshot;
  }

  /** Discard retained parser state and begin the next input at an empty source. */
  reset(): MarkdownControllerSnapshot {
    this.resetInternal();
    return this.snapshot;
  }

  private appendInternal(chunk: string): void {
    if (chunk.length === 0) return;
    const remaining = MAX_MARKDOWN_SOURCE_LENGTH - this.sourceLengthValue;
    const accepted = remaining <= 0 ? "" : chunk.slice(0, remaining);
    const dropped = chunk.length - accepted.length;
    if (accepted.length > 0) {
      this.sourceNode = appendTextNode(this.sourceNode, accepted);
      this.sourceTextValue = undefined;
      this.sourceLengthValue += accepted.length;
      this.parsedCharactersValue += accepted.length;
      this.parsedChunksValue += 1;
      this.consumeChunk(accepted);
    }
    if (dropped > 0) {
      this.sourceOverflowValue = true;
      this.truncatedValue = true;
      this.truncatedCharactersValue += dropped;
    }
    if (accepted.length === 0 && dropped === 0) return;
    this.revisionValue += 1;
    this.snapshotValue = undefined;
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
        this.codeTruncatedValue = false;
      } else if (this.codeLineCountValue < MAX_CODE_BLOCK_LINES) {
        this.appendCodeLine(line);
      } else {
        this.codeTruncatedValue = true;
        this.truncatedValue = true;
        this.truncatedCharactersValue += line.length;
      }
      return;
    }
    if (this.blocksValue.length >= MAX_MARKDOWN_BLOCKS) {
      this.truncatedValue = true;
      this.truncatedCharactersValue += line.length;
      return;
    }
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
    return codeBlockFor(
      activeCodeLanguage,
      () => materializeTextNode(codeSourceNode),
      this.codeTruncatedValue,
    );
  }

  private resetInternal(): void {
    this.sourceNode = null;
    this.sourceInputValue = undefined;
    this.sourceInputOverflowValue = false;
    this.sourceTextValue = undefined;
    this.sourceLengthValue = 0;
    this.blocksValue = [];
    this.clearPending();
    this.clearCodeSource();
    this.codeTruncatedValue = false;
    this.activeCodeLanguage = null;
    this.truncatedCharactersValue = 0;
    this.truncatedValue = false;
    this.sourceOverflowValue = false;
    this.chunkInputOverflowValue = false;
    this.chunkOverflowWitnessValue = undefined;
    this.revisionValue += 1;
    this.resetsValue += 1;
    this.snapshotValue = undefined;
    this.clearChunkInput();
  }

  private findChunkBoundary(chunks: readonly string[]): ChunkBoundaryResult {
    if (this.sourceLengthValue === 0) {
      return { kind: "match", boundary: { index: 0, offset: 0 } };
    }
    const sourceParts = textNodeParts(this.sourceNode);
    let sourcePartIndex = 0;
    let sourcePartOffset = 0;
    let sourceOffset = 0;
    for (let index = 0; index < chunks.length; index += 1) {
      if (index >= MAX_CHUNK_CURSOR_WORK) return { kind: "overflow" };
      const chunk = chunks[index];
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      let chunkOffset = 0;
      while (chunkOffset < chunk.length && sourceOffset < this.sourceLengthValue) {
        const sourcePart = sourceParts[sourcePartIndex];
        if (sourcePart === undefined) return { kind: "mismatch" };
        const available = Math.min(
          chunk.length - chunkOffset,
          sourcePart.length - sourcePartOffset,
        );
        if (
          sourcePart.slice(sourcePartOffset, sourcePartOffset + available) !==
          chunk.slice(chunkOffset, chunkOffset + available)
        ) {
          return { kind: "mismatch" };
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
        if (chunkOffset < chunk.length) {
          return { kind: "match", boundary: { index, offset: chunkOffset } };
        }
        return { kind: "match", boundary: { index: index + 1, offset: 0 } };
      }
    }
    return sourceOffset === this.sourceLengthValue
      ? { kind: "match", boundary: { index: chunks.length, offset: 0 } }
      : { kind: "mismatch" };
  }

  private appendChunks(
    chunks: readonly string[],
    startIndex: number,
    startOffset: number,
  ): ChunkBoundary {
    const overflowPrefix =
      chunks.length > MAX_CHUNK_CURSOR_WORK
        ? Array.from<string>({ length: MAX_CHUNK_CURSOR_WORK })
        : undefined;
    let index = startIndex;
    let offset = startOffset;
    for (; index < chunks.length; index += 1) {
      if (index >= MAX_CHUNK_CURSOR_WORK) {
        this.markChunkInputOverflow();
        this.rememberChunkOverflowWitness(chunks, overflowPrefix);
        return { index, offset };
      }
      const chunk = chunks[index];
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      if (overflowPrefix !== undefined) overflowPrefix[index] = chunk;
      this.appendInternal(offset === 0 ? chunk : chunk.slice(offset));
      offset = 0;
    }
    return { index, offset };
  }

  private markChunkInputOverflow(): void {
    if (this.chunkInputOverflowValue) return;
    this.chunkInputOverflowValue = true;
    this.revisionValue += 1;
    this.snapshotValue = undefined;
  }

  private rememberChunkOverflowWitness(
    chunks: readonly string[],
    prefix: string[] | undefined,
  ): void {
    const values = prefix ?? Array.from<string>({ length: MAX_CHUNK_CURSOR_WORK });
    for (let index = 0; index < values.length; index += 1) {
      if (values[index] !== undefined) continue;
      const chunk = chunks[index];
      if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
      values[index] = chunk;
    }
    this.chunkOverflowWitnessValue = {
      prefix: Object.freeze([...values]),
      revision: this.revisionValue,
    };
  }

  private matchesChunkOverflowWitness(
    chunks: readonly string[],
    witness: ChunkOverflowWitness,
  ): boolean {
    if (chunks.length <= MAX_CHUNK_CURSOR_WORK) return false;
    for (let index = 0; index < witness.prefix.length; index += 1) {
      const chunk = chunks[index];
      if (typeof chunk !== "string" || chunk !== witness.prefix[index]) return false;
    }
    return true;
  }

  private replaceInput(): void {
    if (
      this.sourceLengthValue > 0 ||
      this.blocksValue.length > 0 ||
      this.pendingLengthValue > 0 ||
      this.codeLineCountValue > 0 ||
      this.activeCodeLanguage !== null ||
      this.truncatedValue ||
      this.chunkInputOverflowValue
    ) {
      this.resetInternal();
      return;
    }
    this.sourceInputValue = undefined;
    this.sourceInputOverflowValue = false;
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
    this.chunkCursors = new WeakMap<readonly string[], ChunkCursor>();
    this.lastChunkCursor = undefined;
  }

  private rememberChunkCursor(chunks: readonly string[], index: number, offset: number): void {
    const cursor: ChunkCursor = {
      index,
      offset,
      revision: this.revisionValue,
    };
    this.chunkCursors.set(chunks, cursor);
    this.lastChunkCursor = cursor;
  }

  private rememberSourceInput(source: string): void {
    this.sourceInputValue = source.slice(0, MAX_MARKDOWN_SOURCE_LENGTH);
    this.sourceInputOverflowValue = source.length > MAX_MARKDOWN_SOURCE_LENGTH;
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
  codeTruncated: boolean,
): readonly MarkdownBlock[] {
  if (activeCodeLanguage !== null) {
    const pendingFence = pendingPreview.trimStart().startsWith("```");
    return [
      codeBlockFor(
        activeCodeLanguage,
        () => {
          let source = materializeTextNode(codeSourceNode);
          const pending = materializeTextNode(pendingNode);
          if (pending.length > 0 && !pendingFence && codeLineCount < MAX_CODE_BLOCK_LINES) {
            source = appendCodeLineText(source, pending);
          }
          return source;
        },
        codeTruncated,
      ),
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
  truncated = false,
): MarkdownBlock {
  let materialized: string | undefined;
  return Object.freeze({
    kind: "code" as const,
    ...(activeCodeLanguage === "" || activeCodeLanguage === null
      ? {}
      : { language: activeCodeLanguage }),
    ...(truncated ? { truncated: true } : {}),
    get source(): string {
      if (typeof source === "string") return source;
      if (materialized === undefined) materialized = source();
      return materialized;
    },
  });
}

export function withTruncationNotice(
  blocks: readonly MarkdownBlock[],
  truncated: boolean,
): readonly MarkdownBlock[] {
  if (!truncated) return Object.freeze([...blocks]);
  const last = blocks.at(-1);
  if (last?.kind === "code" && last.truncated === true) return Object.freeze([...blocks]);
  const notice: MarkdownBlock = Object.freeze({
    kind: "notice",
    source: MARKDOWN_TRUNCATION_MARKER,
  });
  return Object.freeze([...blocks.slice(0, Math.max(0, MAX_MARKDOWN_BLOCKS - 1)), notice]);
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

function appendCodeLineText(source: string, line: string): string {
  return source.length === 0 ? line : `${source}\n${line}`;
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

function boundedText(value: string, maximum: number): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}
