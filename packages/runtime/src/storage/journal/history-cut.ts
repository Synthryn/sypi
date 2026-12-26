const PART_BYTES = 4096;
/** A part grows to this size before a code block is cut anyway. */
const MAX_PART_BYTES = 32_768;

const isContinuation = (byte: number | undefined): boolean => ((byte ?? 0) & 0xc0) === 0x80;

/**
 * Where the part of a message that ends at byte `end` starts: about 4 KB back, at the start of a
 * paragraph or line outside every fenced code block. A block too long for that stays whole while
 * the part fits its limit; text with no better place is cut between two characters.
 */
export function historyCut(bytes: Buffer, end: number): number {
  let nearest = Math.max(0, end - PART_BYTES);
  while (nearest > 0 && isContinuation(bytes[nearest])) nearest++;
  if (nearest === 0) return 0;
  // Latin-1 maps each byte to one character, so string offsets are byte offsets.
  const text = bytes.toString("latin1", 0, end);
  let fence: { readonly mark: string; readonly at: number } | undefined;
  let blockStart: number | undefined;
  let line: number | undefined;
  let blankBefore = false;
  for (let at = 0; at < end;) {
    const newline = text.indexOf("\n", at);
    const next = newline < 0 ? end : newline + 1;
    if (at >= nearest) {
      if (fence !== undefined) blockStart ??= fence.at;
      else if (blankBefore) return at;
      else line ??= at;
    }
    const content = text.slice(at, next).trim();
    const mark = /^(?:`{3,}|~{3,})/u.exec(content)?.[0];
    if (fence === undefined) {
      // A backtick after the mark makes it inline code, not a fence.
      if (mark !== undefined && !(mark.startsWith("`") && content.includes("`", mark.length)))
        fence = { mark, at };
    } else if (mark === content && content.startsWith(fence.mark)) fence = undefined;
    blankBefore = content === "";
    at = next;
  }
  if (line !== undefined) return line;
  if (blockStart === undefined) return nearest;
  return end - blockStart <= MAX_PART_BYTES ? blockStart : nearest;
}
