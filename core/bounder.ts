/**
 * jardopi-core/bounder — byte + line budgeting for tool results, shared by
 * jardopi-toolresult and jardopi-compaction (L1 core-promotion).
 */

export type BoundUnit = "chars" | "bytes";

export interface MiddleOutOptions {
  /** Measure the size budget in "chars" (JS string length, default) or "bytes" (UTF-8). */
  readonly unit?: BoundUnit;
  /** Optional line ceiling: above it, the middle lines are elided before the size pass. */
  readonly maxLines?: number;
  /** Marker inserted where the size pass elides content. */
  readonly sizeMarker?: (removed: number, unit: BoundUnit) => string;
  /** Marker inserted where the line pass elides lines. */
  readonly lineMarker?: (removed: number) => string;
}

export interface MiddleOutResult {
  readonly text: string;
  /** True if the line pass and/or the size pass removed anything. */
  readonly bounded: boolean;
  /** Size units (chars or bytes) removed by the size pass. */
  readonly removedSize: number;
  readonly removedLines: number;
}

const DEFAULT_SIZE_MARKER = (removed: number, unit: BoundUnit): string =>
  `… ${removed} ${unit} elided …`;
const DEFAULT_LINE_MARKER = (removed: number): string => `… ${removed} lines elided …`;

function sizeOf(text: string, unit: BoundUnit): number {
  return unit === "bytes" ? Buffer.byteLength(text, "utf8") : text.length;
}

/** Largest UTF-8 prefix of `text` that fits in `maxBytes`, never splitting a codepoint. */
function headBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  // Back off while `end` sits on a UTF-8 continuation byte (0b10xxxxxx) so the
  // slice ends on a codepoint boundary rather than mid-sequence.
  for (;;) {
    const b = buf[end];
    if (b === undefined || (b & 0xc0) !== 0x80) break;
    end -= 1;
    if (end <= 0) break;
  }
  return buf.subarray(0, end).toString("utf8");
}

/** Largest UTF-8 suffix of `text` that fits in `maxBytes`, never splitting a codepoint. */
function tailBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  // Advance past continuation bytes so the slice starts on a lead byte.
  for (;;) {
    const b = buf[start];
    if (b === undefined || (b & 0xc0) !== 0x80) break;
    start += 1;
    if (start >= buf.length) break;
  }
  return buf.subarray(start).toString("utf8");
}

/**
 * Middle-out truncation: keep head + tail around an elision marker, optional
 * line budget first then size budget. Untouched when it already fits.
 */
export function middleOut(
  text: string,
  budget: number,
  opts: MiddleOutOptions = {},
): MiddleOutResult {
  const unit = opts.unit ?? "chars";
  const sizeMarker = opts.sizeMarker ?? DEFAULT_SIZE_MARKER;
  const lineMarker = opts.lineMarker ?? DEFAULT_LINE_MARKER;
  let current = text;

  let removedLines = 0;
  if (opts.maxLines !== undefined && opts.maxLines >= 0) {
    const lines = current.split("\n");
    if (lines.length > opts.maxLines) {
      const keep = opts.maxLines;
      const head = Math.ceil(keep / 2);
      const tail = keep - head;
      removedLines = lines.length - keep;
      const headLines = lines.slice(0, head);
      const tailLines = tail > 0 ? lines.slice(lines.length - tail) : [];
      current = [...headLines, lineMarker(removedLines), ...tailLines].join("\n");
    }
  }

  let removedSize = 0;
  const size = sizeOf(current, unit);
  if (budget >= 0 && size > budget) {
    const head = Math.ceil(budget / 2);
    const tail = budget - head;
    removedSize = size - budget;
    const headPart = unit === "bytes" ? headBytes(current, head) : current.slice(0, head);
    const tailPart =
      tail > 0
        ? unit === "bytes"
          ? tailBytes(current, tail)
          : current.slice(current.length - tail)
        : "";
    current = `${headPart}\n${sizeMarker(removedSize, unit)}\n${tailPart}`;
  }

  return { text: current, bounded: removedLines > 0 || removedSize > 0, removedSize, removedLines };
}

/** A content block: a text block is shortened; anything else (images) passes through. */
export interface BoundableBlock {
  readonly type: string;
}

export interface BoundResultOptions {
  /** Byte budget for each text content block. */
  readonly maxBytes: number;
  /** Optional line budget for each text content block. */
  readonly maxLines?: number;
  /** Byte budget for the serialized structured `details` field; over it, details are dropped. */
  readonly maxDetailsBytes: number;
  /** Replacement value for an over-budget `details` field (default: a short marker string). */
  readonly detailsReplacement?: (droppedBytes: number) => unknown;
}

export interface BoundResult<B> {
  readonly content: B[];
  readonly details: unknown;
  readonly detailsDropped: boolean;
  readonly textBounded: boolean;
  /** Human note when anything was bounded, else undefined. */
  readonly notice: string | undefined;
}

const DEFAULT_DETAILS_REPLACEMENT = (droppedBytes: number): unknown =>
  `[jardopi: structured details dropped — ${droppedBytes} bytes over budget]`;

function buildNotice(textBounded: boolean, detailsDropped: boolean): string | undefined {
  if (!textBounded && !detailsDropped) return undefined;
  const parts: string[] = [];
  if (textBounded) parts.push("output");
  if (detailsDropped) parts.push("structured details");
  return `[jardopi: ${parts.join(" + ")} bounded to fit the context budget]`;
}

/**
 * Bounds each text block via middle-out truncation; non-text blocks pass
 * through untouched; an over-budget `details` field is dropped for a marker.
 */
export function boundToolResult<B extends BoundableBlock>(
  result: { readonly content: readonly B[]; readonly details?: unknown },
  opts: BoundResultOptions,
): BoundResult<B> {
  let textBounded = false;
  const content = result.content.map((block): B => {
    if (block.type !== "text") return block;
    const value = (block as { readonly text?: unknown }).text;
    if (typeof value !== "string") return block;
    const bounded = middleOut(value, opts.maxBytes, {
      unit: "bytes",
      ...(opts.maxLines !== undefined ? { maxLines: opts.maxLines } : {}),
    });
    if (!bounded.bounded) return block;
    textBounded = true;
    return { ...block, text: bounded.text };
  });

  let details = result.details;
  let detailsDropped = false;
  if (details !== undefined && details !== null) {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(details);
    } catch {
      serialized = undefined; // unserializable (e.g. a cycle) → leave as-is
    }
    if (serialized !== undefined && Buffer.byteLength(serialized, "utf8") > opts.maxDetailsBytes) {
      const replace = opts.detailsReplacement ?? DEFAULT_DETAILS_REPLACEMENT;
      details = replace(Buffer.byteLength(serialized, "utf8") - opts.maxDetailsBytes);
      detailsDropped = true;
    }
  }

  return {
    content,
    details,
    detailsDropped,
    textBounded,
    notice: buildNotice(textBounded, detailsDropped),
  };
}
