/** What one tool result of this plugin may carry: the manifest's `maxLength`, well inside a frame. */
export const RESULT_BYTES = 24_000;

/** Cuts to at most `max` UTF-8 bytes on a character boundary, and says so. */
export function clipBytes(text: string, max: number): string {
  const size = Buffer.byteLength(text);
  if (size <= max) return text;
  const buffer = Buffer.from(text);
  const mark = (shown: number) => `\n[cut: ${shown} of ${size} bytes shown]`;
  let end = Math.max(0, max - mark(size).length);
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end--;
  return `${buffer.toString("utf8", 0, end)}${mark(end)}`;
}

/** Joins parts within `max` bytes: short parts stay whole, long ones share what is left evenly. */
export function fitParts(parts: readonly string[], max = RESULT_BYTES): string {
  const order = parts
    .map((text, index) => ({ index, size: Buffer.byteLength(text) }))
    .toSorted((a, b) => a.size - b.size);
  let left = max - 2 * Math.max(0, parts.length - 1);
  const fitted = [...parts];
  for (const [seen, { index, size }] of order.entries()) {
    const share = Math.floor(left / (parts.length - seen));
    if (size > share) fitted[index] = clipBytes(parts[index] ?? "", share);
    left -= Math.min(size, share);
  }
  return fitted.join("\n\n");
}
